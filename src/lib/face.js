import * as faceapi from '@vladmandic/face-api';
import {
  isFaceFullyInsideScanFrame,
  validateFaceCount,
  validateFacePosition,
  validateImageQualityResult,
} from './faceValidation.js';
import { drawAttendanceStamp } from './photoStamp.js';

export const MATCH_SCORE_THRESHOLD = 95;
export const FACE_EMBEDDING_MODEL = 'experimental-browser-faceapi-128';
export const FACE_EMBEDDING_DIMENSION = 128;
export const GOOD_FRAMES_REQUIRED = 3;
// Ambang kecocokan uji live pendaftaran wajah dibuat lebih ketat.
export const ENROLL_MATCH_THRESHOLD = 98;
// Pendaftaran wajah memakai perekaman beruntun (burst capture) frontal,
// minimal 150 sampel gambar seperti panel Image Samples Teachable Machine.
export const ENROLL_TARGET_SAMPLES = 150;
export const ENROLL_CLUSTER_COUNT = 3;
const SHARPNESS_MIN = 10;
const BRIGHTNESS_MIN = 15;
const BRIGHTNESS_MAX = 245;

let modelsPromise = null;
let warmupPromise = null;

export function loadFaceModels() {
  if (!modelsPromise) {
    modelsPromise = Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri('/models'),
      faceapi.nets.faceLandmark68Net.loadFromUri('/models'),
      faceapi.nets.faceRecognitionNet.loadFromUri('/models'),
    ]).catch((err) => {
      modelsPromise = null;
      throw new Error(`Gagal memuat model pengenalan wajah: ${err.message || err}`);
    });
  }
  return modelsPromise;
}

// Pemanasan model agar scan pertama tidak menunggu kompilasi graf TF.js.
export async function warmupFaceModels() {
  await loadFaceModels();
  if (warmupPromise) return warmupPromise;
  warmupPromise = (async () => {
    try {
      if (typeof document === 'undefined') return;
      const detectorCanvas = document.createElement('canvas');
      detectorCanvas.width = 192;
      detectorCanvas.height = 192;
      const dctx = detectorCanvas.getContext('2d');
      if (dctx) {
        dctx.fillStyle = '#808080';
        dctx.fillRect(0, 0, 192, 192);
        const options = new faceapi.TinyFaceDetectorOptions({ inputSize: 192, scoreThreshold: 0.5 });
        await faceapi.detectAllFaces(detectorCanvas, options);
      }
      // Warmup langsung landmark & recognition net (tidak butuh wajah terdeteksi).
      const faceCanvas = document.createElement('canvas');
      faceCanvas.width = 128;
      faceCanvas.height = 128;
      const fctx = faceCanvas.getContext('2d');
      if (fctx) {
        fctx.fillStyle = '#808080';
        fctx.fillRect(0, 0, 128, 128);
        try { await faceapi.nets.faceLandmark68Net.detectLandmarks(faceCanvas); } catch { /* best effort */ }
        try { await faceapi.nets.faceRecognitionNet.computeFaceDescriptor(faceCanvas); } catch { /* best effort */ }
      }
    } catch {
      warmupPromise = null;
    }
  })();
  return warmupPromise;
}

function detectorOptions() {
  return new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 });
}

export async function detectFace(videoOrCanvas, opts = {}) {
  const options = opts.inputSize
    ? new faceapi.TinyFaceDetectorOptions({
        inputSize: opts.inputSize,
        scoreThreshold: opts.scoreThreshold || 0.5,
      })
    : detectorOptions();
  return faceapi
    .detectSingleFace(videoOrCanvas, options)
    .withFaceLandmarks()
    .withFaceDescriptor();
}

// Validasi scan mobile: tepat satu wajah, kualitas gambar, dan posisi wajah
// sepenuhnya di dalam bingkai kamera.
export async function detectScanFace(videoOrCanvas, opts = {}) {
  const options = new faceapi.TinyFaceDetectorOptions({
    inputSize: opts.inputSize || 192,
    scoreThreshold: opts.scoreThreshold || 0.5,
  });
  const detections = await faceapi
    .detectAllFaces(videoOrCanvas, options)
    .withFaceLandmarks()
    .withFaceDescriptors();
  const list = Array.isArray(detections) ? detections : [];
  const countCheck = validateFaceCount(list);
  if (!countCheck.ok) {
    return {
      ...countCheck,
      det: list[0] || null,
      detections: list,
      detectionCount: list.length,
      box: list[0]?.detection?.box || null,
    };
  }
  const det = list[0];
  const box = det.detection?.box;
  const quality = checkFrameQuality(videoOrCanvas, box);
  const qualityCheck = validateImageQualityResult(quality);
  if (!qualityCheck.ok) {
    return { ...qualityCheck, det, detections: list, detectionCount: 1, box, quality };
  }
  const pose = checkScanPose(det);
  const positionCheck = validateFacePosition(
    box,
    videoOrCanvas?.videoWidth || 0,
    videoOrCanvas?.videoHeight || 0,
    pose,
  );
  if (!positionCheck.ok) {
    return { ...positionCheck, det, detections: list, detectionCount: 1, box, quality, pose };
  }
  return {
    ok: true,
    stage: 'passed',
    reason: '',
    det,
    detections: list,
    detectionCount: 1,
    box,
    quality,
    pose,
  };
}

