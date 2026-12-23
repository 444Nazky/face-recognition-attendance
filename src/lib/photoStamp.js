// Stempel timestamp dan titik koordinat pada foto bukti absensi mobile.
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

function pad2(value) {
  return String(value).padStart(2, '0');
}

export function formatStampTime(date = new Date()) {
  const value = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(value.getTime())) return '-';
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(value);
    const get = (type) => parts.find((part) => part.type === type)?.value || '00';
    return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}:${get('second')} WIB`;
  } catch {
    const wib = new Date(value.getTime() + WIB_OFFSET_MS);
    return `${pad2(wib.getUTCDate())}/${pad2(wib.getUTCMonth() + 1)}/${wib.getUTCFullYear()} ${pad2(wib.getUTCHours())}:${pad2(wib.getUTCMinutes())}:${pad2(wib.getUTCSeconds())} WIB`;
  }
}

export function formatStampCoords(lat, lng, accuracy = null) {
  const latitude = Number(lat);
  const longitude = Number(lng);
  if (
    lat === null ||
    lng === null ||
    lat === '' ||
    lng === '' ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  ) {
    return 'Koordinat tidak tersedia';
  }
  const acc = Number(accuracy);
  const accText = accuracy !== null && accuracy !== '' && Number.isFinite(acc) && acc > 0
    ? ` (±${Math.round(acc)} m)`
    : '';
  return `${latitude.toFixed(6)}, ${longitude.toFixed(6)}${accText}`;
}

export function drawAttendanceStamp(ctx, width, height, meta = {}) {
  if (!ctx || !width || !height) return;
  const scale = Math.max(0.56, Math.min(1, width / 640));
  const pad = Math.round(14 * scale);
  const gap = Math.round(5 * scale);
  const timeFont = Math.max(12, Math.round(22 * scale));
  const coordFont = Math.max(11, Math.round(18 * scale));
  const line1 = formatStampTime(meta.timestamp || new Date());
  const line2 = formatStampCoords(meta.lat, meta.lng, meta.accuracy);
  const barHeight = pad * 2 + timeFont + gap + coordFont;
  const top = height - barHeight;

  ctx.save();
  ctx.fillStyle = 'rgba(7, 13, 25, 0.72)';
  ctx.fillRect(0, top, width, barHeight);
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${timeFont}px Arial, Helvetica, sans-serif`;
  ctx.fillText(line1, pad, top + pad, width - pad * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
  ctx.font = `600 ${coordFont}px Arial, Helvetica, sans-serif`;
  ctx.fillText(line2, pad, top + pad + timeFont + gap, width - pad * 2);
  ctx.restore();
}
