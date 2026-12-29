// Passive anti-spoofing integration for the mobile attendance terminal.
// Model: AntiSpoofing_bin_1.5_128.onnx (ONNX Runtime Web).
// Upstream reference: hairymax/Face-AntiSpoofing; see manifest.json for
// checksum/provenance and the unresolved licensing gate.
//
// Class ordering was verified from upstream video_predict.py:
//   label = argmax(softmax(logits)); label 0 = REAL, label 1 = FAKE.
// Preprocessing mirrors the custom FaceAPI demo (webcam.js): square face crop
// around the detection box, resize onto a 128x128 canvas, RGB planes in 0..1
// CHW. Three crop scales [2.9, 3.2, 3.5] are combined with geometric mean so a
// screen replay that looks real in a tight face crop (2.9) but fake when the
// larger crop includes the screen/frame (3.2-3.5) is rejected, while real faces
// score high across all scales. Area outside the camera frame is
// edge-replicated (not black) because large black borders on close-up faces
// make the model misclassify a real face as fake.
//
// Model v2 = MiniFASNetV2SE hasil fine-tune ulang di Ubuntu (CPU) pada 297
// foto bukti absensi internal (273 live + 24 spoof) + augmentasi replay/print
// sintetis, memakai checklist wide-crop 3.2 (lihat benchmarks/tools/antispoof_finetune.py).

export const ANTISPOOF_MODEL_PATH = '/models/antispoof/AntiSpoofing_bin_1.5_128.onnx';
export const ANTISPOOF_ORT_SCRIPT_PATH = '/ort/ort.min.js';
export const ANTISPOOF_ORT_WASM_BASE = '/ort/';
export const ANTISPOOF_INPUT_SIZE = 128;
export const ANTISPOOF_CROP_SCALES = [2.9, 3.2, 3.5];
export const ANTISPOOF_MIN_FACE_SIZE = 48;
export const ANTISPOOF_LICENSE_STATUS = 'EXPERIMENTAL_INTERNAL_VALIDATION_ONLY';

export function faceCropRect(box, inc) {
  const width = Number(box?.width);
  const height = Number(box?.height);
  const x = Number(box?.x);
  const y = Number(box?.y);
  if (![width, height, x, y, Number(inc)].every(Number.isFinite) || width <= 0 || height <= 0 || inc <= 0) {
    throw new Error('invalid_face_box');
  }
  const size = Math.max(1, Math.round(Math.max(width, height) * inc));
  const xc = x + width / 2;
  const yc = y + height / 2;
  return {
    x: Math.round(xc - size / 2),
    y: Math.round(yc - size / 2),
    size,
  };
}

/**
 * Menghitung operasi drawImage untuk crop persegi; bagian di luar bingkai
 * kamera direplikasi dari piksel tepi terdekat (bukan hitam) agar wajah yang
 * terlalu dekat tidak dinilai fake karena border hitam besar.
 */
export function cropDrawOps(rect, videoWidth, videoHeight) {
  const x = Math.round(Number(rect?.x));
  const y = Math.round(Number(rect?.y));
  const size = Math.round(Number(rect?.size));
  const vw = Math.round(Number(videoWidth));
  const vh = Math.round(Number(videoHeight));
  if (![x, y, size, vw, vh].every(Number.isFinite) || size <= 0 || vw <= 0 || vh <= 0) {
    throw new Error('invalid_crop_rect');
  }
  const sx0 = Math.max(0, x);
  const sy0 = Math.max(0, y);
  const sx1 = Math.min(vw, x + size);
  const sy1 = Math.min(vh, y + size);
  if (sx1 <= sx0 || sy1 <= sy0) throw new Error('crop_outside_video');
  const dx0 = sx0 - x;
  const dy0 = sy0 - y;
  const sw = sx1 - sx0;
  const sh = sy1 - sy0;
  const rightPad = size - (dx0 + sw);
  const bottomPad = size - (dy0 + sh);
  const ops = [];
  const push = (sx, sy, sW, sH, dx, dy, dW, dH) => {
    if (sW > 0 && sH > 0 && dW > 0 && dH > 0) {
      ops.push({ sx, sy, sw: sW, sh: sH, dx, dy, dw: dW, dh: dH });
    }
  };
  push(sx0, sy0, sw, sh, dx0, dy0, sw, sh);
  if (dx0 > 0) push(sx0, sy0, 1, sh, 0, dy0, dx0, sh);
  if (rightPad > 0) push(sx1 - 1, sy0, 1, sh, dx0 + sw, dy0, rightPad, sh);
  if (dy0 > 0) push(sx0, sy0, sw, 1, dx0, 0, sw, dy0);
  if (bottomPad > 0) push(sx0, sy1 - 1, sw, 1, dx0, dy0 + sh, sw, bottomPad);
  if (dx0 > 0 && dy0 > 0) push(sx0, sy0, 1, 1, 0, 0, dx0, dy0);
  if (rightPad > 0 && dy0 > 0) push(sx1 - 1, sy0, 1, 1, dx0 + sw, 0, rightPad, dy0);
  if (dx0 > 0 && bottomPad > 0) push(sx0, sy1 - 1, 1, 1, 0, dy0 + sh, dx0, bottomPad);
  if (rightPad > 0 && bottomPad > 0) push(sx1 - 1, sy1 - 1, 1, 1, dx0 + sw, dy0 + sh, rightPad, bottomPad);
  return ops;
}

