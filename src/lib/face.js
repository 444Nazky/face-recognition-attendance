import * as faceapi from '@vladmandic/face-api';

export const MATCH_THRESHOLD = 0.55;
export const ENROLL_ANGLES = [
  { key: 'front', label: 'Hadap depan', hint: 'Lihat lurus ke kamera' },
  { key: 'left', label: 'Hadap kiri', hint: 'Tolehkan wajah sedikit ke kiri' },
  { key: 'right', label: 'Hadap kanan', hint: 'Tolehkan wajah sedikit ke kanan' },
];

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
  return new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.45 });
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

export function scoreFromDistance(distance) {
  return Math.max(0, Math.min(100, Math.round((1 - distance) * 100)));
}

export function bestMatchForUser(descriptor, faceDescriptors) {
  if (!Array.isArray(faceDescriptors) || faceDescriptors.length === 0) return null;
  let best = Infinity;
  for (const stored of faceDescriptors) {
    if (!Array.isArray(stored) || stored.length !== 128) continue;
    const d = euclideanDistance(descriptor, stored);
    if (d < best) best = d;
  }
  if (!Number.isFinite(best)) return null;
  return { distance: best, score: scoreFromDistance(best) };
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
