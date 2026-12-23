import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false },
  registerPlugin: vi.fn(() => ({
    check: vi.fn(),
    getAutoTime: vi.fn(),
    openSettings: vi.fn(),
    exitApp: vi.fn(),
  })),
}));

import {
  SECURITY_ISSUE,
  SECURITY_WARNINGS,
  checkSecurityIssue,
  resolveSecurityIssue,
} from '../../src/lib/securityGuard.js';

describe('guard keamanan mobile', () => {
  beforeEach(() => {
    delete globalThis.__LOCATION_MOCK__;
    delete globalThis.__AUTO_TIME__;
  });

  it('memprioritaskan fake GPS lalu waktu manual', () => {
    expect(resolveSecurityIssue({ mockLocation: false, autoTime: true })).toBeNull();
    expect(resolveSecurityIssue({ mockLocation: true, autoTime: true })).toBe(SECURITY_ISSUE.MOCK_LOCATION);
    expect(resolveSecurityIssue({ mockLocation: false, autoTime: false })).toBe(SECURITY_ISSUE.MANUAL_TIME);
    expect(resolveSecurityIssue({ mockLocation: true, autoTime: false })).toBe(SECURITY_ISSUE.MOCK_LOCATION);
  });

  it('memakai teks peringatan yang diminta', () => {
    expect(SECURITY_WARNINGS[SECURITY_ISSUE.MOCK_LOCATION]).toEqual({
      title: 'Fake GPS Terdeteksi',
      message: 'Nonaktifkan Fake GPS untuk melanjutkan penggunaan aplikasi.',
    });
    expect(SECURITY_WARNINGS[SECURITY_ISSUE.MANUAL_TIME]).toEqual({
      title: 'Waktu Tidak Valid',
      message: 'Aktifkan Automatic Date & Time di pengaturan untuk melanjutkan penggunaan aplikasi.',
    });
  });

  it('mendeteksi kondisi perangkat pada fallback web/test', async () => {
    await expect(checkSecurityIssue()).resolves.toBeNull();
    globalThis.__LOCATION_MOCK__ = true;
    await expect(checkSecurityIssue()).resolves.toBe(SECURITY_ISSUE.MOCK_LOCATION);
    globalThis.__LOCATION_MOCK__ = false;
    globalThis.__AUTO_TIME__ = false;
    await expect(checkSecurityIssue()).resolves.toBe(SECURITY_ISSUE.MANUAL_TIME);
    globalThis.__AUTO_TIME__ = true;
    await expect(checkSecurityIssue()).resolves.toBeNull();
  });
});