export function chwFromRgba(data, width, height) {
  if (!data || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('invalid_rgba_input');
  }
  const plane = width * height;
  if (data.length < plane * 4) throw new Error('rgba_buffer_too_small');
  const chw = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i += 1) {
    chw[i] = data[i * 4] / 255;
    chw[plane + i] = data[i * 4 + 1] / 255;
    chw[2 * plane + i] = data[i * 4 + 2] / 255;
  }
  return chw;
}

/**
 * Gabungkan probabilitas real dari beberapa skala crop dengan geometric mean.
 * Satu skala yang meyakini fake (mis. crop lebih lebar yang melihat bingkai
 * layar replay) menekan skor gabungan; wajah asli tinggi di semua skala.
 */
export function geometricMeanProbability(probabilities) {
  const valid = (Array.isArray(probabilities) ? probabilities : [])
    .map((p) => Number(p))
    .filter((p) => Number.isFinite(p) && p >= 0 && p <= 1);
  if (valid.length === 0) return null;
  if (valid.some((p) => p <= 0)) return 0;
  const logSum = valid.reduce((sum, p) => sum + Math.log(p), 0);
  return Math.min(1, Math.max(0, Math.exp(logSum / valid.length)));
}

export function softmaxRealProbability(logits) {
  if (!logits || typeof logits.length !== 'number' || logits.length !== 2) return null;
  const realLogit = Number(logits[0]);
  const fakeLogit = Number(logits[1]);
  if (!Number.isFinite(realLogit) || !Number.isFinite(fakeLogit)) return null;
  const max = Math.max(realLogit, fakeLogit);
  const eReal = Math.exp(realLogit - max);
  const eFake = Math.exp(fakeLogit - max);
  const sum = eReal + eFake;
  if (!Number.isFinite(sum) || sum <= 0) return null;
  return Math.min(1, Math.max(0, eReal / sum));
}

let padCropCanvas = null;
let padResizeCanvas = null;

function renderFaceCropTensor(video, box, inc, size = ANTISPOOF_INPUT_SIZE) {
  if (typeof document === 'undefined') throw new Error('canvas_unavailable');
  if (!video) throw new Error('video_unavailable');
  const rect = faceCropRect(box, inc);
  if (!padCropCanvas) padCropCanvas = document.createElement('canvas');
  const crop = padCropCanvas;
  if (crop.width !== rect.size || crop.height !== rect.size) {
    crop.width = rect.size;
    crop.height = rect.size;
  }
  const cropCtx = crop.getContext('2d', { willReadFrequently: true });
  if (!cropCtx) throw new Error('canvas_2d_unavailable');
  const vw = Number(video.videoWidth);
  const vh = Number(video.videoHeight);
  if (!Number.isFinite(vw) || !Number.isFinite(vh) || vw <= 0 || vh <= 0) {
    throw new Error('video_dimensions_unavailable');
  }
  for (const op of cropDrawOps(rect, vw, vh)) {
    cropCtx.drawImage(video, op.sx, op.sy, op.sw, op.sh, op.dx, op.dy, op.dw, op.dh);
  }

  if (!padResizeCanvas) padResizeCanvas = document.createElement('canvas');
  const tmp = padResizeCanvas;
  if (tmp.width !== size || tmp.height !== size) {
    tmp.width = size;
    tmp.height = size;
  }
  const tmpCtx = tmp.getContext('2d', { willReadFrequently: true });
  if (!tmpCtx) throw new Error('canvas_2d_unavailable');
  const ratio = size / Math.max(crop.width, crop.height);
  const w = Math.max(1, Math.round(crop.width * ratio));
  const h = Math.max(1, Math.round(crop.height * ratio));
  tmpCtx.drawImage(crop, Math.floor((size - w) / 2), Math.floor((size - h) / 2), w, h);
  const { data } = tmpCtx.getImageData(0, 0, size, size);
  return chwFromRgba(data, size, size);
}

