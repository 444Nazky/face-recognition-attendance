import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ort from 'onnxruntime-node';
import jpeg from 'jpeg-js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PAD_MODEL_PATH = path.join(__dirname, '..', 'models', 'antispoof', 'AntiSpoofing_bin_1.5_128.onnx');

export const PAD_INPUT_SIZE = 128;
export const PAD_CROP_SCALES = [1.3, 1.7, 1.9];
export const FRAUD_PAD_SCALES = [1.3, 1.7, 1.9, 3.5];
export const REAL_MEAN_MIN = 0.36;
export const REAL_FLOOR_MEAN = 0.30;
export const REAL_MEDIAN_MIN = 0.24;
export const SPOOF_MEAN_MAX = 0.32;
export const SPOOF_MEDIAN_MAX = 0.25;
export const WIDE_REAL_MEDIAN_MIN = 0.25;
export const WIDE_SPOOF_MEDIAN_MAX = 0.20;
export const MIN_EVIDENCE_FRAMES = 2;
export const MAX_EVIDENCE_FRAMES = 5;
export const MIN_MOTION_SCORE = 0.05;

const DATA_URL_RE = /^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i;
let sessionPromise = null;

export function isImageDataUrl(value) {
  return typeof value === 'string' && DATA_URL_RE.test(value);
}

export function decodeImageDataUrl(dataUrl) {
  if (!isImageDataUrl(dataUrl)) throw new Error('Format foto bukti tidak valid');
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const buffer = Buffer.from(base64, 'base64');
  const decoded = jpeg.decode(buffer, { useTArray: true, formatAsRGBA: true });
  if (!decoded?.width || !decoded?.height || !decoded?.data) throw new Error('Gagal mendekode foto bukti');
  return decoded;
}

function jsRound(value) {
  return Math.floor(value + 0.5);
}

export function faceCropRect(box, inc) {
  const width = Number(box?.width);
  const height = Number(box?.height);
  const x = Number(box?.x);
  const y = Number(box?.y);
  const factor = Number(inc);
  if (![width, height, x, y, factor].every(Number.isFinite) || width <= 0 || height <= 0 || factor <= 0) {
    throw new Error('Kotak wajah bukti tidak valid');
  }
  const size = Math.max(1, jsRound(Math.max(width, height) * factor));
  const cx = x + width / 2;
  const cy = y + height / 2;
  return { x: jsRound(cx - size / 2), y: jsRound(cy - size / 2), size };
}

export function renderPadTensor(rgba, width, height, box, inc, dstSize = PAD_INPUT_SIZE) {
  const rect = faceCropRect(box, inc);
  const plane = dstSize * dstSize;
  const out = new Float32Array(3 * plane);
  const scale = rect.size / dstSize;
  const maxCoord = rect.size - 1;
  for (let dy = 0; dy < dstSize; dy += 1) {
    const sy = Math.min(maxCoord, Math.max(0, (dy + 0.5) * scale - 0.5));
    const cy0 = Math.floor(sy);
    const cy1 = Math.min(rect.size - 1, cy0 + 1);
    const fy = sy - cy0;
    const fy1 = 1 - fy;
    const py0 = Math.min(height - 1, Math.max(0, rect.y + cy0));
    const py1 = Math.min(height - 1, Math.max(0, rect.y + cy1));
    for (let dx = 0; dx < dstSize; dx += 1) {
      const sx = Math.min(maxCoord, Math.max(0, (dx + 0.5) * scale - 0.5));
      const cx0 = Math.floor(sx);
      const cx1 = Math.min(rect.size - 1, cx0 + 1);
      const fx = sx - cx0;
      const fx1 = 1 - fx;
      const px0 = Math.min(width - 1, Math.max(0, rect.x + cx0));
      const px1 = Math.min(width - 1, Math.max(0, rect.x + cx1));
      const i00 = (py0 * width + px0) * 4;
      const i10 = (py0 * width + px1) * 4;
      const i01 = (py1 * width + px0) * 4;
      const i11 = (py1 * width + px1) * 4;
      const w00 = fx1 * fy1;
      const w10 = fx * fy1;
      const w01 = fx1 * fy;
      const w11 = fx * fy;
      const idx = dy * dstSize + dx;
      out[idx] = (rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11) / 255;
      out[plane + idx] = (rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11) / 255;
      out[2 * plane + idx] = (rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11) / 255;
    }
  }
  return out;
}

export function softmaxReal(logits) {
  const realLogit = Number(logits?.[0]);
  const fakeLogit = Number(logits?.[1]);
  if (!Number.isFinite(realLogit) || !Number.isFinite(fakeLogit)) return null;
  const max = Math.max(realLogit, fakeLogit);
  const eReal = Math.exp(realLogit - max);
  const eFake = Math.exp(fakeLogit - max);
  const sum = eReal + eFake;
  if (!Number.isFinite(sum) || sum <= 0) return null;
  return Math.min(1, Math.max(0, eReal / sum));
}

