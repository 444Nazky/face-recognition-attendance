import { beforeEach, describe, expect, it, vi } from 'vitest';

const { pluginCheck } = vi.hoisted(() => ({ pluginCheck: vi.fn() }));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false },
  registerPlugin: vi.fn(() => ({ check: pluginCheck })),
}));

import {
  MAX_GPS_ACCURACY_M,
  resolveLocationState,
  validateCoordinates,
  validateGpsAccuracy,
  verifyGeofence,
} from '../../src/lib/geo.js';

function installStorage(locations) {
  const map = new Map();
  if (locations) map.set('absensi.locations', JSON.stringify(locations));
  vi.stubGlobal('localStorage', {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, value),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear(),
  });
}

const office = [{ id: 'kantor', name: 'Kantor', lat: -2.95, lng: 112.22, radius: 100, active: true }];

function stubGeolocation(coords) {
  vi.stubGlobal('navigator', {
    geolocation: {
      getCurrentPosition: (success) => success({ coords }),
    },
  });
}

describe('validasi GPS mobile', () => {
  beforeEach(() => {
    installStorage(office);
    stubGeolocation({ latitude: -2.95, longitude: 112.22, accuracy: 10 });
    delete globalThis.__LOCATION_MOCK__;
  });

  it('menolak akurasi GPS buruk atau tidak tersedia', () => {
    expect(MAX_GPS_ACCURACY_M).toBe(120);
    expect(validateGpsAccuracy(10)).toMatchObject({ ok: true, accuracy: 10 });
    expect(validateGpsAccuracy(100)).toMatchObject({ ok: true, accuracy: 100 });
    expect(validateGpsAccuracy(null)).toMatchObject({ ok: false });
    expect(validateGpsAccuracy(150)).toMatchObject({ ok: false });
  });

  it('menolak koordinat yang tidak valid', () => {
    expect(validateCoordinates(-2.95, 112.22)).toMatchObject({ ok: true });
    expect(validateCoordinates(200, 112)).toMatchObject({ ok: false });
    expect(validateCoordinates('x', 112)).toMatchObject({ ok: false });
  });

  it('menolak fake GPS dan geofence di luar area', async () => {
    globalThis.__LOCATION_MOCK__ = true;
    await expect(verifyGeofence()).rejects.toThrow(/Fake GPS/);
    delete globalThis.__LOCATION_MOCK__;
    stubGeolocation({ latitude: -2.9, longitude: 112.9, accuracy: 10 });
    await expect(verifyGeofence()).rejects.toThrow(/Di luar area/);
  });

  it('meloloskan lokasi valid di dalam radius kantor', async () => {
    const result = await verifyGeofence();
    expect(result).toMatchObject({ locationId: 'kantor', locationName: 'Kantor', accuracy: 10 });
    expect(result.distance).toBeLessThanOrEqual(100);
  });

  it('menolak akurasi buruk walau berada di dalam radius', async () => {
    stubGeolocation({ latitude: -2.95, longitude: 112.22, accuracy: 150 });
    await expect(verifyGeofence()).rejects.toThrow(/Akurasi GPS terlalu rendah/);
  });

  it('resolveLocationState mewajibkan lokasi segar, akurat, dan di dalam area aktif', () => {
    const fresh = { lat: -2.95, lng: 112.22, accuracy: 10, timestamp: 10000 };
    expect(resolveLocationState({ coords: null, locations: office, geofenceEnabled: true, now: 11000 }))
      .toMatchObject({ ok: false, status: 'missing' });
    expect(resolveLocationState({ coords: fresh, locations: office, geofenceEnabled: true, now: 10000 }))
      .toMatchObject({ ok: true, status: 'inside', locationId: 'kantor' });
    expect(resolveLocationState({ coords: { ...fresh, timestamp: 1000 }, locations: office, geofenceEnabled: true, now: 60000 }))
      .toMatchObject({ ok: false, status: 'stale' });
    expect(resolveLocationState({ coords: { ...fresh, accuracy: 150 }, locations: office, geofenceEnabled: true, now: 10000 }))
      .toMatchObject({ ok: false, status: 'weak' });
    expect(resolveLocationState({ coords: { ...fresh, lat: -2.9, lng: 112.9 }, locations: office, geofenceEnabled: true, now: 10000 }))
      .toMatchObject({ ok: false, status: 'outside' });
    expect(resolveLocationState({ coords: { ...fresh, lat: -2.9, lng: 112.9 }, locations: office, geofenceEnabled: false, now: 10000 }))
      .toMatchObject({ ok: true, status: 'free' });
  });
});
