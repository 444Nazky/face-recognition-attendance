import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ort from 'onnxruntime-node';
import { decodeImageDataUrl } from './antispoof.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const LOCAL_AI_MODEL_DIR = path.join(__dirname, '..', 'models', 'local-ai');
export const LOCAL_AI_MODEL_PATH = path.join(LOCAL_AI_MODEL_DIR, 'mobilenetv3_small_attendance.onnx');
export const LOCAL_AI_MANIFEST_PATH = path.join(LOCAL_AI_MODEL_DIR, 'manifest.json');
export const LOCAL_AI_INPUT_SIZE = 224;
export const LOCAL_AI_DEFAULT_THRESHOLDS = Object.freeze({ validMax: 0.35, fraudMin: 0.75 });
export const LOCAL_AI_DEFAULT_MODEL_ID = 'local-ai-mobilenetv3-small-v1';

const IMAGENET_MEAN = [0.485, 0.456, 0.406];
const IMAGENET_STD = [0.229, 0.224, 0.225];

let sessionPromise = null;
let manifestCache = null;

function readManifest() {
  if (manifestCache) return manifestCache;
  try {
    const parsed = JSON.parse(fs.readFileSync(LOCAL_AI_MANIFEST_PATH, 'utf8'));
    manifestCache = parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    manifestCache = {};
  }
  return manifestCache;
}

export function getLocalAiThresholds() {
  const t = readManifest()?.thresholds || {};
  const validMax = Number.isFinite(Number(t.validMax)) ? Number(t.validMax) : LOCAL_AI_DEFAULT_THRESHOLDS.validMax;
  const fraudMin = Number.isFinite(Number(t.fraudMin)) ? Number(t.fraudMin) : LOCAL_AI_DEFAULT_THRESHOLDS.fraudMin;
  return { validMax, fraudMin };
}

export function getLocalAiModelInfo() {
  const manifest = readManifest();
  let fileAvailable = false;
  let sizeBytes = null;
  try {
    const stat = fs.statSync(LOCAL_AI_MODEL_PATH);
    fileAvailable = stat.isFile() && stat.size > 0;
    sizeBytes = stat.size;
  } catch { /* model belum terpasang */ }
  const thresholds = getLocalAiThresholds();
  return {
    modelId: manifest.modelId || LOCAL_AI_DEFAULT_MODEL_ID,
    file: manifest.file || path.basename(LOCAL_AI_MODEL_PATH),
    architecture: manifest.architecture || 'MobileNetV3-Small (ONNX, CPU)',
    inputSize: LOCAL_AI_INPUT_SIZE,
    thresholds,
    available: fileAvailable,
    sizeBytes,
    license: manifest.license || null,
    evaluationOnly: true,
  };
}

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/**
 * Preprocessing yang sama dengan training Python:
 * seluruh foto di-letterbox ke 224x224 (rasio dipertahankan, padding hitam),
 * RGB, normalisasi ImageNet, layout NCHW float32.
 */
