// Anti-spoofing CNN (MiniFASNet dari Silent-Face-Anti-Spoofing,
// model AntiSpoofing_bin_1.5_128.onnx) dijalankan lokal lewat ONNX Runtime Web (WASM).
// Input: crop wajah persegi 1.5x bbox, resize 128x128, RGB, /255, format NCHW.
// Output: [live, spoof] logits -> softmax.

import * as ort from 'onnxruntime-web/wasm';

const MODEL_URL = '/models/antispoof_128.onnx';
const INPUT_SIZE = 128;
export const ANTISPOOF_REAL_THRESHOLD = 0.55;
export const ANTISPOOF_FAKE_THRESHOLD = 0.45;

let sessionPromise = null;
let cropCanvas = null;

export function loadAntiSpoofModel() {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      ort.env.wasm.wasmPaths = '/ort/';
      ort.env.wasm.numThreads = 1;
      const res = await fetch(MODEL_URL);
      if (!res.ok) throw new Error(`Gagal memuat model anti-spoofing (${res.status})`);
      const buffer = await res.arrayBuffer();
      const session = await ort.InferenceSession.create(new Uint8Array(buffer), {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
      return session;
    })().catch((err) => {
      sessionPromise = null;
      throw new Error(`Gagal memuat model anti-spoofing: ${err?.message || err}`);
    });
  }
  return sessionPromise;
}

export async function predictAntiSpoof(videoEl, box) {
  if (!videoEl || !videoEl.videoWidth || !box) return null;
  const session = await loadAntiSpoofModel();
  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  const size = INPUT_SIZE;
  if (!cropCanvas) cropCanvas = document.createElement('canvas');
  cropCanvas.width = size;
  cropCanvas.height = size;
  const ctx = cropCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  // Crop persegi diperbesar 1.5x dari bbox wajah; sisi di luar frame diisi hitam.
  const side = Math.max(box.width, box.height) * 1.5;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const sx = cx - side / 2;
  const sy = cy - side / 2;
  const x1 = Math.max(0, sx);
  const y1 = Math.max(0, sy);
  const x2 = Math.min(vw, sx + side);
  const y2 = Math.min(vh, sy + side);
  const sw = x2 - x1;
  const sh = y2 - y1;
  if (sw <= 1 || sh <= 1) return null;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, size, size);
  const scale = size / side;
  ctx.drawImage(
    videoEl,
    x1,
    y1,
    sw,
    sh,
    (x1 - sx) * scale,
    (y1 - sy) * scale,
    sw * scale,
    sh * scale
  );

  const data = ctx.getImageData(0, 0, size, size).data;
  const plane = size * size;
  const input = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i += 1) {
    const p = i * 4;
    input[i] = data[p] / 255;
    input[plane + i] = data[p + 1] / 255;
    input[2 * plane + i] = data[p + 2] / 255;
  }

  const tensor = new ort.Tensor('float32', input, [1, 3, size, size]);
  const out = await session.run({ input: tensor });
  const logits = out.output.data;
  const l0 = logits[0];
  const l1 = logits[1];
  const m = Math.max(l0, l1);
  const e0 = Math.exp(l0 - m);
  const e1 = Math.exp(l1 - m);
  const real = e0 / (e0 + e1);
  return { real, spoof: 1 - real, isReal: real >= ANTISPOOF_REAL_THRESHOLD };
}
