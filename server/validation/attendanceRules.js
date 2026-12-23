export const MAX_CLIENT_FUTURE_SKEW_MS = 5 * 60 * 1000;
export const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

export function wibParts(date = new Date()) {
  const d = new Date(date.getTime() + WIB_OFFSET_MS);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return {
    date: `${year}-${month}-${day}`,
    day: d.getUTCDay(),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
  };
}

export function resolveServerTime({ clientTimestamp, now = new Date(), maxEventAgeMs = 72 * 3600 * 1000 }) {
  const server = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(server.getTime())) throw new Error('Waktu server tidak valid.');
  let clientEventAt = null;
  let eventTime = server;
  if (clientTimestamp != null && clientTimestamp !== '') {
    const parsed = new Date(clientTimestamp);
    if (Number.isNaN(parsed.getTime())) {
      return { ok: false, reason: 'Format timestamp absensi tidak valid.' };
    }
    if (parsed.getTime() - server.getTime() > MAX_CLIENT_FUTURE_SKEW_MS) {
      return { ok: false, reason: 'Waktu perangkat melebihi waktu server.' };
    }
    if (server.getTime() - parsed.getTime() > maxEventAgeMs) {
      return { ok: false, reason: 'Data absensi melewati batas usia sinkronisasi offline.' };
    }
    clientEventAt = parsed;
    eventTime = parsed;
  }
  return { ok: true, reason: '', serverTime: server, eventTime, clientEventAt };
}

export function validateEmployeeStatus(user) {
  if (!user) return { ok: false, reason: 'Pengguna tidak ditemukan di server.' };
  const active = user.active === undefined ? true : Boolean(Number(user.active) || user.active === true);
  if (!active) return { ok: false, reason: 'Akun pegawai tidak aktif.' };
  return { ok: true, reason: '' };
}

export function validateDuplicateAttendance({ existing = [], username, date, type, eventUuid }) {
  const normalizedUser = String(username || '').trim().toLowerCase();
  const rows = Array.isArray(existing) ? existing : [];
  if (eventUuid && rows.some((row) => row.event_uuid && row.event_uuid === eventUuid)) {
    return { ok: false, reason: 'Absensi dengan ID yang sama sudah tercatat (duplikat).' };
  }
  const daily = rows.filter(
    (row) =>
      String(row.username || '').trim().toLowerCase() === normalizedUser && row.date === date,
  );
  if (daily.length) {
    // Tahap development: izinkan looping masuk -> pulang -> masuk -> pulang.
    // Yang dicegah hanya absen berurutan dengan tipe sama.
    const sorted = [...daily].sort((a, b) => Number(a.id || 0) - Number(b.id || 0));
    const last = sorted[sorted.length - 1];
    if (last.type === type) {
      return {
        ok: false,
        reason: type === 'in' ? 'Absensi masuk harus didahului absen pulang.' : 'Absensi pulang harus didahului absen masuk.',
      };
    }
  }
  return { ok: true, reason: '' };
}
