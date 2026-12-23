import { Capacitor, registerPlugin } from '@capacitor/core';

const TimeSettings = registerPlugin('TimeSettings');
const LocationSecurity = registerPlugin('LocationSecurity');
const DeviceControls = registerPlugin('DeviceControls');

export const SECURITY_ISSUE = {
  MOCK_LOCATION: 'mock_location',
  MANUAL_TIME: 'manual_time',
};

export const SECURITY_WARNINGS = {
  [SECURITY_ISSUE.MOCK_LOCATION]: {
    title: 'Fake GPS Terdeteksi',
    message: 'Nonaktifkan Fake GPS untuk melanjutkan penggunaan aplikasi.',
  },
  [SECURITY_ISSUE.MANUAL_TIME]: {
    title: 'Waktu Tidak Valid',
    message: 'Aktifkan Automatic Date & Time di pengaturan untuk melanjutkan penggunaan aplikasi.',
  },
};

export async function requestLocationPermission() {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const status = await LocationSecurity.checkPermissions();
    if (status?.location === 'granted') return true;
    const result = await LocationSecurity.requestPermissions();
    return result?.location === 'granted';
  } catch {
    return false;
  }
}

export function resolveSecurityIssue({ mockLocation = false, autoTime = true } = {}) {
  if (mockLocation) return SECURITY_ISSUE.MOCK_LOCATION;
  if (autoTime === false) return SECURITY_ISSUE.MANUAL_TIME;
  return null;
}

// Baca status keamanan perangkat tanpa menghentikan aplikasi saat plugin tidak tersedia.
export async function checkSecurityIssue() {
  if (!Capacitor.isNativePlatform()) {
    return resolveSecurityIssue({
      mockLocation: Boolean(globalThis?.__LOCATION_MOCK__),
      autoTime: globalThis?.__AUTO_TIME__ !== false,
    });
  }

  let mockLocation = false;
  try {
    const res = await LocationSecurity.check();
    mockLocation = Boolean(res?.mock);
  } catch {
    mockLocation = false;
  }

  let autoTime = true;
  try {
    const res = await TimeSettings.getAutoTime();
    autoTime = res?.autoTime !== false;
  } catch {
    autoTime = true;
  }

  return resolveSecurityIssue({ mockLocation, autoTime });
}

export async function openGuardSettings(issue) {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const type = issue === SECURITY_ISSUE.MANUAL_TIME ? 'time' : 'mock';
    await DeviceControls.openSettings({ type });
    return true;
  } catch {
    return false;
  }
}

export async function closeGuardApp() {
  if (Capacitor.isNativePlatform()) {
    try {
      await DeviceControls.exitApp();
      return;
    } catch {
      // lanjut ke fallback browser
    }
  }
  try {
    window.close();
  } catch {
    // abaikan
  }
}
