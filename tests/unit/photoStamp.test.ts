import { describe, expect, it, vi } from 'vitest';

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false },
  registerPlugin: vi.fn(() => ({ check: vi.fn() })),
}));

import {
  drawAttendanceStamp,
  formatStampCoords,
  formatStampTime,
} from '../../src/lib/photoStamp.js';
import { getCurrentCoordinates } from '../../src/lib/geo.js';

describe('stempel timestamp dan koordinat foto absensi', () => {
  it('memformat timestamp ke WIB', () => {
    expect(formatStampTime(new Date('2026-12-23T07:28:10.000Z'))).toBe('23/12/2026 14:28:10 WIB');
  });

  it('memformat titik koordinat atau menandai tidak tersedia tanpa data palsu', () => {
    expect(formatStampCoords(-2.9547, 112.2214, 10.4)).toBe('-2.954700, 112.221400 (±10 m)');
    expect(formatStampCoords(-2.9547, 112.2214, null)).toBe('-2.954700, 112.221400');
    expect(formatStampCoords(null, null, null)).toBe('Koordinat tidak tersedia');
    expect(formatStampCoords(200, 112, 10)).toBe('Koordinat tidak tersedia');
  });

  it('menggambar dua baris stempel pada kanvas', () => {
    const calls = [];
    const ctx = {
      save: () => {},
      restore: () => {},
      fillRect: (...args) => calls.push(['rect', ...args]),
      fillText: (...args) => calls.push(['text', ...args]),
    };
    drawAttendanceStamp(ctx, 640, 480, {
      timestamp: new Date('2026-12-23T07:28:10.000Z'),
      lat: -2.9547,
      lng: 112.2214,
      accuracy: 10,
    });
    expect(calls[0][0]).toBe('rect');
    expect(calls[1][1]).toBe('23/12/2026 14:28:10 WIB');
    expect(calls[2][1]).toBe('-2.954700, 112.221400 (±10 m)');
  });

  it('membaca koordinat GPS hanya bila valid', async () => {
    vi.stubGlobal('navigator', {
      geolocation: {
        getCurrentPosition: (success) => success({ coords: { latitude: -2.9547, longitude: 112.2214, accuracy: 12.4 } }),
      },
    });
    await expect(getCurrentCoordinates({ timeoutMs: 100 })).resolves.toEqual({
      lat: -2.9547,
      lng: 112.2214,
      accuracy: 12,
    });

    vi.stubGlobal('navigator', {
      geolocation: {
        getCurrentPosition: (success) => success({ coords: { latitude: 200, longitude: 112, accuracy: 5 } }),
      },
    });
    await expect(getCurrentCoordinates({ timeoutMs: 100 })).resolves.toBeNull();

    vi.stubGlobal('navigator', {
      geolocation: { getCurrentPosition: (_success, failure) => failure({ code: 1 }) },
    });
    await expect(getCurrentCoordinates({ timeoutMs: 100 })).resolves.toBeNull();

    vi.stubGlobal('navigator', {});
    await expect(getCurrentCoordinates({ timeoutMs: 100 })).resolves.toBeNull();
  });
});
