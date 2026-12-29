import { describe, expect, it, vi } from 'vitest';

vi.mock('@capacitor/core', () => ({
  registerPlugin: vi.fn((name: string) => ({ name, scan: vi.fn() })),
}));

import { notificationFor } from '../../src/lib/scanPolicy.js';
import {
  NativeFaceScan,
  buildAttendanceRecord,
  isVerifiedMatch,
  nativeSuccessToastTitle,
  notificationForNativeResult,
  selectNativeDescriptor,
  selectNativeImages,
  shouldUseNativeFaceScan,
  validateAttendanceRequest,
} from '../../src/lib/ts/nativeFaceScan.ts';

describe('native face scan helpers', () => {
  it('exposes the NativeFaceScan plugin with scan()', () => {
    expect(NativeFaceScan).toEqual({ name: 'NativeFaceScan', scan: expect.any(Function) });
  });

  it('selects native flow only on Android Capacitor native', () => {
    const fake = (platform: string, native: boolean) => ({
      getPlatform: () => platform,
      isNativePlatform: () => native,
    });
    expect(shouldUseNativeFaceScan(fake('android', true))).toBe(true);
    expect(shouldUseNativeFaceScan(fake('ios', true))).toBe(false);
    expect(shouldUseNativeFaceScan(fake('web', false))).toBe(false);
    expect(shouldUseNativeFaceScan(fake('android', false))).toBe(false);
    expect(shouldUseNativeFaceScan(null)).toBe(false);
    expect(shouldUseNativeFaceScan({
      getPlatform: () => { throw new Error('boom'); },
      isNativePlatform: () => true,
    })).toBe(false);
  });

  it('validates attendance type against daily state like FaceScanOverlay', () => {
    expect(validateAttendanceRequest('in', { nextType: 'in', inRec: null })).toBeNull();
    expect(validateAttendanceRequest('out', { nextType: 'out', inRec: {} })).toBeNull();

    expect(validateAttendanceRequest('in', { nextType: 'out', inRec: { id: 1 } })).toEqual({
      title: 'Anda sudah absen pagi',
      subtitle: 'Absen pagi sudah tercatat hari ini.',
    });

    expect(validateAttendanceRequest('out', { nextType: 'in', outRec: { id: 1 } })).toEqual({
      title: 'Anda sudah absen pulang',
      subtitle: 'Absen pulang sudah tercatat hari ini.',
    });

    expect(validateAttendanceRequest('out', { nextType: 'in', outRec: null })).toEqual({
      title: 'Anda belum absen pagi',
      subtitle: 'Silakan absen masuk terlebih dahulu.',
    });
  });

  it('maps native statuses to notifications', () => {
    expect(notificationForNativeResult({ status: 'cancelled' })).toBeNull();
    expect(notificationForNativeResult({ status: 'real' })).toBeNull();
    expect(notificationForNativeResult(null)).toBeNull();

    const spoof = notificationFor('spoof');
    expect(notificationForNativeResult({ status: 'spoof' })).toEqual({
      kind: 'spoof',
      title: spoof.title,
      subtitle: spoof.subtitle,
    });
    expect(notificationForNativeResult({ status: 'spoof', message: 'Wajah palsu' })).toEqual({
      kind: 'spoof',
      title: spoof.title,
      subtitle: spoof.subtitle,
    });

    const inconclusive = notificationFor('pad_inconclusive');
    expect(notificationForNativeResult({ status: 'inconclusive', message: 'diabaikan' })).toEqual({
      kind: 'pad_inconclusive',
      title: inconclusive.title,
      subtitle: inconclusive.subtitle,
    });

    const processing = notificationFor('processing');
    expect(notificationForNativeResult({ status: 'error' })).toEqual({
      kind: 'processing',
      title: processing.title,
      subtitle: processing.subtitle,
    });
    expect(notificationForNativeResult({ status: 'error', message: 'Kamera sibuk' })).toEqual({
      kind: 'processing',
      title: 'Kamera sibuk',
      subtitle: processing.subtitle,
    });
  });

  it('builds attendance record exactly like FaceScanOverlay triggerSuccess', () => {
    const now = new Date('2026-12-22T08:15:30.123Z');
    const record = buildAttendanceRecord({
      now,
      match: {
        username: 'budi',
        name: 'Budi Santoso',
        nip: '198001',
        department: 'IT',
        score: 97.4,
        distance: 0.4121,
      },
      mode: 'in',
      date: '2026-12-22',
      photo: 'data:image/jpeg;base64,AAA',
      geofence: { lat: -6.2, lng: 106.8, accuracy: 12.5, locationName: 'Kantor Pusat' },
    });

    expect(record).toEqual({
      id: `${now.getTime()}-budi-in`,
      username: 'budi',
      name: 'Budi Santoso',
      type: 'in',
      date: '2026-12-22',
      timestamp: now.toISOString(),
      matchScore: 97.4,
      distance: 0.412,
      photo: 'data:image/jpeg;base64,AAA',
      lat: -6.2,
      lng: 106.8,
      accuracy: 12.5,
      geofence: 'Kantor Pusat',
      pending: true,
    });
  });

  it('defaults missing geofence fields and photo', () => {
    const now = new Date('2026-12-22T17:00:00.000Z');
    const record = buildAttendanceRecord({
      now,
      match: { username: 'sari', name: 'Sari', score: 96, distance: 0.4 },
      mode: 'out',
      date: '2026-12-22',
      geofence: null,
    });
    expect(record.photo).toBe('');
    expect(record.lat).toBeNull();
    expect(record.lng).toBeNull();
    expect(record.accuracy).toBeNull();
    expect(record.geofence).toBe('');
    expect(record.type).toBe('out');
  });

  it('accepts only JPEG data URLs from real result, max 2', () => {
    expect(selectNativeImages({ status: 'spoof', images: ['data:image/jpeg;base64,AAA'] })).toEqual([]);
    expect(selectNativeImages({
      status: 'real',
      images: [
        'data:image/jpeg;base64,AAA',
        'http://example.test/a.jpg',
        'data:image/jpeg;base64,BBB',
        'data:image/jpeg;base64,CCC',
      ],
    })).toEqual(['data:image/jpeg;base64,AAA', 'data:image/jpeg;base64,BBB']);
  });

  it('validates match score threshold', () => {
    expect(isVerifiedMatch(null, 95)).toBe(false);
    expect(isVerifiedMatch({ score: 94.9 }, 95)).toBe(false);
    expect(isVerifiedMatch({ score: 95 }, 95)).toBe(true);
    expect(isVerifiedMatch({ score: Number.NaN }, 95)).toBe(false);
  });

  it('formats success toast title like polosan notification', () => {
    expect(nativeSuccessToastTitle('naski', 'in')).toBe('naski - Absen Masuk');
    expect(nativeSuccessToastTitle('naski', 'out')).toBe('naski - Absen Pulang');
    expect(nativeSuccessToastTitle('  ', 'out')).toBe('Karyawan - Absen Pulang');
  });

  it('validates native descriptor 128-d', () => {
    const ok = Array.from({ length: 128 }, (_, i) => i / 128);
    expect(selectNativeDescriptor({ status: 'real', descriptor: ok })).toEqual(ok);
    expect(selectNativeDescriptor({ status: 'real', descriptor: ok.slice(0, 127) })).toBeNull();
    expect(selectNativeDescriptor({ status: 'spoof', descriptor: ok })).toBeNull();
    const bad = ok.slice();
    bad[10] = Number.NaN;
    expect(selectNativeDescriptor({ status: 'real', descriptor: bad })).toBeNull();
  });
});
