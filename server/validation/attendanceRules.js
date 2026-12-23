export const MAX_CLIENT_FUTURE_SKEW_MS = 5 * 60 * 1000;

export function resolveServerTime({ clientTimestamp, now = new Date() }) {
  const server = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(server.getTime())) throw new Error('Waktu server tidak valid.');
  let clientEventAt = null;
  if (clientTimestamp != null && clientTimestamp !== '') {
    const parsed = new Date(clientTimestamp);
    if (Number.isNaN(parsed.getTime())) {
      return { ok: false, reason: 'Format timestamp absensi tidak valid.' };
    }
    if (parsed.getTime() - server.getTime() > MAX_CLIENT_FUTURE_SKEW_MS) {
      return { ok: false, reason: 'Waktu perangkat melebihi waktu server.' };
    }
    clientEventAt = parsed;
  }
  return { ok: true, reason: '', serverTime: server, clientEventAt };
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
  const duplicate = rows.find(
    (row) =>
      String(row.username || '').trim().toLowerCase() === normalizedUser &&
      row.date === date &&
      row.type === type,
  );
  if (duplicate) {
    return {
      ok: false,
      reason: type === 'in' ? 'Absensi masuk hari ini sudah tercatat.' : 'Absensi pulang hari ini sudah tercatat.',
    };
  }
  return { ok: true, reason: '' };
}
