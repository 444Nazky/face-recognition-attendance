// Kebijakan scan mobile yang murni agar mudah diuji.
export const SCAN_COOLDOWN_MIN_SEC = 1;
export const SCAN_COOLDOWN_MAX_SEC = 10;
export const SCAN_COOLDOWN_DEFAULT_SEC = 3;

export function normalizeCooldownSec(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return SCAN_COOLDOWN_DEFAULT_SEC;
  return Math.min(SCAN_COOLDOWN_MAX_SEC, Math.max(SCAN_COOLDOWN_MIN_SEC, Math.round(n)));
}

// Format jam dari timestamp absensi sebagai HH.MM (WIB), sama seperti
// stempel foto bukti. Kosong bila timestamp tidak valid.
export function formatAttendanceClock(timestamp) {
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Jakarta',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const get = (type) => parts.find((p) => p.type === type)?.value || '00';
    return `${get('hour')}.${get('minute')}`;
  } catch {
    return `${String(date.getHours()).padStart(2, '0')}.${String(date.getMinutes()).padStart(2, '0')}`;
  }
}

/**
 * Keputusan tipe absen berdasarkan tombol yang ditekan pengguna.
 * Tipe TIDAK pernah dibalik otomatis: Absen Masuk yang ditekan saat sudah
 * ada absen pagi hari ini ditolak dengan pesan nama + jam absen pagi,
 * bukan diam-diam dicatat sebagai absen pulang. Sebaliknya untuk pulang.
 * state berbentuk getDailyState() dari store.js (inRec/outRec terakhir).
 * @param {{ requestedType?: string, state?: { inRec?: { timestamp?: string } | null, outRec?: { timestamp?: string } | null } | null, name?: string }} input
 * @returns {{ ok: boolean, type?: string, kind?: string, title?: string, subtitle?: string }}
 */
export function attendanceRequestDecision({ requestedType, state, name = '' } = {}) {
  const type = requestedType === 'out' ? 'out' : 'in';
  if (!state) return { ok: true, type };
  const who = String(name || '').trim();
  const label = who ? `Anda ${who}` : 'Anda';
  const inTs = state.inRec?.timestamp || '';
  const outTs = state.outRec?.timestamp || '';
  if (type === 'in') {
    const alreadyIn = Boolean(state.inRec) && (!state.outRec || String(inTs) >= String(outTs));
    if (alreadyIn) {
      const jam = formatAttendanceClock(inTs);
      return {
        ok: false,
        kind: 'already_in',
        title: jam ? `${label} sudah absen pagi - ${jam}` : `${label} sudah absen pagi`,
        subtitle: 'Absen pagi sudah tercatat hari ini.',
      };
    }
    return { ok: true, type };
  }
  const alreadyOut = Boolean(state.outRec) && (!state.inRec || String(outTs) > String(inTs));
  if (alreadyOut) {
    const jam = formatAttendanceClock(outTs);
    return {
      ok: false,
      kind: 'already_out',
      title: jam ? `${label} sudah absen pulang - ${jam}` : `${label} sudah absen pulang`,
      subtitle: 'Absen pulang sudah tercatat hari ini.',
    };
  }
  if (!state.inRec) {
    return {
      ok: false,
      kind: 'not_checked_in',
      title: `${label} belum absen pagi`,
      subtitle: 'Silakan absen masuk terlebih dahulu.',
    };
  }
  return { ok: true, type };
}