export function geometricMean(probabilities) {
  if (!Array.isArray(probabilities) || probabilities.length === 0) return null;
  if (probabilities.some((p) => !Number.isFinite(p) || p < 0 || p > 1)) return null;
  if (probabilities.some((p) => p <= 0)) return 0;
  const sum = probabilities.reduce((acc, p) => acc + Math.log(p), 0);
  return Math.exp(sum / probabilities.length);
}

async function getPadSession() {
  if (!sessionPromise) {
    sessionPromise = ort.InferenceSession.create(PAD_MODEL_PATH).catch((err) => {
      sessionPromise = null;
      throw err;
    });
  }
  return sessionPromise;
}

export async function inferFrameScores(frame) {
  if (!frame || !isImageDataUrl(frame.photo)) throw new Error('Foto bukti wajah tidak valid');
  const image = decodeImageDataUrl(frame.photo);
  const box = frame.box;
  if (!box || !Number.isFinite(Number(box.x)) || !Number.isFinite(Number(box.y)) || Number(box.width) <= 0 || Number(box.height) <= 0) {
    throw new Error('Kotak wajah bukti tidak valid');
  }
  const session = await getPadSession();
  const inputName = session.inputNames[0] || 'input';
  const scaleProbs = [];
  for (const inc of PAD_CROP_SCALES) {
    const tensorData = renderPadTensor(image.data, image.width, image.height, box, inc);
    const tensor = new ort.Tensor('float32', tensorData, [1, 3, PAD_INPUT_SIZE, PAD_INPUT_SIZE]);
    const result = await session.run({ [inputName]: tensor });
    const output = result[session.outputNames[0]] || result[Object.keys(result)[0]];
    const probability = softmaxReal(output?.data);
    if (probability == null) throw new Error('Output model PAD tidak valid');
    scaleProbs.push(probability);
  }
  const gm = geometricMean(scaleProbs);
  return { tight: scaleProbs[0], mid: scaleProbs[1], wide: scaleProbs[2], gm };
}

// Skor PAD untuk fraud check foto bukti: selain crop ketat (1.3-1.9) yang
// fokus ke wajah, ambil crop lebar 3.5x yang menangkap bingkai layar/HP dan
// konteks di sekitar wajah. Crop lebar inilah yang membedakan selfie asli dari
// foto yang diambil ulang dari layar HP.
export async function inferFraudPadScores({ photo, box }) {
  if (!isImageDataUrl(photo)) throw new Error('Foto bukti wajah tidak valid');
  const image = decodeImageDataUrl(photo);
  if (!box || !Number.isFinite(Number(box.x)) || !Number.isFinite(Number(box.y)) || Number(box.width) <= 0 || Number(box.height) <= 0) {
    throw new Error('Kotak wajah bukti tidak valid');
  }
  const session = await getPadSession();
  const inputName = session.inputNames[0] || 'input';
  const scales = {};
  for (const inc of FRAUD_PAD_SCALES) {
    const tensorData = renderPadTensor(image.data, image.width, image.height, box, inc);
    const tensor = new ort.Tensor('float32', tensorData, [1, 3, PAD_INPUT_SIZE, PAD_INPUT_SIZE]);
    const result = await session.run({ [inputName]: tensor });
    const output = result[session.outputNames[0]] || result[Object.keys(result)[0]];
    const probability = softmaxReal(output?.data);
    if (probability == null) throw new Error('Output model PAD tidak valid');
    scales[inc] = probability;
  }
  const tight = [scales[1.3], scales[1.7], scales[1.9]];
  return {
    scales,
    tight,
    tightMin: Math.min(...tight),
    tightMax: Math.max(...tight),
    wide: scales[3.5],
  };
}

export function median(values) {
  const list = [...values].filter(Number.isFinite).sort((a, b) => a - b);
  if (!list.length) return null;
  const n = list.length;
  return n % 2 === 1 ? list[Math.floor(n / 2)] : (list[n / 2 - 1] + list[n / 2]) / 2;
}

function cropGrayThumb(image, box, size = 16) {
  const thumb = new Float32Array(size * size);
  const x0 = Math.max(0, Math.min(image.width - 1, Math.round(Number(box.x) || 0)));
  const y0 = Math.max(0, Math.min(image.height - 1, Math.round(Number(box.y) || 0)));
  const w = Math.max(1, Math.min(image.width - x0, Math.round(Number(box.width) || 1)));
  const h = Math.max(1, Math.min(image.height - y0, Math.round(Number(box.height) || 1)));
  for (let ty = 0; ty < size; ty += 1) {
    const sy = y0 + Math.min(h - 1, Math.floor((ty + 0.5) * h / size));
    for (let tx = 0; tx < size; tx += 1) {
      const sx = x0 + Math.min(w - 1, Math.floor((tx + 0.5) * w / size));
      const idx = (sy * image.width + sx) * 4;
      thumb[ty * size + tx] = 0.299 * image.data[idx] + 0.587 * image.data[idx + 1] + 0.114 * image.data[idx + 2];
    }
  }
  return thumb;
}

