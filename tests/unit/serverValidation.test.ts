import { describe, expect, it } from 'vitest';
import {
  EMBEDDING_MODEL_ID,
  findBestMatch,
  validateFaceRecognition,
} from '../../server/validation/faceRecognition.js';
import { distanceMeters, validateLocation } from '../../server/validation/location.js';
import {
  DEFAULT_ATTENDANCE_SCHEDULE,
  normalizeSchedule,
  validateAttendanceSchedule,
} from '../../server/validation/schedule.js';
import {
  resolveServerTime,
  validateDuplicateAttendance,
  validateEmployeeStatus,
} from '../../server/validation/attendanceRules.js';
import { evaluatePadEvidence } from '../../server/validation/antispoof.js';
import {
  ATTENDANCE_VALIDATION_ORDER,
  validateAttendanceSubmission,
} from '../../server/validation/attendanceValidator.js';

function descriptor(seed) {
  return new Array(128).fill(0).map((_, i) => Math.sin(seed + i * 0.01));
}

function baseUsers() {
  return [
    { id: 1, username: 'budi', name: 'Budi', active: 1, faceDescriptors: [descriptor(1)] },
    { id: 2, username: 'sari', name: 'Sari', active: 1, faceDescriptors: [descriptor(2)] },
  ];
}

