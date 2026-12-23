import { describe, expect, it } from 'vitest';
import {
  PAD_INFERENCE_TIMEOUT_MS,
  PAD_MAX_OBSERVATION_MS,
  PadObservationSession,
  SCAN_TERMINAL_OUTCOMES,
  ScanAttemptGate,
  isLateResult,
  notificationFor,
  padDebugLabel,
  padWindowDecision,
  withTimeout,
  UNKNOWN_NOTIFICATION_TEXT,
  SPOOF_NOTIFICATION_TEXT,
} from '../../src/lib/scanPolicy.js';

describe('PAD observation window policy', () => {
  it('keeps separate outcomes for inconclusive frames vs inference errors', () => {
    const inconclusive = padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [] });
    expect(inconclusive).toMatchObject({ action: 'inconclusive', reason: 'insufficient_observations' });
    const error = padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [], errors: 2 });
    expect(error).toMatchObject({ action: 'error', reason: 'pad_inference_error' });
    expect(error.action).not.toBe('inconclusive');
    expect(padWindowDecision({ elapsedMs: 500, observations: [], errors: 1 }).action).toBe('collect');
  });

  it('never classifies spoof or real when fewer than two valid observations exist at timeout', () => {
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [0.01] })).toMatchObject({
      action: 'inconclusive',
      reason: 'insufficient_observations',
    });
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [0.01], errors: 1 })).toMatchObject({
      action: 'error',
    });
  });

  it('caps observation at PAD_MAX_OBSERVATION_MS even if late frames are offered afterwards', () => {
    expect(PAD_MAX_OBSERVATION_MS).toBe(2000);
    expect(padWindowDecision({ elapsedMs: 1999, observations: [0.9, 0.9, 0.9] }).action).toBe('collect');
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [0.9, 0.9, 0.9] }).action).toBe('decide');
    expect(padWindowDecision({ elapsedMs: PAD_MAX_OBSERVATION_MS, observations: [0.45, 0.42, 0.38] }).action).toBe('inconclusive');
    expect(padWindowDecision({ elapsedMs: 99999, observations: [] }).action).toBe('inconclusive');
  });

  it('PadObservationSession rejects late results and records errors separately', () => {
    const session = new PadObservationSession();
    expect(session.start(2, 1000)).toBe(session);
    expect(session.recordResult(1, 0.99)).toBe(false); // late old attempt
    expect(session.recordResult(2, 0.92)).toBe(true);
    expect(session.evaluate(1200)).toMatchObject({ action: 'collect', count: 1 });
    expect(session.remainingMs(1900)).toBe(1100);
    expect(session.remainingMs(4100)).toBe(0);
    session.recordError(2);
    session.reset(3);
    expect(session.recordResult(2, 0.99)).toBe(false);
    session.start(3, 5000);
    session.recordError(3);
    expect(session.evaluate(7600)).toMatchObject({ action: 'error', reason: 'pad_inference_error' });
  });

  it('withTimeout rejects stale inference with a distinct code', async () => {
    await expect(withTimeout(new Promise(() => {}), 10, 'PAD_INFERENCE_TIMEOUT')).rejects.toMatchObject({
      code: 'PAD_INFERENCE_TIMEOUT',
    });
    await expect(withTimeout(Promise.resolve(42), 50, 'X')).resolves.toBe(42);
    expect(PAD_INFERENCE_TIMEOUT_MS).toBeGreaterThan(0);
  });
});

describe('scanner recovery and attempt gating', () => {
  it('recovers to a fresh active attempt after every terminal outcome including Unknown', () => {
    for (const outcome of SCAN_TERMINAL_OUTCOMES) {
      expect(SCAN_TERMINAL_OUTCOMES).toContain(outcome);
      const gate = new ScanAttemptGate();
      const first = gate.startNew();
      expect(gate.isActive(first)).toBe(true);
      expect(gate.settle(first)).toBe(true);
      expect(gate.isActive(first)).toBe(false);
      const next = gate.startNew();
      expect(next).not.toBe(first);
      expect(gate.isActive(next)).toBe(true);
      expect(gate.isSettled()).toBe(false);
    }
    // Explicit Unknown -> ready -> new scan flow.
    const gate = new ScanAttemptGate();
    const a = gate.startNew();
    expect(gate.settle(a)).toBe(true); // unknown result shown
    const b = gate.startNew();
    expect(gate.isActive(a)).toBe(false); // late PAD result ignored
    expect(gate.isActive(b)).toBe(true);
    expect(gate.settle(a)).toBe(false); // stale settle ignored
    expect(gate.isSettled()).toBe(false);
  });

  it('separates notifications and only uses spoof text for confirmed spoof', () => {
    expect(UNKNOWN_NOTIFICATION_TEXT).toBe('Wajah tidak dikenal. Silakan coba lagi.');
    expect(SPOOF_NOTIFICATION_TEXT).toBe('absen jgn pake foto woi');
    expect(notificationFor('unknown').title).toBe('Wajah tidak dikenal. Silakan coba lagi.');
    expect(notificationFor('spoof').title).toBe('absen jgn pake foto woi');
    for (const kind of ['unknown', 'ambiguous', 'pad_inconclusive', 'pad_error', 'inference_timeout', 'camera', 'processing']) {
      expect(notificationFor(kind).title).not.toBe('absen jgn pake foto woi');
    }
  });

  it('detects late attempt ids from previous attempts', () => {
    const gate = new ScanAttemptGate();
    const first = gate.startNew();
    gate.settle(first);
    const second = gate.startNew();
    expect(isLateResult(first, second)).toBe(true);
    expect(gate.isActive(first)).toBe(false);
  });

  it('renders honest debug labels without inventing a PAD verdict', () => {
    expect(padDebugLabel({})).toBe('FACE');
    expect(padDebugLabel({ realProbability: 0.62 })).toBe('ANALYZING 62%');
    expect(padDebugLabel({ state: 'real', realProbability: 0.79 })).toBe('REAL 79%');
    expect(padDebugLabel({ state: 'spoof', realProbability: 0.21 })).toBe('FAKE 79%');
    expect(padDebugLabel({ state: 'error', realProbability: 0.5 })).toBe('PAD ERROR');
    expect(padDebugLabel({ state: 'real' })).toBe('REAL');
    expect(padDebugLabel({ realProbability: Number.NaN })).toBe('FACE');
  });
});
