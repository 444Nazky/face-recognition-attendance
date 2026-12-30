import { describe, expect, it } from 'vitest';
import {
  PAD_COLOR_FAKE,
  PAD_COLOR_NEUTRAL,
  PAD_COLOR_REAL,
  PAD_MAX_OBSERVATION_MS,
  PRESENTATION_ANALYSIS_MS,
  SCAN_MAX_MS,
  SCAN_MIN_MS,
  padBoxColor,
  padLiveState,
  scanMaxElapsed,
  scanMinElapsed,
  scanTimeProgress,
  SPOOF_NOTIFICATION_TEXT,
  boxAreaJump,
  isLateResult,
  nextAttemptId,
  nextNotificationState,
  normalizeCooldownSec,
  notificationFor,
  attendanceRequestDecision,
  formatAttendanceClock,
  formatAttendanceClockShort,
  padStageProgress,
  padWindowDecision,
  presentationVerdict,
  recognizeStageProgress,
  scanProgressEase,
  isFaceFullyInsideScanFrame,
} from '../../src/lib/scanPolicy.js';

describe('scan policy', () => {
  it('clamps cooldown to 1-10 seconds with default 3', () => {
    expect(normalizeCooldownSec(1)).toBe(1);
    expect(normalizeCooldownSec(10)).toBe(10);
    expect(normalizeCooldownSec(0)).toBe(1);
    expect(normalizeCooldownSec(99)).toBe(10);
    expect(normalizeCooldownSec(4.6)).toBe(5);
    expect(normalizeCooldownSec('abc')).toBe(3);
    expect(normalizeCooldownSec(undefined)).toBe(3);
  });

  it('keeps matching disabled for the first 2 seconds of presentation analysis', () => {
    expect(presentationVerdict({ analysisElapsedMs: 0 })).toBe('analyzing');
    expect(presentationVerdict({ analysisElapsedMs: PRESENTATION_ANALYSIS_MS - 1 })).toBe('analyzing');
  });

  it('flags repeated descriptor or box jumps after the analysis window', () => {
    expect(presentationVerdict({ analysisElapsedMs: 2000, descriptorJumps: 2, boxJumps: 2 })).toBe('ready');
    expect(presentationVerdict({ analysisElapsedMs: 2000, descriptorJumps: 3 })).toBe('suspicious');
    expect(presentationVerdict({ analysisElapsedMs: 2000, boxJumps: 3 })).toBe('suspicious');
  });

  it('detects abrupt face box area changes only', () => {
    expect(boxAreaJump(100, 150)).toBe(false);
    expect(boxAreaJump(100, 200)).toBe(true);
    expect(boxAreaJump(100, 50)).toBe(true);
    expect(boxAreaJump(0, 50)).toBe(false);
    expect(boxAreaJump(NaN, 50)).toBe(false);
  });
});

describe('scan progress curve', () => {
  it('eases out: fast right after detection, slow at the tail', () => {
    expect(scanProgressEase(0)).toBe(0);
    expect(scanProgressEase(1)).toBe(1);
    expect(scanProgressEase(0.25)).toBeGreaterThan(0.25);
    expect(scanProgressEase(0.5)).toBeGreaterThan(0.5);
    const firstQuarter = scanProgressEase(0.25) - scanProgressEase(0);
    const lastQuarter = scanProgressEase(1) - scanProgressEase(0.75);
    expect(firstQuarter).toBeGreaterThan(lastQuarter);
    expect(scanProgressEase(Number.NaN)).toBe(0);
    expect(scanProgressEase(2)).toBe(1);
    expect(scanProgressEase(-1)).toBe(0);
  });

  it('keeps PAD progress within its band and advances fastest at the start', () => {
    expect(padStageProgress(0)).toBe(8);
    expect(padStageProgress(2000)).toBe(55);
    expect(padStageProgress(1000)).toBeGreaterThan((8 + 55) / 2);
    expect(padStageProgress(9999)).toBe(55);
    expect(padStageProgress(Number.NaN)).toBe(8);
  });

  it('recognizes progress only climbs from 60 toward 99', () => {
    expect(recognizeStageProgress(0, 0)).toBe(60);
    expect(recognizeStageProgress(1, 1)).toBe(99);
    expect(recognizeStageProgress(0.5, 0.5)).toBeGreaterThan(60);
    expect(recognizeStageProgress(Number.NaN, Number.NaN)).toBe(60);
    expect(recognizeStageProgress(2, 2)).toBe(99);
  });
});

