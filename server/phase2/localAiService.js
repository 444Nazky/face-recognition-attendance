import db from '../db.js';
import { analyzePhotoLocalAi, getLocalAiModelInfo, applyExistingFraudContext } from '../validation/localAi.js';
import { getVlmStatus, runVlmAnalysis } from '../validation/localAiVlm.js';
import { buildLocalAiAnnotation } from '../validation/localAiMarking.js';
import { wibParts } from '../validation/attendanceRules.js';

const safeJson = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const now = () => new Date().toISOString();
export const localAiTodayDate = () => wibParts(new Date()).date;
let watcherTimer = null;
let watcherRunning = false;
let watcherIntervalMs = 0;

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

  let result = await analyzePhotoLocalAi(row.photo);
  // Baca hasil fraud existing (tanpa mengubahnya) agar Local AI tidak
  // menyatakan Valid saat sistem existing menandai Curiga/Fraud.
  const fraudRow = db.prepare('SELECT verdict, score, reasons_json FROM attendance_fraud_checks WHERE attendance_id = ?').get(id);
  if (fraudRow) {
    result = applyExistingFraudContext(result, {
      verdict: fraudRow.verdict,
      score: fraudRow.score,
      reasons: safeJson(fraudRow.reasons_json, []),
    });
  }
  // Setiap foto (termasuk valid) mendapat marking kotak/lingkaran + keterangan.
  let annotation = null;
  try {
    annotation = await buildLocalAiAnnotation({ photo: row.photo, result });
  } catch {
    annotation = null;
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
    alwaysOn: true,
    watcherActive: Boolean(watcherTimer),
    watcherIntervalMs: watcherIntervalMs || null,
    model: getLocalAiModelInfo(),
    vlm: getVlmStatus(),
  };
}

/**
 * Pindai foto absensi HARI INI yang belum punya hasil Local AI (atau hasil
 * non-valid yang belum punya marking). Dipakai watcher selalu-aktif di server;
 * tidak pernah memindai foto historis.
 */
export async function scanTodayLocalAiMissing({ limit = 200, checkedByAdminId = null } = {}) {
  if (watcherRunning) return { scanned: 0, skipped: true, today: localAiTodayDate() };
  watcherRunning = true;
  try {
    const today = localAiTodayDate();
    const max = Math.max(1, Math.min(1000, Number(limit) || 200));
    const rows = db.prepare(
      `SELECT a.id FROM attendance a
       LEFT JOIN attendance_local_ai_checks c ON c.attendance_id = a.id
       WHERE a.date = ? AND a.photo != ''
         AND (
           c.attendance_id IS NULL
           OR c.annotation_json IS NULL OR c.annotation_json = '' OR c.annotation_json = '{}' OR c.annotation_json = 'null'
           OR EXISTS (
             SELECT 1 FROM attendance_fraud_checks f
             WHERE f.attendance_id = a.id AND (
               (f.verdict = 'fraud' AND c.verdict != 'fraud_suspected')
               OR (f.verdict = 'suspect' AND c.verdict = 'valid')
             )
           )
         )
       ORDER BY a.id ASC LIMIT ?`
    ).all(today, max);
    let scanned = 0;
    for (const row of rows) {
      const result = await checkAttendanceLocalAi({ attendanceId: row.id, checkedByAdminId });
      if (result) scanned += 1;
    }
    return { scanned, skipped: false, today };
  } finally {
    watcherRunning = false;
  }
}

// Dipanggil saat absensi baru tersimpan agar foto langsung diperiksa tanpa
// menunggu dashboard dibuka.
export function scheduleAutoLocalAiCheck({ attendanceId, checkedByAdminId = null }) {
  setImmediate(() => {
    checkAttendanceLocalAi({ attendanceId, checkedByAdminId }).catch((err) => {
      console.warn(`[local-ai] auto check #${attendanceId} gagal: ${err?.message || err}`);
    });
  });
}

// Watcher selalu-aktif: cek awal setelah server hidup lalu periodik (default
// 5 menit) untuk memastikan seluruh foto absensi hari ini terverifikasi.
export function startLocalAiWatcher({ intervalMs } = {}) {
  if (watcherTimer) return watcherTimer;
  watcherIntervalMs = Math.max(30000, Number(intervalMs || process.env.LOCAL_AI_WATCH_INTERVAL_MS || 300000) || 300000);
  const tick = () => {
    if (watcherRunning) return;
    scanTodayLocalAiMissing()
      .then((res) => {
        if (res?.scanned) console.log(`[local-ai] watcher memindai ${res.scanned} foto hari ini (${res.today})`);
      })
      .catch((err) => console.warn(`[local-ai] watcher gagal: ${err?.message || err}`));
  };
  const initial = setTimeout(tick, 3000);
  initial.unref?.();
  watcherTimer = setInterval(tick, watcherIntervalMs);
  watcherTimer.unref?.();
  return watcherTimer;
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
