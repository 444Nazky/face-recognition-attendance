import { Capacitor, registerPlugin } from '@capacitor/core';

const ApkUpdater = registerPlugin('ApkUpdater');

// Di APK: unduh langsung di aplikasi lalu buka dialog izin pemasangan Android.
// Di browser: buka tautan unduhan seperti sebelumnya.
export async function downloadAndInstallApk(url) {
  if (!Capacitor.isNativePlatform()) {
    window.open(url, '_blank');
    return { native: false };
  }
  const result = await ApkUpdater.downloadAndInstall({ url });
  return { native: true, ...(result || {}) };
}
