// Anti-spoofing CNN (MiniFASNet dari Silent-Face-Anti-Spoofing,
// model AntiSpoofing_bin_1.5_128.onnx) dijalankan lokal lewat ONNX Runtime Web (WASM).
// Input: crop wajah persegi 1.5x bbox, resize 128x128, RGB, /255, format NCHW.
// Output: [live, spoof] logits -> softmax. Kelas 0 = wajah asli.

import * as ort from 'onnxruntime-web/wasm';

const MODEL_URL = '/models/antispoof_128.onnx';
const INPUT_SIZE = 128;
export const ANTISPOOF_REAL_THRESHOLD = 0.55;
export const ANTISPOOF_FAKE_THRESHOLD = 0.45;

let loadedPromise = null;
let cropCanvas = null;
let cropCtx = null;
const inputBuffer = new Float32Array(3 * INPUT_SIZE * INPUT_SIZE);

export function loadAntiSpoofModel() {
  if (!loadedPromise) {
    loadedPromise = (async () => {
      ort.env.wasm.wasmPaths = '/ort/';
      ort.env.wasm.numThreads = 1;
      const res = await fetch(MODEL_URL);
      if (!res.ok) throw new Error(`Gagal memuat model anti-spoofing (${res.status})`);
      const buffer = await res.arrayBuffer();
      const session = await ort.InferenceSession.create(new Uint8Array(buffer), {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
      const inputName = session.inputNames?.[0] || 'input';
      const outputName = session.outputNames?.[0] || 'output';
      // Pemanasan graf agar inferensi pertama saat scan tidak lambat.
      try {
        const warm = new ort.Tensor('float32', new Float32Array(inputBuffer.length), [
          1,
          3,
          INPUT_SIZE,
          INPUT_SIZE,
        ]);
        await session.run({ [inputName]: warm });
      } catch {
        // pemanasan opsional; tetap lanjut ke inferensi normal
      }
      return { session, inputName, outputName };
    })().catch((err) => {
      loadedPromise = null;
      throw new Error(`Gagal memuat model anti-spoofing: ${err?.message || err}`);
    });
  }
  return loadedPromise;
}

export async function predictAntiSpoof(videoEl, box) {
  if (!videoEl || !videoEl.videoWidth || !box) return null;
  const { session, inputName, outputName } = await loadAntiSpoofModel();
  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  const size = INPUT_SIZE;
  if (!cropCanvas) {
    cropCanvas = document.createElement('canvas');
    cropCanvas.width = size;
    cropCanvas.height = size;
  }
  if (!cropCtx) cropCtx = cropCanvas.getContext('2d', { willReadFrequently: true });
  if (!cropCtx) return null;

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
  cropCtx.fillStyle = '#000';
  cropCtx.fillRect(0, 0, size, size);
  const scale = size / side;
  cropCtx.drawImage(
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

  const data = cropCtx.getImageData(0, 0, size, size).data;
  const plane = size * size;
  for (let i = 0; i < plane; i += 1) {
    const p = i * 4;
    inputBuffer[i] = data[p] / 255;
    inputBuffer[plane + i] = data[p + 1] / 255;
    inputBuffer[2 * plane + i] = data[p + 2] / 255;
  }

  const tensor = new ort.Tensor('float32', inputBuffer, [1, 3, size, size]);
  const out = await session.run({ [inputName]: tensor });
  const logits = out[outputName]?.data;
  if (!logits || logits.length < 2) {
    throw new Error('Format keluaran model anti-spoofing tidak dikenali');
  }
  // Kelas 0 = live; kelas lain (print/replay) dianggap spoof.
  let maxLogit = -Infinity;
  for (let i = 0; i < logits.length; i += 1) {
    if (logits[i] > maxLogit) maxLogit = logits[i];
  }
  let sumExp = 0;
  for (let i = 0; i < logits.length; i += 1) sumExp += Math.exp(logits[i] - maxLogit);
  const real = Math.exp(logits[0] - maxLogit) / sumExp;
  return { real, spoof: 1 - real, isReal: real >= ANTISPOOF_REAL_THRESHOLD };
}
