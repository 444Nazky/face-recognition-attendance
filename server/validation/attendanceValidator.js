import { validateFaceRecognition } from './faceRecognition.js';
import { validateEvidenceFrames } from './antispoof.js';
import { validateLocation } from './location.js';
import {
  resolveServerTime,
  validateDuplicateAttendance,
  validateEmployeeStatus,
} from './attendanceRules.js';
import {
  DEFAULT_ATTENDANCE_SCHEDULE,
  normalizeSchedule,
  validateAttendanceSchedule,
  wibParts,
} from './schedule.js';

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
  'attendanceSchedule',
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
  schedule: rawSchedule = DEFAULT_ATTENDANCE_SCHEDULE,
  now = new Date(),
  validateEvidence = validateEvidenceFrames,
}) {
  const validations = {};
  const type = body.type;
  const username = String(body.username || '').trim().toLowerCase();
  const eventUuid = String(body.eventUuid || '').trim() || null;

  const faceRes = validateFaceRecognition({
    username,
    descriptor: body.descriptor,
    embeddingModel: body.embeddingModel,
    users,
  });
  validations.faceRecognition = faceRes;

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

  const timeRes = resolveServerTime({ clientTimestamp: body.timestamp, now });
  validations.serverDateTime = timeRes.ok
    ? { ok: true, reason: '', serverTime: timeRes.serverTime.toISOString() }
    : { ok: false, reason: timeRes.reason };
  const eventTime = timeRes.ok ? timeRes.serverTime : (now instanceof Date ? now : new Date(now));
  const recordDate = wibParts(eventTime).date;
  const recordTs = eventTime.toISOString();

  const locRes = validateLocation({
    lat: body.lat,
    lng: body.lng,
    accuracy: body.accuracy,
    locations,
    geofenceEnabled,
  });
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

  let scheduleRes;
  try {
    const schedule = normalizeSchedule(rawSchedule);
    scheduleRes = validateAttendanceSchedule({ type, date: eventTime, schedule });
  } catch (err) {
    scheduleRes = { ok: false, reason: err?.message || 'Jadwal absensi tidak valid.' };
  }
  validations.attendanceSchedule = {
    ok: scheduleRes.ok,
    reason: scheduleRes.reason || '',
  };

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
      clientEventAt: timeRes.ok && timeRes.clientEventAt ? timeRes.clientEventAt.toISOString() : null,
      eventUuid,
      locationId: locRes.ok ? locRes.locationId || '' : '',
      locationName: locRes.ok ? locRes.locationName || '' : '',
      geofence: locRes.ok ? locRes.locationName || String(body.geofence || '') : String(body.geofence || ''),
      lat: locRes.ok ? locRes.lat : null,
      lng: locRes.ok ? locRes.lng : null,
      accuracy: locRes.ok ? locRes.accuracy : null,
      padMetrics: padRes.metrics || null,
    },
  };
}
