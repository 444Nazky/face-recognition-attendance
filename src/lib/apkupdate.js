import { Capacitor, registerPlugin } from '@capacitor/core';
import packageJson from '../../package.json';

const ApkUpdater = registerPlugin('ApkUpdater');

// Versi terpasang: dari PackageManager APK native; fallback ke versi bundle web.
export async function getInstalledAppVersion() {
  if (Capacitor.isNativePlatform()) {
    try {
      const info = await ApkUpdater.getAppVersion();
      if (info?.version) {
        return {
          version: String(info.version),
          build: Number.isFinite(Number(info.build)) ? Number(info.build) : null,
          source: 'native',
        };
      }
    } catch {
      // plugin belum tersedia -> fallback versi bundle
    }
  }
  return { version: String(packageJson?.version || ''), build: null, source: 'bundle' };
}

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
