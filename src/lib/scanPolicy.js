// Kebijakan scan mobile yang murni agar mudah diuji.
export const SCAN_COOLDOWN_MIN_SEC = 1;
export const SCAN_COOLDOWN_MAX_SEC = 10;
export const SCAN_COOLDOWN_DEFAULT_SEC = 3;

export function normalizeCooldownSec(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return SCAN_COOLDOWN_DEFAULT_SEC;
  return Math.min(SCAN_COOLDOWN_MAX_SEC, Math.max(SCAN_COOLDOWN_MIN_SEC, Math.round(n)));
}
