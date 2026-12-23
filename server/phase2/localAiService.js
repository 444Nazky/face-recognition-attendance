import db from '../db.js';
import { analyzePhotoLocalAi, getLocalAiModelInfo } from '../validation/localAi.js';
import { getVlmStatus, runVlmAnalysis } from '../validation/localAiVlm.js';
import { buildLocalAiAnnotation } from '../validation/localAiMarking.js';
import { wibParts } from '../validation/attendanceRules.js';

const safeJson = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const now = () => new Date().toISOString();
export const localAiTodayDate = () => wibParts(new Date()).date;

export function localAiCheckPublic(row) {
  return {
    attendanceId: row.attendance_id,
    modelId: row.model_id || '',
    verdict: row.verdict,
    confidence: row.confidence,
    spoofScore: row.spoof_score,
    reasons: safeJson(row.reasons_json, []),
    metrics: safeJson(row.metrics_json, {}),
    annotation: safeJson(row.annotation_json, null),
    vlm: safeJson(row.vlm_json, null),
    evaluationMode: Boolean(row.evaluation_mode),
    latencyMs: row.latency_ms,
    checkedAt: row.checked_at,
  };
}

/**
 * Jalankan Local AI Verification untuk satu foto bukti absensi (mode evaluasi).
 * Hanya menulis ke tabel terpisah attendance_local_ai_checks; tidak menyentuh
 * tabel attendance maupun attendance_fraud_checks.
 */
export async function checkAttendanceLocalAi({ attendanceId, checkedByAdminId = null }) {
  const id = Number(attendanceId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const row = db.prepare('SELECT id, photo, date FROM attendance WHERE id = ?').get(id);
  if (!row || !row.photo) return null;
  // Batasi pemeriksaan hanya untuk absensi tanggal hari ini (WIB) agar beban server ringan.
  if (row.date !== localAiTodayDate()) return null;

  const result = await analyzePhotoLocalAi(row.photo);
  let annotation = null;
  if (result.verdict !== 'valid') {
    try {
      annotation = await buildLocalAiAnnotation({ photo: row.photo, result });
    } catch {
      annotation = null;
    }
  }
  const ts = now();
  const latencyMs = Number.isFinite(result?.metrics?.latencyMs) ? result.metrics.latencyMs : null;
  db.prepare(
    `INSERT INTO attendance_local_ai_checks
     (attendance_id, model_id, verdict, confidence, spoof_score, reasons_json, metrics_json, vlm_json, annotation_json, evaluation_mode, latency_ms, checked_at, checked_by_admin_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
     ON CONFLICT(attendance_id) DO UPDATE SET
       model_id = excluded.model_id,
       verdict = excluded.verdict,
       confidence = excluded.confidence,
       spoof_score = excluded.spoof_score,
       reasons_json = excluded.reasons_json,
       metrics_json = excluded.metrics_json,
       vlm_json = excluded.vlm_json,
       annotation_json = excluded.annotation_json,
       evaluation_mode = excluded.evaluation_mode,
       latency_ms = excluded.latency_ms,
       checked_at = excluded.checked_at,
       checked_by_admin_id = excluded.checked_by_admin_id`
  ).run(
    id,
    result.modelId || getLocalAiModelInfo().modelId,
    result.verdict,
    Number(result.confidence) || 0,
    result.spoofScore == null ? null : Number(result.spoofScore),
    JSON.stringify(result.reasons || []),
    JSON.stringify(result.metrics || {}),
    JSON.stringify(result.vlm ?? null),
    JSON.stringify(annotation),
    latencyMs,
    ts,
    checkedByAdminId
  );
  return localAiCheckPublic(db.prepare('SELECT * FROM attendance_local_ai_checks WHERE attendance_id = ?').get(id));
}

export function getLocalAiStatus() {
  return {
    evaluationMode: true,
    scope: 'today_only',
    today: localAiTodayDate(),
    model: getLocalAiModelInfo(),
    vlm: getVlmStatus(),
  };
}

export async function runAttendanceLocalAiVlm({ attendanceId, checkedByAdminId = null }) {
  const id = Number(attendanceId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const row = db.prepare('SELECT id, photo, date FROM attendance WHERE id = ?').get(id);
  if (!row || !row.photo) return null;
  if (row.date !== localAiTodayDate()) return null;
  let existing = db.prepare('SELECT * FROM attendance_local_ai_checks WHERE attendance_id = ?').get(id);
  if (!existing) {
    existing = await checkAttendanceLocalAi({ attendanceId: id, checkedByAdminId });
  }
  const vlm = await runVlmAnalysis(row.photo);
  db.prepare('UPDATE attendance_local_ai_checks SET vlm_json = ? WHERE attendance_id = ?')
    .run(JSON.stringify(vlm), id);
  return localAiCheckPublic(db.prepare('SELECT * FROM attendance_local_ai_checks WHERE attendance_id = ?').get(id));
}