describe('PAD observation window', () => {
  it('never decides before the full observation window closes', () => {
    expect(padWindowDecision({ elapsedMs: 0, observations: [] }).action).toBe('collect');
    expect(padWindowDecision({ elapsedMs: 100, observations: [0.95, 0.9, 0.85] })).toMatchObject({ action: 'collect' });
    expect(padWindowDecision({ elapsedMs: 100, observations: [0.1, 0.2, 0.05] })).toMatchObject({ action: 'collect' });
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS - 1, observations: [0.9, 0.9, 0.9] }).action).toBe('collect');
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [0.9, 0.9, 0.8] })).toMatchObject({ action: 'decide', verdict: 'real' });
    // even if caller reports a later time, the decision is still bounded by aggregation rules
    expect(padWindowDecision({ elapsedMs: 9999, observations: [0.9, 0.9, 0.8] }).action).toBe('decide');
  });

  it('handles insufficient observations and inference errors safely', () => {
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [] })).toMatchObject({ action: 'inconclusive', reason: 'insufficient_observations' });
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [0.9] })).toMatchObject({ action: 'inconclusive', reason: 'insufficient_observations' });
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [NaN, 0.9] }).action).toBe('inconclusive');
  });

  it('keeps ambiguous scores inconclusive and rejects clear spoof', () => {
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [0.45, 0.42, 0.38] })).toMatchObject({ action: 'inconclusive', reason: 'ambiguous_pad_score' });
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [0.95, 0.2] })).toMatchObject({ action: 'inconclusive', reason: 'ambiguous_pad_score' });
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [0.2, 0.25, 0.3] })).toMatchObject({ action: 'decide', verdict: 'spoof' });
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [0.8, 0.75, 0.7] })).toMatchObject({ action: 'decide', verdict: 'real' });
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [0.15, 0.18, 0.2] })).toMatchObject({ action: 'decide', verdict: 'spoof' });
  });

  it('uses the wide crop scale to reject screen photos while passing real faces', () => {
    expect(padWindowDecision({
      elapsedMs: PAD_MAX_OBSERVATION_MS,
      observations: [0.9, 0.9, 0.9],
      wideObservations: [0.9, 0.9, 0.9],
    })).toMatchObject({ action: 'decide', verdict: 'real' });
    expect(padWindowDecision({
      elapsedMs: PAD_MAX_OBSERVATION_MS,
      observations: [0.9, 0.9, 0.9],
      wideObservations: [0.05, 0.05, 0.05],
    })).toMatchObject({ action: 'decide', verdict: 'spoof', reason: 'wide_scale_spoof' });
    expect(padWindowDecision({
      elapsedMs: PAD_MAX_OBSERVATION_MS,
      observations: [0.45, 0.42, 0.38],
      wideObservations: [0.9, 0.9, 0.9],
    })).toMatchObject({ action: 'inconclusive' });
  });

  it('accepts genuinely real moderate observations without letting replay pass', () => {
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [0.65, 0.62, 0.6] })).toMatchObject({ action: 'decide', verdict: 'real' });
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [0.6, 0.5, 0.4] })).toMatchObject({ action: 'decide', verdict: 'real' });
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [0.1, 0.15, 0.2, 0.9] })).toMatchObject({ action: 'decide', verdict: 'spoof' });
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [0.2, 0.2, 0.2] })).toMatchObject({ action: 'decide', verdict: 'spoof' });
  });

  it('tolerates one low outlier for real with >=3 observations, spoof still uses full mean', () => {
    // Satu kedipan/gerakan sesaat tidak menggagalkan wajah asli.
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [0.95, 0.2, 0.9] })).toMatchObject({ action: 'decide', verdict: 'real' });
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [0.95, 0.9, 0.2, 0.88] })).toMatchObject({ action: 'decide', verdict: 'real' });
    // Kendali kualitas: satu skala/frame aneh tidak otomatis menggagalkan wajah asli.
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [0.6, 0.58, 0.55, 0.1] })).toMatchObject({ action: 'decide', verdict: 'real' });
    // Satu frame tinggi tidak menyelamatkan replay yang mayoritas fake.
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [0.1, 0.15, 0.2, 0.9] })).toMatchObject({ action: 'decide', verdict: 'spoof' });
  });
});