export { isFaceFullyInsideScanFrame };

export function euclideanDistance(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

export function scoreFromSimilarity(similarity) {
  return Math.max(0, Math.min(100, Math.round(similarity * 100)));
}

export function cosineSimilarity(a, b) {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (!normA || !normB) return -1;
  return dot / Math.sqrt(normA * normB);
}

export function bestMatchForUser(descriptor, faceDescriptors) {
  if (!Array.isArray(faceDescriptors) || faceDescriptors.length === 0) return null;
  let best = null;
  for (const stored of faceDescriptors) {
    if (!Array.isArray(stored) || stored.length !== 128) continue;
    const distance = euclideanDistance(descriptor, stored);
    const similarity = cosineSimilarity(descriptor, stored);
    const score = scoreFromSimilarity(similarity);
    if (!best || similarity > best.similarity) {
      best = { distance, similarity, score };
    }
  }
  return best;
}

export function identifyBestMatch(descriptor, users) {
  let top = null;
  for (const candidate of users || []) {
    const match = bestMatchForUser(descriptor, candidate.faceDescriptors || []);
    if (match && (!top || match.similarity > top.similarity)) {
      top = {
        ...match,
        username: candidate.username,
        employeeId: candidate.employeeId || candidate.employee_id || candidate.nip || '',
        name: candidate.name,
        nip: candidate.nip || '',
        department: candidate.department || '',
        kemandoran: candidate.kemandoran || '',
        position: candidate.position || '',
      };
    }
  }
  return top;
}

// Validasi kualitas bingkai wajah agar sampel kosong/blur tidak masuk dataset.
// Menghitung kecerahan rata-rata dan varians Laplacian pada crop wajah kecil.
let qualityCanvas = null;
export function checkFrameQuality(videoEl, box) {
  if (!videoEl || !videoEl.videoWidth || !box) return { ok: false, reason: 'Wajah belum terdeteksi' };
  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  const size = 64;
  if (!qualityCanvas) qualityCanvas = document.createElement('canvas');
  qualityCanvas.width = size;
  qualityCanvas.height = size;
  const ctx = qualityCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { ok: true };
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const side = Math.min(vw, vh, Math.max(box.width, box.height) * 1.15);
  const sx = Math.max(0, Math.min(vw - side, cx - side / 2));
  const sy = Math.max(0, Math.min(vh - side, cy - side / 2));
  ctx.drawImage(videoEl, sx, sy, side, side, 0, 0, size, size);
  const data = ctx.getImageData(0, 0, size, size).data;
  const gray = new Float32Array(size * size);
  let sum = 0;
  for (let i = 0; i < gray.length; i += 1) {
    const p = i * 4;
    const v = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    gray[i] = v;
    sum += v;
  }
  const mean = sum / gray.length;
  let lapSum = 0;
  let lapSqSum = 0;
  let lapCount = 0;
  for (let y = 1; y < size - 1; y += 1) {
    for (let x = 1; x < size - 1; x += 1) {
      const i = y * size + x;
      const lap = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - size] - gray[i + size];
      lapSum += lap;
      lapSqSum += lap * lap;
      lapCount += 1;
    }
  }
  const lapMean = lapSum / lapCount;
  const sharpness = lapSqSum / lapCount - lapMean * lapMean;
  if (mean < BRIGHTNESS_MIN) return { ok: false, mean, sharpness, reason: 'Pencahayaan terlalu gelap' };
  if (mean > BRIGHTNESS_MAX) return { ok: false, mean, sharpness, reason: 'Pencahayaan terlalu terang' };
  if (sharpness < SHARPNESS_MIN) return { ok: false, mean, sharpness, reason: 'Gambar kurang tajam — tahan posisi' };
  return { ok: true, mean, sharpness };
}

