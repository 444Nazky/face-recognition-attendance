import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ort from 'onnxruntime-node';
import { decodeImageDataUrl } from './antispoof.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const LOCAL_AI_FACE_MODEL_PATH = path.join(__dirname, '..', 'models', 'local-ai', 'face_detection_yunet_2023mar.onnx');
const YUNET_SIZE = 640;

let detectorPromise = null;

function sigmoid(value) {
  return 1 / (1 + Math.exp(-value));
}

async function getDetectorSession() {
  if (!detectorPromise) {
    if (!fs.existsSync(LOCAL_AI_FACE_MODEL_PATH)) {
      detectorPromise = Promise.resolve(null);
      return null;
    }
    detectorPromise = ort.InferenceSession.create(LOCAL_AI_FACE_MODEL_PATH, {
      executionMode: 'sequential',
      graphOptimizationLevel: 'all',
      intraOpNumThreads: 1,
      interOpNumThreads: 1,
    }).catch(() => null);
  }
  return detectorPromise;
}

export function prepareYuNetInput(image) {
  const { data, width, height } = image;
  const scale = Math.min(YUNET_SIZE / width, YUNET_SIZE / height);
  const nw = Math.max(1, Math.round(width * scale));
  const nh = Math.max(1, Math.round(height * scale));
  const xo = Math.floor((YUNET_SIZE - nw) / 2);
  const yo = Math.floor((YUNET_SIZE - nh) / 2);
  const out = new Float32Array(3 * YUNET_SIZE * YUNET_SIZE);
  const plane = YUNET_SIZE * YUNET_SIZE;
  for (let y = 0; y < nh; y += 1) {
    const sy = Math.min(height - 1, Math.floor(y / scale));
    for (let x = 0; x < nw; x += 1) {
      const sx = Math.min(width - 1, Math.floor(x / scale));
      const i = (sy * width + sx) * 4;
      const j = (yo + y) * YUNET_SIZE + (xo + x);
      out[j] = data[i + 2]; // BGR, skala 0..255 (sesuai YuNet OpenCV)
      out[plane + j] = data[i + 1];
      out[2 * plane + j] = data[i];
    }
  }
  return { data: out, scale, xo, yo };
}

export function decodeYuNetOutputs(output, meta, originalWidth, originalHeight, threshold = 0.64) {
  const detections = [];
  for (const stride of [8, 16, 32]) {
    const cols = YUNET_SIZE / stride;
    const rows = YUNET_SIZE / stride;
    const cls = output[`cls_${stride}`]?.data;
    const obj = output[`obj_${stride}`]?.data;
    const bbox = output[`bbox_${stride}`]?.data;
    if (!cls || !obj || !bbox) continue;
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const idx = r * cols + c;
        const score = Math.sqrt(sigmoid(cls[idx]) * sigmoid(obj[idx]));
        if (score < threshold) continue;
        const b = idx * 4;
        const cx = ((c + bbox[b]) * stride - meta.xo) / meta.scale;
        const cy = ((r + bbox[b + 1]) * stride - meta.yo) / meta.scale;
        const w = Math.exp(bbox[b + 2]) * stride / meta.scale;
        const h = Math.exp(bbox[b + 3]) * stride / meta.scale;
        const x = Math.max(0, Math.min(originalWidth - 1, cx - w / 2));
        const y = Math.max(0, Math.min(originalHeight - 1, cy - h / 2));
        detections.push({
          score,
          x,
          y,
          width: Math.min(originalWidth - x, w),
          height: Math.min(originalHeight - y, h),
        });
      }
    }
  }
  detections.sort((a, b) => b.score - a.score);
  return detections;
}

export async function detectPrimaryFace(image) {
  const session = await getDetectorSession();
  if (!session) return null;
  const meta = prepareYuNetInput(image);
  const tensor = new ort.Tensor('float32', meta.data, [1, 3, YUNET_SIZE, YUNET_SIZE]);
  const inputName = session.inputNames[0] || 'input';
  const output = await session.run({ [inputName]: tensor });
  const dets = decodeYuNetOutputs(output, meta, image.width, image.height, 0.64);
  return dets[0] || null;
}

function clampBox(box) {
  return {
    x: Math.max(0, Math.min(0.98, box.x)),
    y: Math.max(0, Math.min(0.98, box.y)),
    width: Math.max(0.04, Math.min(1 - Math.max(0, box.x), box.width)),
    height: Math.max(0.04, Math.min(1 - Math.max(0, box.y), box.height)),
  };
}

const round4 = (v) => Math.round(v * 10000) / 10000;

/**
 * Buat metadata marking (kotak/lingkaran + keterangan) untuk foto kategori
 * Manual Review / Fraud Suspected. Koordinat box dinormalisasi 0..1 terhadap
 * ukuran foto agar bisa digambar presisi oleh dashboard pada thumbnail/preview.
 */
export async function buildLocalAiAnnotation({ photo, image = null, result }) {
  if (!result) return null;
  const img = image || decodeImageDataUrl(photo);
  let face = null;
  try {
    face = await detectPrimaryFace(img);
  } catch { face = null; }
  let normalized;
  let shape;
  if (face) {
    const padX = face.width * 0.22;
    const padY = face.height * 0.22;
    normalized = clampBox({
      x: (face.x - padX) / img.width,
      y: (face.y - padY) / img.height,
      width: (face.width + padX * 2) / img.width,
      height: (face.height + padY * 2) / img.height,
    });
    shape = 'circle';
  } else {
    normalized = clampBox({ x: 0.12, y: 0.08, width: 0.76, height: 0.84 });
    shape = 'box';
  }
  const isFraud = result.verdict === 'fraud_suspected';
  const isManual = result.verdict === 'manual_review';
  const label = isFraud ? 'FRAUD SUSPECTED' : isManual ? 'MANUAL REVIEW' : 'AI VALID';
  const color = isFraud ? 'red' : isManual ? 'amber' : 'green';
  const caption = result.reasons?.[0]?.message || 'Hasil pemeriksaan Local AI.';
  return {
    shape,
    box: {
      x: round4(normalized.x),
      y: round4(normalized.y),
      width: round4(normalized.width),
      height: round4(normalized.height),
    },
    label,
    color,
    caption,
    verdict: result.verdict,
    confidence: result.confidence,
    spoofScore: result.spoofScore ?? null,
    faceDetected: Boolean(face),
    imageWidth: img.width,
    imageHeight: img.height,
  };
}