export function createPadTensors(video, box, {
  scales = ANTISPOOF_CROP_SCALES,
  size = ANTISPOOF_INPUT_SIZE,
} = {}) {
  if (!box) throw new Error('face_box_missing');
  if (Math.min(Number(box.width) || 0, Number(box.height) || 0) < ANTISPOOF_MIN_FACE_SIZE) {
    throw new Error('pad_face_too_small');
  }
  return scales.map((inc) => renderFaceCropTensor(video, box, inc, size));
}

function resolveUrl(path) {
  if (typeof window !== 'undefined' && window.location) {
    return new URL(path, window.location.href).href;
  }
  return path;
}

export function createAntiSpoofPad() {
  let worker = null;
  let loadedPromise = null;
  let loadAttempt = 0;
  let inFlight = false;
  let nextId = 1;
  const pending = new Map();

  const rejectAll = (message) => {
    for (const { reject } of pending.values()) {
      const err = new Error(message);
      err.code = 'PAD_WORKER_ERROR';
      reject(err);
    }
    pending.clear();
  };

  const disposeWorker = (reason = 'pad_worker_reset') => {
    loadAttempt += 1;
    const old = worker;
    worker = null;
    loadedPromise = null;
    inFlight = false;
    if (old) {
      old.onmessage = null;
      old.onerror = null;
      try { old.terminate(); } catch { /* ignore */ }
    }
    rejectAll(reason);
  };

  const ensureWorker = () => {
    if (worker) return worker;
    if (typeof Worker === 'undefined') {
      const err = new Error('web_worker_unavailable');
      err.code = 'PAD_WORKER_UNAVAILABLE';
      throw err;
    }
    const created = new Worker(new URL('./antiSpoofWorker.js', import.meta.url));
    worker = created;
    created.onmessage = (event) => {
      if (worker !== created) return;
      const msg = event.data || {};
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.type === 'error') {
        const err = new Error(msg.message || 'pad_worker_error');
        err.code = msg.code || 'PAD_INFERENCE_ERROR';
        entry.reject(err);
      } else {
        entry.resolve(msg);
      }
    };
    created.onerror = (event) => {
      if (worker !== created) return;
      disposeWorker(event?.message || 'pad_worker_crashed');
    };
    return created;
  };

  const request = (message, transferables = []) => new Promise((resolve, reject) => {
    const id = nextId;
    nextId += 1;
    let target;
    try {
      target = ensureWorker();
    } catch (err) {
      reject(err);
      return;
    }
    pending.set(id, { resolve, reject });
    try {
      target.postMessage({ ...message, id }, transferables);
    } catch (err) {
      pending.delete(id);
      reject(err);
    }
  });

  const load = () => {
    if (loadedPromise) return loadedPromise;
    const attempt = loadAttempt;
    const pendingLoad = request({
      type: 'init',
      modelUrl: resolveUrl(ANTISPOOF_MODEL_PATH),
      ortScriptUrl: resolveUrl(ANTISPOOF_ORT_SCRIPT_PATH),
      wasmBaseUrl: resolveUrl(ANTISPOOF_ORT_WASM_BASE),
      inputSize: ANTISPOOF_INPUT_SIZE,
    }).catch((err) => {
      // Kegagalan load tidak boleh di-cache selamanya: scan berikutnya harus
      // bisa mencoba worker baru. Hanya reset bila belum ada attempt lebih baru.
      if (attempt === loadAttempt) {
        disposeWorker(err?.message || 'pad_worker_reset');
      }
      throw err;
    });
    loadedPromise = pendingLoad;
    return pendingLoad;
  };

  const evaluate = async (video, detection) => {
    if (inFlight) {
      const err = new Error('pad_concurrent_session');
      err.code = 'PAD_CONCURRENT_SESSION';
      throw err;
    }
    inFlight = true;
    try {
      await load();
      const box = detection?.detection?.box || detection?.box;
      const tensors = createPadTensors(video, box, { size: ANTISPOOF_INPUT_SIZE });
      const buffers = tensors.map((tensor) => tensor.buffer);
      const response = await request({ type: 'infer', tensors: buffers }, buffers);
      return {
        realProbability: response.realProbability,
        licenseStatus: ANTISPOOF_LICENSE_STATUS,
      };
    } finally {
      inFlight = false;
    }
  };

  // FaceScanOverlay memanggil provider sebagai fungsi sekaligus mengakses
  // properti load/reset/isBusy; semua properti ditempel pada fungsi evaluate.
  return Object.assign(evaluate, {
    modelId: 'antispoofing-bin-1.5-128',
    licenseStatus: ANTISPOOF_LICENSE_STATUS,
    load,
    evaluate,
    pad: evaluate,
    reset: disposeWorker,
    isBusy: () => inFlight,
  });
}