export function renderLocalAiTensor(image, size = LOCAL_AI_INPUT_SIZE) {
  if (!image || !image.width || !image.height || !image.data) {
    throw new Error('Citra bukti tidak valid untuk model Local AI');
  }
  const { data, width, height } = image;
  const scale = Math.min(size / width, size / height);
  const nw = Math.max(1, Math.round(width * scale));
  const nh = Math.max(1, Math.round(height * scale));
  const xOff = Math.floor((size - nw) / 2);
  const yOff = Math.floor((size - nh) / 2);
  const plane = size * size;
  const out = new Float32Array(3 * plane);
  // Padding hitam harus dinormalisasi seperti piksel RGB (0,0,0) saat training.
  for (let c = 0; c < 3; c += 1) {
    out.fill(-IMAGENET_MEAN[c] / IMAGENET_STD[c], c * plane, (c + 1) * plane);
  }
  const sxScale = width / nw;
  const syScale = height / nh;
  for (let dy = 0; dy < nh; dy += 1) {
    const sy = Math.max(0, Math.min(height - 1, (dy + 0.5) * syScale - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(height - 1, y0 + 1);
    const wy = sy - y0;
    for (let dx = 0; dx < nw; dx += 1) {
      const sx = Math.max(0, Math.min(width - 1, (dx + 0.5) * sxScale - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(width - 1, x0 + 1);
      const wx = sx - x0;
      const i00 = (y0 * width + x0) * 4;
      const i10 = (y0 * width + x1) * 4;
      const i01 = (y1 * width + x0) * 4;
      const i11 = (y1 * width + x1) * 4;
      const w00 = (1 - wx) * (1 - wy);
      const w10 = wx * (1 - wy);
      const w01 = (1 - wx) * wy;
      const w11 = wx * wy;
      const r = data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11;
      const g = data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11;
      const b = data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11;
      const idx = (dy + yOff) * size + (dx + xOff);
      const rr = Math.round(r);
      const gg = Math.round(g);
      const bb = Math.round(b);
      out[idx] = (rr / 255 - IMAGENET_MEAN[0]) / IMAGENET_STD[0];
      out[plane + idx] = (gg / 255 - IMAGENET_MEAN[1]) / IMAGENET_STD[1];
      out[2 * plane + idx] = (bb / 255 - IMAGENET_MEAN[2]) / IMAGENET_STD[2];
    }
  }
  return out;
}

async function getSession() {
  if (!sessionPromise) {
    if (!fs.existsSync(LOCAL_AI_MODEL_PATH)) {
      throw new Error('Model Local AI belum terpasang di server');
    }
    const threads = Math.max(1, Number(process.env.LOCAL_AI_THREADS || 2) || 2);
    sessionPromise = ort.InferenceSession.create(LOCAL_AI_MODEL_PATH, {
      executionMode: 'sequential',
      graphOptimizationLevel: 'all',
      intraOpNumThreads: threads,
      interOpNumThreads: 1,
    }).catch((err) => {
      sessionPromise = null;
      throw err;
    });
  }
  return sessionPromise;
}

export function softmaxSpofProbability(logits) {
  if (!logits || logits.length < 2) return null;
  const a = Number(logits[0]);
  const b = Number(logits[1]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  const m = Math.max(a, b);
  const ea = Math.exp(a - m);
  const eb = Math.exp(b - m);
  return eb / (ea + eb);
}

export async function inferLocalAiSpoofProbability(photo) {
  const image = decodeImageDataUrl(photo);
  const data = renderLocalAiTensor(image, LOCAL_AI_INPUT_SIZE);
  const session = await getSession();
  const inputName = session.inputNames[0] || 'input';
  const tensor = new ort.Tensor('float32', data, [1, 3, LOCAL_AI_INPUT_SIZE, LOCAL_AI_INPUT_SIZE]);
  const started = performance.now();
  const result = await session.run({ [inputName]: tensor });
  const outputName = session.outputNames[0] || Object.keys(result)[0];
  const output = result[outputName] || result[Object.keys(result)[0]];
  const probability = softmaxSpofProbability(output?.data);
  if (probability == null) throw new Error('Output model Local AI tidak valid');
  return { spoofProbability: probability, inferenceMs: performance.now() - started };
}

// Skor anti-spoofing hairymax (PAD) untuk foto bukti. Kotak wajah dari YuNet
// lokal; jika wajah tidak terdeteksi, pakai area tengah sebagai fallback.
export async function inferHairymaxPad(photo) {
  const image = decodeImageDataUrl(photo);
  const { detectPrimaryFace } = await import('./localAiMarking.js');
  const face = await detectPrimaryFace(image);
  const box = face
    ? { x: face.x, y: face.y, width: face.width, height: face.height }
    : { x: image.width * 0.2, y: image.height * 0.15, width: image.width * 0.6, height: image.height * 0.7 };
  const { inferFraudPadScores } = await import('./antispoof.js');
  const pad = await inferFraudPadScores({ photo, box });
  return { padWide: pad.wide, faceDetected: Boolean(face) };
}

/**
 * Gabungkan probabilitas spoof MobileNet dengan probabilitas wajah-asli PAD.
 * liveProb = min(live MobileNet, pad real), sehingga salah satu model yang
 * sangat yakin spoof tidak bisa lolos sebagai valid. Bila PAD sangat tidak
 * yakin wajah asli (< 0.5) hasil dikunci minimal Fraud Suspected, karena PAD
 * hairymax terkalibrasi tajam (spoof nyata ~0, live ~1).
 */
export function fuseWithPad(mobileNetSpoof, padWide) {
  const mb = clamp01(mobileNetSpoof);
  if (padWide == null || !Number.isFinite(Number(padWide))) {
    return { combined: mb, source: 'mobilenet_only' };
  }
  const pad = clamp01(padWide);
  const live = Math.min(1 - mb, pad);
  let combined = 1 - live;
  let source = pad < 1 - mb ? 'pad' : 'mobilenet';
  if (pad < 0.5 && combined < 0.9) {
    combined = 0.9;
    source = 'pad';
  } else if (pad < 0.75 && combined < 0.6) {
    combined = 0.6;
    source = 'pad';
  }
  return { combined, source };
}

/**
 * Local AI tidak boleh menurunkan kategori sistem fraud existing (multi-wajah,
 * duplikasi, identitas, PAD) menjadi Valid. Jika existing Curiga -> minimal
 * Manual Review; jika existing Fraud -> minimal Fraud Suspected, beserta
 * alasan dari sistem existing. Hanya membaca hasil existing (audit terpisah).
 */
export function applyExistingFraudContext(result, existingFraud) {
  if (!result || !existingFraud || existingFraud.verdict === 'valid') return result;
  const isFraudSignal = existingFraud.verdict === 'fraud';
  const promoted = isFraudSignal ? 'fraud_suspected' : 'manual_review';
  const score = Number.isFinite(Number(existingFraud.score)) ? Math.round(Number(existingFraud.score)) : null;
  const existingMessages = Array.isArray(existingFraud.reasons)
    ? existingFraud.reasons.map((r) => r.message).filter(Boolean)
    : [];
  const detail = existingMessages.length ? existingMessages.join(' ') : 'Sistem fraud existing menandai foto ini memerlukan pemeriksaan.';
  const code = isFraudSignal ? 'existing_fraud_fraud' : 'existing_fraud_suspect';
  const severity = isFraudSignal ? 'high' : 'medium';
  const metrics = {
    ...(result.metrics || {}),
    existingFraudVerdict: existingFraud.verdict,
    existingFraudScore: score,
  };
  const rank = { valid: 0, manual_review: 1, fraud_suspected: 2 };
  if (rank[result.verdict] >= rank[promoted]) {
    return {
      ...result,
      metrics,
      reasons: [
        ...(result.reasons || []),
        {
          code,
          severity,
          message: `Sistem fraud existing juga menandai ${isFraudSignal ? 'Fraud' : 'Curiga'} (${score ?? '-'}%): ${detail}`,
        },
      ],
    };
  }
  return {
    ...result,
    verdict: promoted,
    confidence: Math.max(Number(result.confidence) || 0, score ?? 0),
    reasons: [
      {
        code,
        severity,
        message: `Sistem fraud existing menandai ${isFraudSignal ? 'Fraud' : 'Curiga'} (${score ?? '-'}%): ${detail} Local AI mengikuti kategori tersebut dan tidak menyatakan Valid.`,
      },
      ...(result.reasons || []),
    ],
    metrics,
  };
}

/**
 * Mengubah probabilitas spoof menjadi verdict evaluasi:
 * - valid: spoof <= validMax
 * - fraud_suspected: spoof >= fraudMin
 * - manual_review: di antara kedua ambang
 * Tidak pernah mengubah data absensi; hasil hanya untuk pemeriksaan tambahan.
 */
export function classifyLocalAiProbability({ spoofProbability, thresholds, modelId, latencyMs = null }) {
  const t = thresholds || getLocalAiThresholds();
  const p = clamp01(spoofProbability);
  const spoofScore = Math.round(p * 1000) / 10;
  const confidence = Math.round(Math.max(p, 1 - p) * 100);
  const thresholdInfo = `valid <= ${Math.round(t.validMax * 100)}%, fraud suspected >= ${Math.round(t.fraudMin * 100)}%`;
  const metrics = {
    spoofProbability: Number(p.toFixed(4)),
    validMax: t.validMax,
    fraudMin: t.fraudMin,
    decision: 'evaluation_only',
  };
  if (latencyMs != null) metrics.latencyMs = Math.round(latencyMs);
  if (p >= t.fraudMin) {
    return {
      verdict: 'fraud_suspected',
      confidence,
      spoofScore,
      modelId: modelId || getLocalAiModelInfo().modelId,
      reasons: [{
        code: 'local_ai_spoof_pattern',
        severity: 'high',
        message: `Local AI mendeteksi indikasi pola foto layar/cetakan/manipulasi (skor kecurigaan ${spoofScore}%, ambang ${thresholdInfo}).`,
      }],
      metrics,
    };
  }
  if (p <= t.validMax) {
    return {
      verdict: 'valid',
      confidence,
      spoofScore,
      modelId: modelId || getLocalAiModelInfo().modelId,
      reasons: [{
        code: 'local_ai_no_spoof_pattern',
        severity: 'info',
        message: `Local AI tidak menemukan indikasi kuat foto layar/cetakan/manipulasi (skor kecurigaan ${spoofScore}%, ambang ${thresholdInfo}).`,
      }],
      metrics,
    };
  }
  return {
    verdict: 'manual_review',
    confidence,
    spoofScore,
    modelId: modelId || getLocalAiModelInfo().modelId,
    reasons: [{
      code: 'local_ai_uncertain',
      severity: 'medium',
      message: `Skor kecurigaan Local AI ${spoofScore}% berada di zona abu-abu (${thresholdInfo}); perlu tinjauan manual.`,
    }],
    metrics,
  };
}

export async function analyzePhotoLocalAi(photo) {
  const started = performance.now();
  const info = getLocalAiModelInfo();
  try {
    const { spoofProbability, inferenceMs } = await inferLocalAiSpoofProbability(photo);
    // Second opinion anti-spoofing (model PAD hairymax yang sudah berjalan).
    // Hanya membaca skor; tidak menulis ke tabel fraud existing.
    let pad = null;
    try {
      pad = await inferHairymaxPad(photo);
    } catch {
      pad = null;
    }
    const fused = fuseWithPad(spoofProbability, pad?.padWide);
    const classified = classifyLocalAiProbability({
      spoofProbability: fused.combined,
      thresholds: info.thresholds,
      modelId: info.modelId,
      latencyMs: performance.now() - started,
    });
    classified.metrics.inferenceMs = Math.round(inferenceMs);
    classified.metrics.mobileNetSpoof = Number(spoofProbability.toFixed(4));
    classified.metrics.padWide = pad?.padWide ?? null;
    classified.metrics.padFaceDetected = pad?.faceDetected ?? null;
    classified.metrics.fusion = fused.source;
    if (pad?.padWide != null && pad.padWide < 0.5) {
      classified.reasons.push({
        code: 'pad_hairymax_spoof',
        severity: 'high',
        message: `Anti-spoofing hairymax juga menilai foto ini bukan wajah asli (skor asli ${Math.round(pad.padWide * 100)}%)${fused.source === 'pad' ? ', sehingga hasil MobileNet yang ragu dinaikkan menjadi mencurigakan' : ''}.`,
      });
    }
    return classified;
  } catch (err) {
    const message = String(err?.message || err).slice(0, 240);
    return {
      verdict: 'manual_review',
      confidence: 0,
      spoofScore: null,
      modelId: info.modelId,
      reasons: [{
        code: 'local_ai_unavailable',
        severity: 'medium',
        message: `Local AI tidak dapat menganalisis foto ini (${message}); perlu tinjauan manual.`,
      }],
      metrics: {
        error: message,
        decision: 'evaluation_only',
        latencyMs: Math.round(performance.now() - started),
      },
    };
  }
}
