export const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

export const DEFAULT_ATTENDANCE_SCHEDULE = Object.freeze({
  enabled: true,
  timezone: 'Asia/Jakarta',
  workDays: [1, 2, 3, 4, 5, 6],
  checkInStart: '05:00',
  checkInEnd: '12:00',
  checkOutStart: '12:00',
  checkOutEnd: '23:59',
});

function parseHhMm(value) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
  if (!m) return null;
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export function normalizeSchedule(input) {
  const base = { ...DEFAULT_ATTENDANCE_SCHEDULE };
  if (!input || typeof input !== 'object') return base;
  const schedule = {
    enabled: input.enabled !== false,
    timezone: 'Asia/Jakarta',
    workDays: Array.isArray(input.workDays)
      ? input.workDays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      : base.workDays,
    checkInStart: String(input.checkInStart || base.checkInStart),
    checkInEnd: String(input.checkInEnd || base.checkInEnd),
    checkOutStart: String(input.checkOutStart || base.checkOutStart),
    checkOutEnd: String(input.checkOutEnd || base.checkOutEnd),
  };
  for (const key of ['checkInStart', 'checkInEnd', 'checkOutStart', 'checkOutEnd']) {
    if (parseHhMm(schedule[key]) == null) {
      throw Object.assign(new Error(`Format jam ${key} harus HH:MM`), { status: 422 });
    }
  }
  if (parseHhMm(schedule.checkInStart) >= parseHhMm(schedule.checkInEnd)) {
    throw Object.assign(new Error('checkInStart harus sebelum checkInEnd'), { status: 422 });
  }
  if (parseHhMm(schedule.checkOutStart) >= parseHhMm(schedule.checkOutEnd)) {
    throw Object.assign(new Error('checkOutStart harus sebelum checkOutEnd'), { status: 422 });
  }
  return schedule;
}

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

export function validateAttendanceSchedule({ type, date = new Date(), schedule: rawSchedule }) {
  const schedule = normalizeSchedule(rawSchedule);
  if (!schedule.enabled) return { ok: true, reason: '', schedule };
  const parts = wibParts(date);
  if (!schedule.workDays.includes(parts.day)) {
    return { ok: false, reason: 'Hari ini bukan hari kerja sesuai jadwal absensi.', schedule };
  }
  const start = parseHhMm(type === 'out' ? schedule.checkOutStart : schedule.checkInStart);
  const end = parseHhMm(type === 'out' ? schedule.checkOutEnd : schedule.checkInEnd);
  const label = type === 'out' ? 'pulang' : 'masuk';
  if (parts.minutes < start || parts.minutes > end) {
    const fmt = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    return {
      ok: false,
      reason: `Waktu absen ${label} di luar jadwal (${fmt(start)}–${fmt(end)} WIB).`,
      schedule,
    };
  }
  return { ok: true, reason: '', schedule };
}