describe('validasi server absensi', () => {
  it('Face Recognition mencocokkan descriptor dengan master pegawai', () => {
    const users = baseUsers();
    expect(findBestMatch(descriptor(1), users)).toMatchObject({ username: 'budi', score: 100 });
    expect(
      validateFaceRecognition({
        username: 'budi',
        descriptor: descriptor(1),
        embeddingModel: EMBEDDING_MODEL_ID,
        users,
      }),
    ).toMatchObject({ ok: true, score: 100 });
    expect(
      validateFaceRecognition({
        username: 'budi',
        descriptor: descriptor(2),
        embeddingModel: EMBEDDING_MODEL_ID,
        users,
      }),
    ).toMatchObject({ ok: false });
    expect(
      validateFaceRecognition({
        username: 'budi',
        descriptor: descriptor(1),
        embeddingModel: 'model-512d',
        users,
      }),
    ).toMatchObject({ ok: false });
    expect(
      validateFaceRecognition({ username: 'budi', descriptor: new Array(512).fill(1), users }),
    ).toMatchObject({ ok: false });
  });

  it('Employee Status menolak pegawai tidak aktif / tidak ada', () => {
    expect(validateEmployeeStatus({ active: 1 })).toMatchObject({ ok: true });
    expect(validateEmployeeStatus({ active: 0 })).toMatchObject({ ok: false });
    expect(validateEmployeeStatus(null)).toMatchObject({ ok: false });
  });

  it('Location Validation memeriksa koordinat, akurasi, dan radius', () => {
    const locations = [{ id: 'kantor', name: 'Kantor', lat: -2.95, lng: 112.22, radius: 100, active: 1 }];
    expect(distanceMeters(-2.95, 112.22, -2.95, 112.22)).toBe(0);
    expect(
      validateLocation({ lat: -2.95, lng: 112.22, accuracy: 10, locations, geofenceEnabled: true }),
    ).toMatchObject({ ok: true, locationId: 'kantor' });
    expect(
      validateLocation({ lat: -2.95, lng: 112.22, accuracy: 90, locations, geofenceEnabled: true }),
    ).toMatchObject({ ok: false });
    expect(
      validateLocation({ lat: -2.9, lng: 112.9, accuracy: 10, locations, geofenceEnabled: true }),
    ).toMatchObject({ ok: false });
    expect(
      validateLocation({ lat: -2.9, lng: 112.9, accuracy: 10, locations, geofenceEnabled: false }),
    ).toMatchObject({ ok: true, geofenceSkipped: true });
  });

  it('Server Date & Time memakai waktu server dan menolak timestamp masa depan', () => {
    const now = new Date('2026-12-23T03:00:00.000Z');
    const ok = resolveServerTime({ clientTimestamp: '2026-12-23T02:59:00.000Z', now });
    expect(ok.ok).toBe(true);
    expect(ok.serverTime.toISOString()).toBe(now.toISOString());
    expect(resolveServerTime({ clientTimestamp: '2026-12-24T00:00:00.000Z', now })).toMatchObject({ ok: false });
    expect(resolveServerTime({ clientTimestamp: 'not-a-date', now })).toMatchObject({ ok: false });
  });

  it('Duplicate Attendance mencegah absensi ganda', () => {
    const existing = [{ event_uuid: 'evt-1', username: 'budi', date: '2026-12-23', type: 'in' }];
    expect(
      validateDuplicateAttendance({ existing, username: 'budi', date: '2026-12-23', type: 'in', eventUuid: 'evt-2' }),
    ).toMatchObject({ ok: false });
    expect(
      validateDuplicateAttendance({ existing, username: 'budi', date: '2026-12-23', type: 'out', eventUuid: 'evt-3' }),
    ).toMatchObject({ ok: true });
    expect(
      validateDuplicateAttendance({ existing, username: 'sari', date: '2026-12-23', type: 'in', eventUuid: 'evt-1' }),
    ).toMatchObject({ ok: false });
  });

  it('Attendance Schedule memeriksa hari kerja dan jendela masuk/pulang', () => {
    const schedule = normalizeSchedule(DEFAULT_ATTENDANCE_SCHEDULE);
    expect(schedule.checkInStart).toBe('05:00');
    // Rabu 2026-12-23 08:00 WIB = 01:00 UTC
    expect(validateAttendanceSchedule({ type: 'in', date: new Date('2026-12-23T01:00:00Z'), schedule })).toMatchObject({ ok: true });
    expect(validateAttendanceSchedule({ type: 'out', date: new Date('2026-12-23T10:00:00Z'), schedule })).toMatchObject({ ok: true });
    expect(validateAttendanceSchedule({ type: 'out', date: new Date('2026-12-23T01:00:00Z'), schedule })).toMatchObject({ ok: false });
    expect(validateAttendanceSchedule({ type: 'in', date: new Date('2026-12-23T18:00:00Z'), schedule })).toMatchObject({ ok: false });
    expect(validateAttendanceSchedule({ type: 'in', date: new Date('2026-12-27T01:00:00Z'), schedule })).toMatchObject({ ok: false });
    expect(validateAttendanceSchedule({ type: 'in', date: new Date('2026-12-27T01:00:00Z'), schedule: { ...schedule, enabled: false } })).toMatchObject({ ok: true });
    expect(() => normalizeSchedule({ checkInStart: '25:00', checkInEnd: '26:00', checkOutStart: '12:00', checkOutEnd: '13:00' })).toThrow();
  });

  it('PAD evidence memisahkan liveness, photo, screen, dan video replay', () => {
    const realFrames = [
      { tight: 0.95, mid: 0.9, wide: 0.9, gm: 0.92 },
      { tight: 0.93, mid: 0.88, wide: 0.85, gm: 0.89 },
      { tight: 0.95, mid: 0.9, wide: 0.88, gm: 0.91 },
    ];
    const real = evaluatePadEvidence({ frames: realFrames, motion: 1.2 });
    expect(real.ok).toBe(true);
    expect(real.checks.liveness.ok).toBe(true);

    const screenFrames = [
      { tight: 0.9, mid: 0.1, wide: 0.05, gm: 0.16 },
      { tight: 0.88, mid: 0.08, wide: 0.03, gm: 0.12 },
      { tight: 0.9, mid: 0.05, wide: 0.02, gm: 0.09 },
    ];
    const screen = evaluatePadEvidence({ frames: screenFrames, motion: 0.05 });
    expect(screen.ok).toBe(false);
    expect(screen.checks.liveness.ok).toBe(false);
    expect(screen.checks.screenSpoofing.ok).toBe(false);

    const photoFrames = [
      { tight: 0.25, mid: 0.2, wide: 0.15, gm: 0.2 },
      { tight: 0.2, mid: 0.15, wide: 0.1, gm: 0.15 },
    ];
    const photo = evaluatePadEvidence({ frames: photoFrames, motion: 0.05 });
    expect(photo.ok).toBe(false);
    expect(photo.checks.photoSpoofing.ok).toBe(false);

    const video = evaluatePadEvidence({ frames: screenFrames, motion: 2.0 });
    expect(video.ok).toBe(false);
    expect(video.checks.videoReplay.ok).toBe(false);
  });

  it('validateAttendanceSubmission menjalankan seluruh 10 validasi server', async () => {
    const users = baseUsers();
    const now = new Date('2026-12-23T01:00:00.000Z'); // 08:00 WIB Rabu
    const body = {
      username: 'budi',
      type: 'in',
      timestamp: '2026-12-23T00:59:00.000Z',
      descriptor: descriptor(1),
      embeddingModel: EMBEDDING_MODEL_ID,
      lat: -2.95,
      lng: 112.22,
      accuracy: 10,
      eventUuid: 'evt-10',
      evidence: [{}, {}],
    };
    const result = await validateAttendanceSubmission({
      body,
      user: users[0],
      users,
      existingRows: [],
      locations: [{ id: 'kantor', name: 'Kantor', lat: -2.95, lng: 112.22, radius: 100, active: 1 }],
      geofenceEnabled: true,
      schedule: DEFAULT_ATTENDANCE_SCHEDULE,
      now,
      validateEvidence: async () => ({
        ok: true,
        checks: {
          liveness: { ok: true, reason: '' },
          photoSpoofing: { ok: true, reason: '' },
          screenSpoofing: { ok: true, reason: '' },
          videoReplay: { ok: true, reason: '' },
        },
        metrics: { frames: 2 },
      }),
    });
    expect(result.ok).toBe(true);
    expect(Object.keys(result.validations)).toEqual(ATTENDANCE_VALIDATION_ORDER);
    expect(result.normalized.date).toBe('2026-12-23');
    expect(result.normalized.timestamp).toBe(now.toISOString());

    const duplicate = await validateAttendanceSubmission({
      body,
      user: users[0],
      users,
      existingRows: [{ event_uuid: 'evt-10', username: 'budi', date: '2026-12-23', type: 'in' }],
      locations: [{ id: 'kantor', name: 'Kantor', lat: -2.95, lng: 112.22, radius: 100, active: 1 }],
      geofenceEnabled: true,
      schedule: DEFAULT_ATTENDANCE_SCHEDULE,
      now,
      validateEvidence: async () => ({
        ok: true,
        checks: {
          liveness: { ok: true, reason: '' },
          photoSpoofing: { ok: true, reason: '' },
          screenSpoofing: { ok: true, reason: '' },
          videoReplay: { ok: true, reason: '' },
        },
      }),
    });
    expect(duplicate.ok).toBe(false);
    expect(duplicate.validations.duplicateAttendance.ok).toBe(false);
  });
});