// Crop persegi wajah (dengan margin) dari frame video, dicerminkan seperti selfie.
export function captureFaceThumb(videoEl, box, width = 96) {
  if (!videoEl || !videoEl.videoWidth || !box) return '';
  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const side = Math.min(vw, vh, Math.max(box.width, box.height) * 1.3);
  const sx = Math.max(0, Math.min(vw - side, cx - side / 2));
  const sy = Math.max(0, Math.min(vh - side, cy - side / 2));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = width;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.translate(width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(videoEl, sx, sy, side, side, 0, 0, width, width);
  return canvas.toDataURL('image/jpeg', 0.6);
}

export function averageDescriptors(list) {
  const valid = (list || []).filter((d) => Array.isArray(d) && d.length === 128);
  if (valid.length === 0) return null;
  const out = new Array(128).fill(0);
  for (const d of valid) {
    for (let i = 0; i < 128; i++) out[i] += d[i];
  }
  for (let i = 0; i < 128; i++) out[i] /= valid.length;
  return out;
}

// Latih embedding dari minimal 100 sampel: buang 10% outlier terjauh dari rata-rata,
// lalu kelompokkan menjadi beberapa centroid (k-means deterministik) agar deskriptor
// tersimpan ringkas namun tetap mewakili variasi pose/pencahayaan.
export function trainFaceDescriptors(samples, k = ENROLL_CLUSTER_COUNT) {
  const valid = (samples || []).filter((d) => Array.isArray(d) && d.length === 128);
  if (valid.length === 0) return [];
  const mean = averageDescriptors(valid);
  const ranked = valid
    .map((d) => ({ d, sim: cosineSimilarity(d, mean) }))
    .sort((a, b) => b.sim - a.sim);
  const keepCount = Math.max(Math.min(k, valid.length), Math.ceil(ranked.length * 0.9));
  const kept = ranked.slice(0, keepCount).map((item) => item.d);
  const clusterCount = Math.min(k, kept.length);
  if (clusterCount <= 1) return [mean];

  // Inisialisasi centroid: pilih titik yang paling jauh dari centroid terpilih.
  const centroids = [kept[0].slice()];
  while (centroids.length < clusterCount) {
    let bestIdx = 0;
    let bestDist = -1;
    for (let i = 0; i < kept.length; i += 1) {
      let minDist = Infinity;
      for (const c of centroids) {
        const dist = euclideanDistance(kept[i], c);
        if (dist < minDist) minDist = dist;
      }
      if (minDist > bestDist) {
        bestDist = minDist;
        bestIdx = i;
      }
    }
    centroids.push(kept[bestIdx].slice());
  }

  const assignments = new Array(kept.length).fill(0);
  for (let iter = 0; iter < 8; iter += 1) {
    let moved = false;
    for (let i = 0; i < kept.length; i += 1) {
      let best = 0;
      let bestDist = Infinity;
      for (let c = 0; c < centroids.length; c += 1) {
        const dist = euclideanDistance(kept[i], centroids[c]);
        if (dist < bestDist) {
          bestDist = dist;
          best = c;
        }
      }
      if (assignments[i] !== best) {
        assignments[i] = best;
        moved = true;
      }
    }
    const sums = centroids.map(() => new Array(128).fill(0));
    const counts = centroids.map(() => 0);
    for (let i = 0; i < kept.length; i += 1) {
      const c = assignments[i];
      counts[c] += 1;
      for (let j = 0; j < 128; j += 1) sums[c][j] += kept[i][j];
    }
    for (let c = 0; c < centroids.length; c += 1) {
      if (counts[c] > 0) {
        for (let j = 0; j < 128; j += 1) centroids[c][j] = sums[c][j] / counts[c];
      }
    }
    if (!moved && iter > 0) break;
  }
  return centroids;
}

export async function openCamera(videoEl, facingMode = 'user') {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error(
      'Kamera dalam aplikasi tidak tersedia di konteks ini. Buka lewat HTTPS atau localhost (bukan HTTP biasa).'
    );
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: { ideal: facingMode },
      width: { ideal: 640 },
      height: { ideal: 480 },
    },
  });
  videoEl.srcObject = stream;
  await videoEl.play();
  return stream;
}

export function stopStream(stream) {
  if (!stream) return;
  stream.getTracks().forEach((track) => {
    try {
      track.stop();
    } catch {
      // ignore
    }
  });
}

// Ambil bukti frame (foto + kotak wajah relatif terhadap foto) untuk validasi server.
export function captureEvidenceFrame(videoEl, box, width = 640) {
  if (!videoEl || !videoEl.videoWidth || !box) return null;
  const ratio = videoEl.videoHeight / videoEl.videoWidth;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = Math.max(1, Math.round(width * ratio));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
  const scaleX = canvas.width / videoEl.videoWidth;
  const scaleY = canvas.height / videoEl.videoHeight;
  const photo = canvas.toDataURL('image/jpeg', 0.8);
  return {
    photo,
    box: {
      x: box.x * scaleX,
      y: box.y * scaleY,
      width: box.width * scaleX,
      height: box.height * scaleY,
    },
  };
}