describe('warna box PAD real vs fake', () => {
  it('menentukan state live dari probabilitas real', () => {
    expect(padLiveState(0.8)).toBe('real');
    expect(padLiveState(0.5)).toBe('real');
    expect(padLiveState(0.49)).toBe('spoof');
    expect(padLiveState(0.2)).toBe('spoof');
    expect(padLiveState(NaN)).toBeNull();
    expect(padLiveState(-1)).toBeNull();
    expect(padLiveState(2)).toBeNull();
  });
  it('real hijau, fake merah, tanpa state netral', () => {
    expect(PAD_COLOR_REAL).toBe('#00e676');
    expect(PAD_COLOR_FAKE).toBe('#ff1744');
    expect(padBoxColor('real')).toBe(PAD_COLOR_REAL);
    expect(padBoxColor('spoof')).toBe(PAD_COLOR_FAKE);
    expect(padBoxColor('error')).toBe(PAD_COLOR_NEUTRAL);
    expect(padBoxColor(null)).toBe(PAD_COLOR_NEUTRAL);
  });
});

describe('jendela scan 3-4 detik', () => {
  it('mengunci hasil minimal 3 detik dan maksimal 4 detik', () => {
    expect(SCAN_MIN_MS).toBe(3000);
    expect(SCAN_MAX_MS).toBe(4000);
    expect(scanMinElapsed(2999)).toBe(false);
    expect(scanMinElapsed(3000)).toBe(true);
    expect(scanMaxElapsed(3999)).toBe(false);
    expect(scanMaxElapsed(4000)).toBe(true);
  });
  it('progres ring penuh di 3 detik dan tidak lebih dari 99 sebelum sukses', () => {
    expect(scanTimeProgress(0)).toBe(0);
    expect(scanTimeProgress(1500)).toBe(50);
    expect(scanTimeProgress(3000)).toBe(99);
    expect(scanTimeProgress(9000)).toBe(99);
  });
});

describe('notification separation and anti-spam', () => {
  it('uses the exact spoof text only for spoof classification', () => {
    expect(notificationFor('spoof').title).toBe(SPOOF_NOTIFICATION_TEXT);
    expect(SPOOF_NOTIFICATION_TEXT).toBe('Absen dilarang menggunakan\nfoto/video');
    expect(notificationFor('unknown').title).toBe('Wajah tidak dikenal.');
    expect(notificationFor('unknown').subtitle).toBe('');
    expect(notificationFor('spoof').subtitle).toBe('');
    expect(notificationFor('unknown').title).not.toBe(SPOOF_NOTIFICATION_TEXT);
    expect(notificationFor('processing').title).not.toBe(SPOOF_NOTIFICATION_TEXT);
  });

  it('shows a toast once per streak and again after the result changes', () => {
    let state = { kind: null, streak: 0 };
    let r = nextNotificationState(state, 'unknown');
    state = r.state; expect(r.notify).toBe(true);
    r = nextNotificationState(state, 'unknown');
    state = r.state; expect(r.notify).toBe(false);
    r = nextNotificationState(state, 'unknown');
    state = r.state; expect(r.notify).toBe(false);
    r = nextNotificationState(state, 'spoof');
    state = r.state; expect(r.notify).toBe(true);
    r = nextNotificationState(state, 'unknown');
    expect(r.notify).toBe(true);
  });
});

