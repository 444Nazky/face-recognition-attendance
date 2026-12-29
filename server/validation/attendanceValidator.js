import { validateFaceRecognition } from './faceRecognition.js';
import { validateEvidenceFrames } from './antispoof.js';
import { validateLocation } from './location.js';
import {
  resolveServerTime,
  validateDuplicateAttendance,
  validateEmployeeStatus,
  wibParts,
} from './attendanceRules.js';

export const ATTENDANCE_VALIDATION_ORDER = [
  'faceRecognition',
  'liveness',
  'photoSpoofing',
  'screenSpoofing',
  'videoReplay',
  'serverDateTime',
  'locationValidation',
  'duplicateAttendance',
  'employeeStatus',
];

function padFail(reason) {
  return {
    ok: false,
    checks: {
      liveness: { ok: false, reason },
      photoSpoofing: { ok: false, reason },
      screenSpoofing: { ok: false, reason },
      videoReplay: { ok: false, reason },
    },
    metrics: null,
  };
}

function firstFailure(validations) {
  for (const key of ATTENDANCE_VALIDATION_ORDER) {
    if (!validations[key]?.ok) return validations[key]?.reason || `Validasi ${key} gagal.`;
  }
  return '';
}

export async function validateAttendanceSubmission({
  body = {},
  user = null,
  users = [],
  existingRows = [],
  locations = [],
  geofenceEnabled = true,
  now = new Date(),
  maxEventAgeMs = 72 * 3600 * 1000,
  enforceAntiSpoof = false,
  enforceLocation = false,
  enforceClock = false,
  validateEvidence = validateEvidenceFrames,
}) {
  const validations = {};
  const type = body.type;
  const username = String(body.username || '').trim().toLowerCase();
  const eventUuid = String(body.eventUuid || '').trim() || null;

  // Pegawai sudah dihapus dari admin dashboard: faceRecognition tidak perlu
  // divalidasi/dilaporkan sebagai "wajah tidak cocok dengan data master";
  // penolakan cukup berasal dari employeeStatus.
  const faceRes = user
    ? validateFaceRecognition({
        username,
        descriptor: body.descriptor,
        embeddingModel: body.embeddingModel,
        users,
      })
    : { ok: true, skipped: true, advisory: true, reason: '' };
  validations.faceRecognition = faceRes;

  if (!enforceAntiSpoof) {
    // Mode development: mobile belum memakai anti-spoof; validasi PAD dihitung
    // sebagai advisory saja agar absensi asli tidak tertolak.
    validations.liveness = { ok: true, reason: '', advisory: true, skipped: true };
    validations.photoSpoofing = { ok: true, reason: '', advisory: true, skipped: true };
    validations.screenSpoofing = { ok: true, reason: '', advisory: true, skipped: true };
    validations.videoReplay = { ok: true, reason: '', advisory: true, skipped: true };
  } else {
    let padRes;
    try {
      padRes = await validateEvidence(body.evidence);
    } catch (err) {
      padRes = padFail(`Gagal memvalidasi bukti wajah: ${err?.message || err}`);
    }
    if (!padRes || !padRes.checks) padRes = padFail('Bukti liveness wajah tidak tersedia.');
    validations.liveness = padRes.checks.liveness || { ok: false, reason: 'Liveness tidak dapat diverifikasi.' };
    validations.photoSpoofing = padRes.checks.photoSpoofing || { ok: false, reason: 'Photo spoofing tidak dapat diverifikasi.' };
    validations.screenSpoofing = padRes.checks.screenSpoofing || { ok: false, reason: 'Screen spoofing tidak dapat diverifikasi.' };
    validations.videoReplay = padRes.checks.videoReplay || { ok: false, reason: 'Video replay tidak dapat diverifikasi.' };
  }

  const timeRes = resolveServerTime({
    clientTimestamp: body.timestamp,
    now,
    maxEventAgeMs: enforceClock ? maxEventAgeMs : Number.MAX_SAFE_INTEGER,
    maxFutureSkewMs: enforceClock ? undefined : Number.MAX_SAFE_INTEGER,
  });
  validations.serverDateTime = timeRes.ok
    ? { ok: true, reason: '', serverTime: timeRes.serverTime.toISOString(), eventTime: timeRes.eventTime.toISOString() }
    : { ok: false, reason: timeRes.reason };
  const eventTime = timeRes.ok ? timeRes.eventTime : (now instanceof Date ? now : new Date(now));
  const recordDate = wibParts(eventTime).date;
  const recordTs = eventTime.toISOString();

  let locRes;
  if (!enforceLocation) {
    const latNum = Number(body.lat);
    const lngNum = Number(body.lng);
    const accNum = Number(body.accuracy);
    locRes = {
      ok: true,
      reason: '',
      skipped: true,
      lat: Number.isFinite(latNum) && body.lat !== null && body.lat !== '' ? latNum : null,
      lng: Number.isFinite(lngNum) && body.lng !== null && body.lng !== '' ? lngNum : null,
      accuracy: Number.isFinite(accNum) && accNum > 0 ? Math.round(accNum) : null,
      locationId: String(body.locationId || ''),
      locationName: String(body.geofence || ''),
    };
  } else {
    locRes = validateLocation({
      lat: body.lat,
      lng: body.lng,
      accuracy: body.accuracy,
      locations,
      geofenceEnabled,
    });
  }
  validations.locationValidation = locRes;

  const dupRes = validateDuplicateAttendance({
    existing: existingRows,
    username,
    date: recordDate,
    type,
    eventUuid,
  });
  validations.duplicateAttendance = dupRes;

  const empRes = validateEmployeeStatus(user);
  validations.employeeStatus = empRes;

  const ok = ATTENDANCE_VALIDATION_ORDER.every((key) => validations[key]?.ok);
  const error = ok ? '' : firstFailure(validations);
  return {
    ok,
    error,
    validations,
    normalized: {
      username,
      type,
      date: recordDate,
      timestamp: recordTs,
      serverReceivedAt: (now instanceof Date ? now : new Date(now)).toISOString(),
      clientEventAt: timeRes.ok && timeRes.clientEventAt ? timeRes.clientEventAt.toISOString() : null,
      eventUuid,
      locationId: locRes.ok ? locRes.locationId || '' : '',
      locationName: locRes.ok ? locRes.locationName || '' : '',
      geofence: String(body.geofence || locRes.locationName || ''),
      lat: locRes.ok ? locRes.lat : null,
      lng: locRes.ok ? locRes.lng : null,
      accuracy: locRes.ok ? locRes.accuracy : null,
      padMetrics: null,
    },
  };
}
