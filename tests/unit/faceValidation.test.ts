import { describe, expect, it } from 'vitest';
import {
  isFaceFullyInsideScanFrame,
  validateFaceCount,
  validateFacePosition,
  validateImageQualityResult,
} from '../../src/lib/faceValidation.js';

describe('validasi wajah mobile', () => {
  it('memastikan tepat satu wajah terdeteksi', () => {
    expect(validateFaceCount([])).toMatchObject({ ok: false, stage: 'face_detection' });
    expect(validateFaceCount([{ id: 1 }, { id: 2 }])).toMatchObject({
      ok: false,
      stage: 'single_face',
      count: 2,
    });
    expect(validateFaceCount([{ id: 1 }])).toMatchObject({ ok: true, count: 1 });
  });

  it('memastikan wajah sepenuhnya berada di dalam bingkai lingkaran', () => {
    expect(isFaceFullyInsideScanFrame({ x: 170, y: 220, width: 140, height: 200 }, 480, 640)).toBe(true);
    // Wajah dekat kamera (besar, memenuhi bingkai) tetap bisa scan selama di tengah.
    expect(isFaceFullyInsideScanFrame({ x: 40, y: 120, width: 400, height: 400 }, 480, 640)).toBe(true);
    expect(isFaceFullyInsideScanFrame({ x: 0, y: 220, width: 140, height: 200 }, 480, 640)).toBe(false);
    expect(isFaceFullyInsideScanFrame(null, 480, 640)).toBe(false);
  });

  it('menolak posisi wajah di luar bingkai atau pose tidak menghadap kamera', () => {
    const inside = { x: 170, y: 220, width: 140, height: 200 };
    expect(validateFacePosition(inside, 480, 640, { ok: true })).toMatchObject({ ok: true });
    expect(validateFacePosition(inside, 480, 640, { ok: false, guide: 'Luruskan wajah' })).toMatchObject({
      ok: false,
      stage: 'face_position',
      reason: 'Luruskan wajah',
    });
    expect(validateFacePosition({ x: 0, y: 0, width: 20, height: 20 }, 480, 640, { ok: true })).toMatchObject({
      ok: false,
      stage: 'face_position',
    });
  });

  it('meneruskan kegagalan kualitas gambar', () => {
    expect(validateImageQualityResult({ ok: false, reason: 'Gambar kurang tajam' })).toMatchObject({
      ok: false,
      stage: 'image_quality',
      reason: 'Gambar kurang tajam',
    });
    expect(validateImageQualityResult({ ok: true })).toMatchObject({ ok: true });
  });
});