describe('attempt gating', () => {
  it('only accepts a face fully inside the circular scan frame', () => {
    expect(isFaceFullyInsideScanFrame({ x: 170, y: 220, width: 140, height: 200 }, 480, 640)).toBe(true);
    expect(isFaceFullyInsideScanFrame({ x: 0, y: 200, width: 140, height: 200 }, 480, 640)).toBe(false);
    expect(isFaceFullyInsideScanFrame({ x: 40, y: 120, width: 400, height: 400 }, 480, 640)).toBe(false);
    expect(isFaceFullyInsideScanFrame(null, 480, 640)).toBe(false);
    expect(isFaceFullyInsideScanFrame({ x: 0, y: 0, width: 0, height: 0 }, 480, 640)).toBe(false);
  });

  it('ignores results from previous attempts', () => {
    const a = nextAttemptId(0);
    const b = nextAttemptId(a);
    expect(isLateResult(a, b)).toBe(true);
    expect(isLateResult(b, b)).toBe(false);
  });
});

describe('attendance request decision (tombol ditekan, tanpa auto-pulang)', () => {
  const inRec = { timestamp: '2026-12-29T00:04:00.000Z' }; // 07.04 WIB
  const outRec = { timestamp: '2026-12-29T09:00:00.000Z' }; // 16.00 WIB

  it('formats clock as HH.MM WIB', () => {
    expect(formatAttendanceClock('2026-12-29T00:04:00.000Z')).toBe('07.04');
    expect(formatAttendanceClockShort('2026-12-29T00:04:00.000Z')).toBe('07:04');
    expect(formatAttendanceClock('bukan-tanggal')).toBe('');
  });

  it('rejects Absen Masuk when morning attendance already recorded, with compact status and toast', () => {
    const d = attendanceRequestDecision({ requestedType: 'in', state: { inRec, outRec: null }, name: 'Naski' });
    expect(d.ok).toBe(false);
    expect(d.kind).toBe('already_in');
    expect(d.title).toBe('Sudah Absen Pagi • 07:04');
    expect(d.toastTitle).toBe('Sudah absen pagi');
    expect(d.subtitle).toBe('Tercatat hari ini.');
  });

  it('allows Absen Masuk when there is no morning record yet', () => {
    expect(attendanceRequestDecision({ requestedType: 'in', state: { inRec: null, outRec: null }, name: 'Naski' }))
      .toEqual({ ok: true, type: 'in' });
  });

  it('allows Absen Pulang after morning attendance, and never flips type automatically', () => {
    expect(attendanceRequestDecision({ requestedType: 'out', state: { inRec, outRec: null }, name: 'Naski' }))
      .toEqual({ ok: true, type: 'out' });
  });

  it('rejects Absen Pulang before morning attendance', () => {
    const d = attendanceRequestDecision({ requestedType: 'out', state: { inRec: null, outRec: null }, name: 'Naski' });
    expect(d.ok).toBe(false);
    expect(d.kind).toBe('not_checked_in');
    expect(d.title).toBe('Belum Absen Pagi');
  });

  it('rejects a second Absen Pulang with compact status and time', () => {
    const d = attendanceRequestDecision({ requestedType: 'out', state: { inRec, outRec }, name: 'Naski' });
    expect(d.ok).toBe(false);
    expect(d.kind).toBe('already_out');
    expect(d.title).toBe('Sudah Absen Pulang • 16:00');
    expect(d.toastTitle).toBe('Sudah absen pulang');
  });

  it('allows a new Absen Masuk cycle after pulang (looping demo)', () => {
    expect(attendanceRequestDecision({ requestedType: 'in', state: { inRec, outRec }, name: 'Naski' }))
      .toEqual({ ok: true, type: 'in' });
  });
});
