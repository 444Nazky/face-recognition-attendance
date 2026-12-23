import * as faceapi from '@vladmandic/face-api';
import { loadFaceModels } from './face.js';

// Ekstraksi bukti wajah dari foto absensi di browser admin memakai model
// face-api yang sama dengan aplikasi mobile (TinyFaceDetector + Landmark68 +
// FaceRecognitionNet). Hasilnya (kotak wajah + descriptor) dikirim ke server
// untuk pencocokan identitas dan skor anti-spoof PAD.

function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Gagal memuat foto bukti'));
    img.src = dataUrl;
  });
}

export async function extractFaceEvidence(photo) {
  if (!photo) throw new Error('Foto bukti tidak tersedia');
  await loadFaceModels();
  const img = await loadImage(photo);
  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (!width || !height) throw new Error('Ukuran foto bukti tidak valid');

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas tidak tersedia untuk analisis foto');
  ctx.drawImage(img, 0, 0, width, height);

  const options = new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.35 });
  let detections = [];
  try {
    detections = await faceapi.detectAllFaces(canvas, options).withFaceLandmarks().withFaceDescriptors();
  } catch {
    try {
      detections = await faceapi.detectAllFaces(canvas, options);
    } catch {
      detections = [];
    }
  }

  const list = Array.isArray(detections) ? detections : [];
  const sorted = [...list].sort((a, b) => {
    const ba = a?.detection?.box;
    const bb = b?.detection?.box;
    const areaA = ba ? ba.width * ba.height : 0;
    const areaB = bb ? bb.width * bb.height : 0;
    return areaB - areaA;
  });
  const top = sorted[0];
  const box = top?.detection?.box;
  const descriptor = top?.descriptor ? Array.from(top.descriptor) : null;
  return {
    faceCount: sorted.length,
    box: box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null,
    descriptor,
  };
}
