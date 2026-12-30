import { describe, expect, it } from 'vitest';
import {
  attendanceRequestDecision,
  formatAttendanceClock,
  formatAttendanceClockShort,
} from '../../src/lib/scanPolicy.js';

describe('attendance request decision (tombol ditekan, tanpa auto-pulang)', () => {
  const inRec = { timestamp: '2026-12-29T00:04:00.000Z' }; // 07.04 WIB
  const outRec = { timestamp: '2026-12-29T09:00:00.000Z' }; // 16.00 WIB

  it('formats clock as HH.MM WIB and compact HH:MM', () => {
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
