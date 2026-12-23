import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import db from '../db.js';
import { decodeImageDataUrl, inferFraudPadScores } from '../validation/antispoof.js';
import { computeDHash, hammingDistanceHex, evaluateFraudCheck, DHASH_NEAR_MAX } from '../validation/fraudCheck.js';
import { isDescriptorValid, cosineSimilarity, scoreFromSimilarity } from '../validation/faceRecognition.js';

const safeJson = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const now = () => new Date().toISOString();
const photoHashCache = new Map();
const __dirname = path.dirname(fileURLToPath(import.meta.url));

function fraudModelId() {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'models', 'antispoof', 'manifest.json'), 'utf8'));
    return `${manifest.modelId || 'pad'}:${manifest.sha256 || ''}`;
  } catch {
    return 'pad:unknown';
  }
}

// Saat model PAD berganti (sha256 di manifest berubah), hasil lama tidak
// berlaku lagi: hapus cache verdict agar halaman Bukti Absensi menganalisis
// ulang semua foto dengan model terbaru.
export function ensureFraudModelFresh() {
  try {
    const modelId = fraudModelId();
    const current = db.prepare("SELECT value FROM settings WHERE key = 'fraud_model_id'").get();
    if (current && current.value === modelId) return;
    // Jangan hapus verdict fraud/curiga yang sudah tercatat; hanya hasil valid
    // yang dinilai ulang dengan model baru.
    db.exec("DELETE FROM attendance_fraud_checks WHERE verdict = 'valid'");
    db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('fraud_model_id', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .run(modelId, now());
  } catch (err) {
    console.warn('[fraud] gagal sinkronisasi versi model:', err?.message || err);
  }
}

export function fraudCheckPublic(row) {
  return {
    attendanceId: row.attendance_id,
    verdict: row.verdict,
    score: row.score,
    identityScore: row.identity_score,
    padScore: row.pad_score,
    padWide: row.pad_wide,
    faceCount: row.face_count,
    duplicateOf: String(row.duplicate_of || '').split(',').map((v) => Number(v)).filter((v) => Number.isInteger(v) && v > 0),
    reasons: safeJson(row.reasons_json, []),
    metrics: safeJson(row.metrics_json, {}),
    checkedAt: row.checked_at,
  };
}

function resolveUserFaceDescriptors(row) {
  const stored = safeJson(row?.face_descriptors, []);
  if (Array.isArray(stored) && stored.length > 0) return stored;
  if (row?.id) {
    try {
      const tpl = db
        .prepare("SELECT embedding FROM biometric_templates WHERE employee_id = ? AND status = 'approved' ORDER BY template_version DESC LIMIT 1")
        .get(row.id);
      const embedding = tpl ? safeJson(tpl.embedding, []) : [];
      if (Array.isArray(embedding) && embedding.length > 0) return embedding;
    } catch { /* tabel template mungkin belum tersedia */ }
  }
  return Array.isArray(stored) ? stored : [];
}

function computePhotoMeta(id, photo) {
  if (!photo) return null;
  const cached = photoHashCache.get(id);
  if (cached && cached.photoLength === photo.length) return cached;
  const sha = crypto.createHash('sha256').update(photo).digest('hex');
  let dhash = '';
  try {
    dhash = computeDHash(decodeImageDataUrl(photo));
  } catch {
    dhash = '';
  }
  const meta = { sha, dhash, photoLength: photo.length };
  photoHashCache.set(id, meta);
  return meta;
}

function loadHistoryMeta() {
  const rows = db
    .prepare("SELECT id, username, name, date, timestamp, type, length(photo) AS photo_len FROM attendance WHERE photo != '' ORDER BY id DESC LIMIT 2000")
    .all();
  const map = new Map();
  for (const row of rows) {
    let meta = photoHashCache.get(row.id);
    if (!meta || meta.photoLength !== row.photo_len) {
      const full = db.prepare('SELECT photo FROM attendance WHERE id = ?').get(row.id);
      meta = computePhotoMeta(row.id, full?.photo);
    }
    if (meta) map.set(row.id, { ...meta, row });
  }
  return map;
}

function bestDescriptorScore(descriptor, descriptors) {
  if (!Array.isArray(descriptors) || descriptors.length === 0) return null;
  let best = null;
  for (const stored of descriptors) {
    if (!Array.isArray(stored) || stored.length !== descriptor.length) continue;
    const similarity = cosineSimilarity(descriptor, stored);
    const score = scoreFromSimilarity(similarity);
    if (!best || similarity > best.similarity) best = { similarity, score };
  }
  return best;
}

// Ambil kotak wajah terbesar dari frame bukti mobile lalu skalakan ke ukuran
// foto absensi yang tersimpan (keduanya berasal dari frame kamera yang sama).
export function boxFromEvidence(evidence, photoDataUrl) {
  if (!Array.isArray(evidence)) return null;
  let best = null;
  for (const frame of evidence) {
    const b = frame?.box;
    if (!b) continue;
    const x = Number(b.x);
    const y = Number(b.y);
    const width = Number(b.width);
    const height = Number(b.height);
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue;
    const area = width * height;
    if (!best || area > best.area) {
      best = { area, box: { x, y, width, height }, framePhoto: frame.photo || '' };
    }
  }
  if (!best) return null;
  try {
    const main = decodeImageDataUrl(photoDataUrl);
    let scaleX = 1;
    let scaleY = 1;
    if (best.framePhoto) {
      const frameImg = decodeImageDataUrl(best.framePhoto);
      if (frameImg.width > 0 && frameImg.height > 0) {
        scaleX = main.width / frameImg.width;
        scaleY = main.height / frameImg.height;
      }
    }
    return {
      x: best.box.x * scaleX,
      y: best.box.y * scaleY,
      width: best.box.width * scaleX,
      height: best.box.height * scaleY,
    };
  } catch {
    return null;
  }
}

/**
 * Analisis fraud satu record absensi:
 * - duplikasi foto (SHA-256 + dHash) terhadap seluruh riwayat
 * - kecocokan descriptor wajah dengan data master karyawan & karyawan lain
 * - anti-spoof PAD multi-crop (butuh kotak wajah)
 * Hasil disimpan/diperbarui di tabel attendance_fraud_checks.
 */
export async function checkAttendanceFraud({
  attendanceId,
  descriptor = null,
  box = null,
  evidence = null,
  faceCount = null,
  checkedByAdminId = null,
}) {
  const id = Number(attendanceId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const row = db.prepare('SELECT * FROM attendance WHERE id = ?').get(id);
  if (!row || !row.photo) return null;
  const meta = photoHashCache.get(id)?.photoLength === row.photo.length ? photoHashCache.get(id) : computePhotoMeta(id, row.photo);
  if (!meta) return null;

  const historyMeta = loadHistoryMeta();
  const exactIds = [];
  let bestNear = null;
  for (const [otherId, other] of historyMeta) {
    if (otherId === id) continue;
    if (other.sha === meta.sha) {
      exactIds.push(otherId);
    } else if (meta.dhash && other.dhash) {
      const hamming = hammingDistanceHex(meta.dhash, other.dhash);
      if (hamming <= DHASH_NEAR_MAX && (!bestNear || hamming < bestNear.hamming)) {
        bestNear = { id: otherId, hamming };
      }
    }
  }
  let duplicate = null;
  if (exactIds.length) duplicate = { exact: true, ids: exactIds.slice(0, 5) };
  else if (bestNear) duplicate = { near: true, hamming: bestNear.hamming, ids: [bestNear.id] };

  const validDescriptor = Array.isArray(descriptor) && isDescriptorValid(descriptor) ? descriptor.map(Number) : null;
  let identity = null;
  if (validDescriptor) {
    const users = db.prepare('SELECT * FROM users').all().map((u) => ({ ...u, faceDescriptors: resolveUserFaceDescriptors(u) }));
    const targetUsername = String(row.username || '').toLowerCase();
    const target = users.find((u) => String(u.username || '').toLowerCase() === targetUsername);
    const own = bestDescriptorScore(validDescriptor, target?.faceDescriptors || []);
    let bestOther = null;
    for (const u of users) {
      if (String(u.username || '').toLowerCase() === targetUsername) continue;
      const match = bestDescriptorScore(validDescriptor, u.faceDescriptors || []);
      if (match && (!bestOther || match.score > bestOther.score)) {
        bestOther = { username: u.username, name: u.name, score: match.score };
      }
    }
    identity = {
      username: targetUsername,
      ownScore: own ? own.score : null,
      noMaster: !own,
      bestOther,
    };
  }

  const padBox = box || (evidence ? boxFromEvidence(evidence, row.photo) : null);
  let pad = null;
  let padError = '';
  if (padBox && [padBox.x, padBox.y, padBox.width, padBox.height].every((v) => Number.isFinite(Number(v))) && Number(padBox.width) > 0 && Number(padBox.height) > 0) {
    try {
      pad = await inferFraudPadScores({
        photo: row.photo,
        box: { x: Number(padBox.x), y: Number(padBox.y), width: Number(padBox.width), height: Number(padBox.height) },
      });
    } catch (err) {
      padError = String(err?.message || err).slice(0, 200);
    }
  }

  const finalFaceCount = Number.isFinite(Number(faceCount)) ? Number(faceCount) : null;
  const evaluated = evaluateFraudCheck({ faceCount: finalFaceCount, identity, pad, duplicate, padError });
  // Verdict yang lebih berat (fraud/curiga) tidak boleh turun menjadi valid
  // saat dicek ulang; kenaikan (curiga -> fraud) tetap diizinkan.
  const severity = { valid: 0, suspect: 1, fraud: 2 };
  const existing = db.prepare('SELECT * FROM attendance_fraud_checks WHERE attendance_id = ?').get(id);
  if (existing && severity[existing.verdict] > severity[evaluated.verdict]) {
    return fraudCheckPublic(existing);
  }
  const ts = now();
  db.prepare(
    `INSERT INTO attendance_fraud_checks
     (attendance_id, verdict, score, identity_score, pad_score, pad_wide, face_count, duplicate_of, reasons_json, metrics_json, checked_at, checked_by_admin_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(attendance_id) DO UPDATE SET
       verdict = excluded.verdict, score = excluded.score, identity_score = excluded.identity_score,
       pad_score = excluded.pad_score, pad_wide = excluded.pad_wide, face_count = excluded.face_count,
       duplicate_of = excluded.duplicate_of, reasons_json = excluded.reasons_json, metrics_json = excluded.metrics_json,
       checked_at = excluded.checked_at, checked_by_admin_id = excluded.checked_by_admin_id`
  ).run(
    id,
    evaluated.verdict,
    evaluated.score,
    evaluated.metrics.identityScore,
    evaluated.metrics.padScore,
    evaluated.metrics.padWide,
    evaluated.metrics.faceCount,
    evaluated.duplicateOf.join(','),
    JSON.stringify(evaluated.reasons),
    JSON.stringify(evaluated.metrics),
    ts,
    checkedByAdminId
  );
  return fraudCheckPublic(db.prepare('SELECT * FROM attendance_fraud_checks WHERE attendance_id = ?').get(id));
}

// Jalankan pemeriksaan otomatis di latar belakang (mis. setelah absensi baru masuk).
export function scheduleAutoFraudCheck(payload) {
  setImmediate(() => {
    checkAttendanceFraud(payload).catch((err) => {
      console.warn(`[fraud] auto check #${payload?.attendanceId} gagal: ${err?.message || err}`);
    });
  });
}