export function computeMotionScore(frames) {
  if (!Array.isArray(frames) || frames.length < 2) return 0;
  let maxDiff = 0;
  for (let i = 1; i < frames.length; i += 1) {
    const a = frames[i - 1];
    const b = frames[i];
    if (!a.image || !b.image) continue;
    const ta = cropGrayThumb(a.image, a.data.box);
    const tb = cropGrayThumb(b.image, b.data.box);
    let sum = 0;
    for (let k = 0; k < ta.length; k += 1) sum += Math.abs(ta[k] - tb[k]);
    const diff = sum / ta.length;
    if (diff > maxDiff) maxDiff = diff;
  }
  return maxDiff;
}

/**
 * Kebijakan penilaian PAD + liveness/spoof dari skor frame yang sudah dihitung.
 * Dipisah agar bisa diuji tanpa model ONNX.
 */
export function evaluatePadEvidence({ frames, motion = 0 }) {
  const valid = (frames || []).filter((f) => Number.isFinite(f.gm) && Number.isFinite(f.wide));
  const gms = valid.map((f) => f.gm);
  const wides = valid.map((f) => f.wide);
  const tights = valid.map((f) => f.tight);
  const count = valid.length;
  const checks = {
    liveness: { ok: false, reason: '' },
    photoSpoofing: { ok: true, reason: '' },
    screenSpoofing: { ok: true, reason: '' },
    videoReplay: { ok: true, reason: '' },
  };
  if (count < MIN_EVIDENCE_FRAMES) {
    checks.liveness = { ok: false, reason: 'Bukti frame wajah kurang untuk memastikan liveness.' };
    return { ok: false, checks, metrics: { frames: count, motion } };
  }
  const mean = gms.reduce((a, b) => a + b, 0) / count;
  const gmMedian = median(gms);
  const wideMedian = median(wides);
  const tightMedian = median(tights);
  const sorted = [...gms].sort((a, b) => a - b);
  const trimmedMean = count >= 3 ? sorted.slice(1).reduce((a, b) => a + b, 0) / (count - 1) : mean;
  const realScore = count < 3
    ? mean
    : Math.max(trimmedMean, gmMedian);
  const padReal =
    realScore >= REAL_MEAN_MIN &&
    mean >= REAL_FLOOR_MEAN &&
    gmMedian >= REAL_MEDIAN_MIN &&
    wideMedian >= WIDE_REAL_MEDIAN_MIN;
  const avgSpoof = mean <= SPOOF_MEAN_MAX && gmMedian <= SPOOF_MEDIAN_MAX;
  const wideSpoof = wideMedian <= WIDE_SPOOF_MEDIAN_MAX;
  const motionOk = motion >= MIN_MOTION_SCORE;
  const metrics = {
    frames: count,
    motion: Number(motion.toFixed(3)),
    mean: Number(mean.toFixed(4)),
    median: Number(gmMedian.toFixed(4)),
    wideMedian: Number(wideMedian.toFixed(4)),
    tightMedian: Number(tightMedian.toFixed(4)),
    realScore: Number(realScore.toFixed(4)),
  };
  if (padReal && motionOk) {
    checks.liveness = { ok: true, reason: '' };
    return { ok: true, checks, metrics };
  }
  checks.liveness = {
    ok: false,
    reason: !padReal ? 'Wajah tidak lolos pemeriksaan liveness (PAD).' : 'Tidak ada perubahan antar frame untuk memastikan liveness.',
  };
  if (avgSpoof || (tightMedian <= 0.55 && gmMedian <= 0.40)) {
    checks.photoSpoofing = { ok: false, reason: 'Terdeteksi foto cetak / spoof pasif.' };
  }
  if (wideSpoof && (tightMedian >= 0.35 || tightMedian - wideMedian >= 0.25)) {
    checks.screenSpoofing = { ok: false, reason: 'Terdeteksi foto layar HP (crop lebar mencurigakan).' };
  }
  if (motionOk && count >= 3 && !padReal) {
    checks.videoReplay = { ok: false, reason: 'Terdeteksi replay video / pola gerakan dengan skor PAD tidak asli.' };
  }
  if (!avgSpoof && !wideSpoof && checks.photoSpoofing.ok && checks.screenSpoofing.ok) {
    // Tetap tolak: skor tidak cukup yakin wajah asli.
    checks.photoSpoofing = { ok: false, reason: 'Skor keaslian wajah tidak meyakinkan.' };
  }
  return { ok: false, checks, metrics };
}

export async function validateEvidenceFrames(evidence) {
  if (!Array.isArray(evidence) || evidence.length < MIN_EVIDENCE_FRAMES) {
    return evaluatePadEvidence({ frames: [], motion: 0 });
  }
  const frames = evidence.slice(0, MAX_EVIDENCE_FRAMES);
  const decodedFrames = [];
  const scores = [];
  for (const frame of frames) {
    try {
      const image = decodeImageDataUrl(frame.photo);
      const score = await inferFrameScores(frame);
      scores.push(score);
      decodedFrames.push({ image, data: frame, score });
    } catch (err) {
      decodedFrames.push({ image: null, data: frame, error: String(err?.message || err) });
    }
  }
  const motion = computeMotionScore(decodedFrames);
  return {
    ...evaluatePadEvidence({ frames: scores, motion }),
    frameCount: frames.length,
    invalidFrames: frames.length - scores.length,
  };
}