export function captureSnapshot(videoEl, width = 240, stamp = null) {
  if (!videoEl || !videoEl.videoWidth) return '';
  const ratio = videoEl.videoHeight / videoEl.videoWidth;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = Math.round(width * ratio);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
  if (stamp) drawAttendanceStamp(ctx, canvas.width, canvas.height, stamp);
  return canvas.toDataURL('image/jpeg', 0.7);
}

export function cameraErrorMessage(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Izin kamera ditolak. Aktifkan izin kamera untuk aplikasi ini di pengaturan perangkat/browser.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'Kamera depan tidak ditemukan di perangkat ini.';
  }
  if (name === 'NotReadableError') {
    return 'Kamera sedang dipakai aplikasi lain. Tutup aplikasi tersebut lalu coba lagi.';
  }
  return err?.message || 'Gagal membuka kamera.';
}

// Perkiraan arah hadap dari landmark 68 titik: posisi ujung hidung
// relatif terhadap titik tengah kedua mata, dinormalisasi jarak mata.
export function estimateHeadPose(detection) {
  try {
    const landmarks = detection?.landmarks;
    if (!landmarks) return null;
    const avg = (points) => {
      let x = 0;
      let y = 0;
      for (const p of points) {
        x += p.x;
        y += p.y;
      }
      return { x: x / points.length, y: y / points.length };
    };
    const eyeLeft = avg(landmarks.getLeftEye());
    const eyeRight = avg(landmarks.getRightEye());
    const nose = landmarks.getNose();
    const tip = nose[3] || nose[Math.floor(nose.length / 2)];
    const eyeDist = Math.hypot(eyeRight.x - eyeLeft.x, eyeRight.y - eyeLeft.y);
    if (!eyeDist || eyeDist < 20) return null;
    const midX = (eyeLeft.x + eyeRight.x) / 2;
    return { yaw: (tip.x - midX) / eyeDist, eyeDist };
  } catch {
    return null;
  }
}

const FRONT_YAW_MAX = 0.1;
const SIDE_YAW_MIN = 0.12;

export function checkHeadPose(detection, direction = 'front') {
  const pose = estimateHeadPose(detection);
  if (!pose) return { ok: false, yaw: 0, guide: 'Posisikan wajah di dalam bingkai' };
  const { yaw } = pose;
  if (direction === 'left') {
    return yaw >= SIDE_YAW_MIN
      ? { ok: true, yaw, guide: '' }
      : { ok: false, yaw, guide: 'Tolehkan wajah sedikit ke kiri' };
  }
  if (direction === 'right') {
    return yaw <= -SIDE_YAW_MIN
      ? { ok: true, yaw, guide: '' }
      : { ok: false, yaw, guide: 'Tolehkan wajah sedikit ke kanan' };
  }
  return Math.abs(yaw) <= FRONT_YAW_MAX
    ? { ok: true, yaw, guide: '' }
    : { ok: false, yaw, guide: 'Luruskan wajah menghadap kamera' };
}

// Rasio buka mulut untuk verifikasi gerakan saat pendaftaran wajah.
export function mouthAspectRatio(points) {
  if (!points || points.length < 20) return null;
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const horizontal = dist(points[12], points[16]);
  if (!horizontal) return null;
  const vertical = dist(points[13], points[19]) + dist(points[14], points[18]) + dist(points[15], points[17]);
  return vertical / (3 * horizontal);
}

export function faceMar(detection) {
  return mouthAspectRatio(detection?.landmarks?.getMouth?.());
}

// Deteksi buka mulut relatif terhadap kondisi mulut tertutup pengguna.
export function createMouthTracker() {
  return {
    baseline: 0,
    open: false,
    opened: false,
    update(mar) {
      this.opened = false;
      if (mar == null || !Number.isFinite(mar)) return this;
      if (this.baseline === 0 || mar < this.baseline) this.baseline = mar;
      else this.baseline = this.baseline * 0.995 + mar * 0.005;
      const threshold = this.baseline + Math.max(0.12, this.baseline * 0.8);
      if (mar > threshold && !this.open) {
        this.open = true;
        this.opened = true;
      } else if (mar < this.baseline * 1.3) {
        this.open = false;
      }
      return this;
    },
    reset() {
      this.open = false;
      this.opened = false;
    },
  };
}

// Posisi hadap untuk pemindaian absen: lebih longgar dari pendaftaran,
// tetapi cukup frontal agar foto miring/profil tidak lolos.
export function checkScanPose(detection) {
  const pose = estimateHeadPose(detection);
  if (!pose) return { ok: false, yaw: 0, guide: 'Posisikan wajah menghadap kamera' };
  return Math.abs(pose.yaw) <= 0.22
    ? { ok: true, yaw: pose.yaw, guide: '' }
    : { ok: false, yaw: pose.yaw, guide: 'Luruskan wajah menghadap kamera' };
}
