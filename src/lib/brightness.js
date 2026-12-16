import { Capacitor, registerPlugin } from '@capacitor/core';

// Plugin native kecil di android/ (ScreenBrightnessPlugin) untuk menaikkan
// kecerahan layar selama pemindaian wajah; di browser hanya wake lock.
const ScreenBrightness = registerPlugin('ScreenBrightness');

let wakeLock = null;

export async function enableScanBrightness() {
  if (Capacitor.isNativePlatform()) {
    try {
      await ScreenBrightness.setBrightness({ value: 1 });
    } catch {
      // plugin tidak tersedia: lanjut tanpa kontrol kecerahan
    }
  }
  try {
    if ('wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener?.('release', () => {
        wakeLock = null;
      });
    }
  } catch {
    // wake lock ditolak / tidak didukung
  }
}

export async function disableScanBrightness() {
  if (Capacitor.isNativePlatform()) {
    try {
      await ScreenBrightness.reset();
    } catch {
      // abaikan
    }
  }
  if (wakeLock) {
    try {
      await wakeLock.release();
    } catch {
      // abaikan
    }
    wakeLock = null;
  }
}
