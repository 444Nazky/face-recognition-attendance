import * as faceapi from '@vladmandic/face-api';

export const MATCH_SCORE_THRESHOLD = 90;
export const GOOD_FRAMES_REQUIRED = 3;
export const ENROLL_ANGLES = [
  { key: 'front', label: 'Hadap depan', hint: 'Lihat lurus ke kamera' },
  { key: 'left', label: 'Hadap kiri', hint: 'Tolehkan wajah sedikit ke kiri' },
  { key: 'right', label: 'Hadap kanan', hint: 'Tolehkan wajah sedikit ke kanan' },
];

// Tiap sudut dikumpulkan dari beberapa bingkai berurutan lalu dirata-rata,
// supaya descriptor pendaftaran lebih detail dan stabil.
export const ENROLL_SAMPLES_PER_ANGLE = 8;
// Batas yaw ternormalisasi (offset hidung terhadap jarak antar mata).
// yaw > 0 berarti hidung bergeser ke kanan citra, yaitu wajah menoleh
// ke kiri pengguna (kamera depan tidak di-mirror pada frame mentah).
export const ENROLL_FRONT_YAW_MAX = 0.1;
export const ENROLL_SIDE_YAW_MIN = 0.12;

let modelsPromise = null;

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

function detectorOptions() {
  return new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 });
}

export async function detectFace(videoOrCanvas) {
  return faceapi
    .detectSingleFace(videoOrCanvas, detectorOptions())
    .withFaceLandmarks()
    .withFaceDescriptor();
}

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
      top = { ...match, username: candidate.username, name: candidate.name };
    }
  }
  return top;
}

function avgPoints(points) {
  let x = 0;
  let y = 0;
  for (const p of points) {
    x += p.x;
    y += p.y;
  }
  return { x: x / points.length, y: y / points.length };
}

// Perkiraan arah hadap dari landmark 68 titik: posisi ujung hidung
// relatif terhadap titik tengah kedua mata, dinormalisasi jarak mata.
export function estimateHeadPose(detection) {
  try {
    const landmarks = detection?.landmarks;
    if (!landmarks) return null;
    const eyeLeft = avgPoints(landmarks.getLeftEye());
    const eyeRight = avgPoints(landmarks.getRightEye());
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

// Pastikan arah wajah sesuai instruksi sudut pendaftaran.
// Wajah depan tidak lolos untuk instruksi kiri/kanan, dan sebaliknya.
export function checkEnrollPose(detection, angleKey) {
  const pose = estimateHeadPose(detection);
  if (!pose) return { ok: false, yaw: 0, guide: 'Posisikan wajah di dalam bingkai' };
  const { yaw } = pose;
  if (angleKey === 'left') {
    if (yaw >= ENROLL_SIDE_YAW_MIN) return { ok: true, yaw, guide: '' };
    return { ok: false, yaw, guide: 'Tolehkan wajah sedikit ke kiri' };
  }
  if (angleKey === 'right') {
    if (yaw <= -ENROLL_SIDE_YAW_MIN) return { ok: true, yaw, guide: '' };
    return { ok: false, yaw, guide: 'Tolehkan wajah sedikit ke kanan' };
  }
  if (Math.abs(yaw) <= ENROLL_FRONT_YAW_MAX) return { ok: true, yaw, guide: '' };
  return { ok: false, yaw, guide: 'Luruskan wajah menghadap kamera' };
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
      width: { ideal: 1280 },
      height: { ideal: 720 },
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

export function captureSnapshot(videoEl, width = 240) {
  if (!videoEl || !videoEl.videoWidth) return '';
  const ratio = videoEl.videoHeight / videoEl.videoWidth;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = Math.round(width * ratio);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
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
