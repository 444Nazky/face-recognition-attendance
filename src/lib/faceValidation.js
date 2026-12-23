// Validasi wajah sisi mobile — fungsi murni agar mudah diuji.
export const FACE_SCAN_FRAME_RADIUS_RATIO = 0.46;

export function validateFaceCount(detections) {
  const count = Array.isArray(detections) ? detections.length : 0;
  if (count === 0) {
    return { ok: false, stage: 'face_detection', count, reason: 'Wajah belum terdeteksi' };
  }
  if (count > 1) {
    return {
      ok: false,
      stage: 'single_face',
      count,
      reason: 'Terdeteksi lebih dari satu wajah. Pastikan hanya Anda di dalam bingkai.',
    };
  }
  return { ok: true, stage: 'single_face', count, reason: '' };
}

export function isFaceFullyInsideScanFrame(box, frameWidth, frameHeight, ratio = FACE_SCAN_FRAME_RADIUS_RATIO) {
  if (!box) return false;
  const width = Number(frameWidth);
  const height = Number(frameHeight);
  const x = Number(box.x);
  const y = Number(box.y);
  const w = Number(box.width);
  const h = Number(box.height);
  if (![width, height, x, y, w, h, ratio].every((value) => Number.isFinite(value))) return false;
  if (width <= 0 || height <= 0 || w <= 0 || h <= 0 || ratio <= 0) return false;
  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.min(width, height) * ratio;
  return [
    [x, y],
    [x + w, y],
    [x, y + h],
    [x + w, y + h],
  ].every(([px, py]) => Math.hypot(px - cx, py - cy) <= radius);
}

export function validateFacePosition(box, frameWidth, frameHeight, pose) {
  if (!isFaceFullyInsideScanFrame(box, frameWidth, frameHeight)) {
    return { ok: false, stage: 'face_position', reason: 'Posisikan wajah penuh di dalam bingkai' };
  }
  if (pose && pose.ok === false) {
    return { ok: false, stage: 'face_position', reason: pose.guide || 'Posisikan wajah menghadap kamera' };
  }
  return { ok: true, stage: 'face_position', reason: '' };
}

export function validateImageQualityResult(quality) {
  if (!quality || quality.ok === false) {
    return { ok: false, stage: 'image_quality', reason: quality?.reason || 'Gambar kurang jelas' };
  }
  return { ok: true, stage: 'image_quality', reason: '' };
}
