// Utilitas perbandingan versi aplikasi mobile dengan versi terbaru di server.
export function normalizeAppVersion(value) {
  return String(value || '').trim().replace(/^v/i, '');
}

/** True hanya bila versi terpasang dan versi terbaru server sama-sama valid dan berbeda. */
export function isDifferentAppVersion(installed, latest) {
  const a = normalizeAppVersion(installed);
  const b = normalizeAppVersion(latest);
  return Boolean(a && b && a !== b);
}
