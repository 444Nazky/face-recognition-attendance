import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  ANTISPOOF_CROP_SCALES,
  ANTISPOOF_INPUT_SIZE,
  ANTISPOOF_LICENSE_STATUS,
  ANTISPOOF_MODEL_PATH,
  chwFromRgba,
  createAntiSpoofPad,
  createPadTensors,
  cropDrawOps,
  faceCropRect,
  geometricMeanProbability,
  softmaxRealProbability,
} from '../../src/lib/antiSpoof.js';

function sha256(path: string) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

describe('custom FaceAPI PAD preprocessing and output interpretation', () => {
  it('uses class index 0 = REAL per verified upstream video_predict.py ordering', () => {
    const p = softmaxRealProbability([2, 0]);
    expect(p).toBeCloseTo(0.880797, 5);
    expect(softmaxRealProbability([0, 2])).toBeCloseTo(0.119203, 5);
    expect(softmaxRealProbability([10, -10])).toBeGreaterThan(0.9999);
    expect(softmaxRealProbability([-10, 10])).toBeLessThan(0.0001);
  });

  it('rejects malformed or non-finite logits without inventing a verdict', () => {
    expect(softmaxRealProbability(null)).toBeNull();
    expect(softmaxRealProbability([1])).toBeNull();
    expect(softmaxRealProbability([1, 2, 3])).toBeNull();
    expect(softmaxRealProbability([NaN, 0])).toBeNull();
    expect(softmaxRealProbability([Infinity, 0])).toBeNull();
  });

  it('combines crop scales with geometric mean so one fake scale wins', () => {
    expect(ANTISPOOF_CROP_SCALES).toEqual([1.3, 1.7, 1.9]);
    // Mirip replay layar dari data uji: skala rapat 0.95, skala lebar 0.20.
    const replay = geometricMeanProbability([0.95, 0.95, 0.2]);
    expect(replay).toBeLessThan(0.6);
    const live = geometricMeanProbability([0.95, 0.92, 0.9]);
    expect(live).toBeGreaterThan(0.9);
    expect(geometricMeanProbability([0.99, 0, 0.99])).toBe(0);
    expect(geometricMeanProbability([])).toBeNull();
    expect(geometricMeanProbability([NaN, 2, 0.5])).toBeCloseTo(0.5, 6);
  });
  it('builds the square crop geometry from upstream increased_crop()', () => {
    expect(faceCropRect({ x: 50, y: 40, width: 100, height: 80 }, 1.5)).toEqual({ x: 25, y: 5, size: 150 });
    expect(faceCropRect({ x: 100, y: 50, width: 40, height: 60 }, 1.3)).toEqual({
      x: 81,
      y: 41,
      size: 78,
    });
    expect(() => faceCropRect({ x: 0, y: 0, width: 0, height: 10 }, 1.3)).toThrow('invalid_face_box');
  });

  it('converts RGBA to RGB CHW scaled 0..1', () => {
    const rgba = new Uint8ClampedArray([
      255, 0, 0, 255,
      0, 128, 255, 255,
    ]);
    const chw = chwFromRgba(rgba, 2, 1);
    expect(chw.length).toBe(3 * 2);
    const expected = [1, 0, 0, 128 / 255, 0, 1];
    expected.forEach((value, index) => expect(chw[index]).toBeCloseTo(value, 6));
  });

  it('replicates edge pixels instead of black padding for close-up crops', () => {
    const inside = cropDrawOps({ x: 10, y: 20, size: 100 }, 640, 480);
    expect(inside).toHaveLength(1);
    expect(inside[0]).toMatchObject({ sx: 10, sy: 20, sw: 100, sh: 100, dx: 0, dy: 0, dw: 100, dh: 100 });
    // Wajah dekat tepi/luar bingkai: semua area crop tertutup, sumber tetap di dalam video.
    const edge = cropDrawOps({ x: -30, y: -20, size: 200 }, 640, 480);
    let area = 0;
    for (const op of edge) {
      expect(op.sx).toBeGreaterThanOrEqual(0);
      expect(op.sy).toBeGreaterThanOrEqual(0);
      expect(op.sx + op.sw).toBeLessThanOrEqual(640);
      expect(op.sy + op.sh).toBeLessThanOrEqual(480);
      expect(op.dx).toBeGreaterThanOrEqual(0);
      expect(op.dy).toBeGreaterThanOrEqual(0);
      expect(op.dx + op.dw).toBeLessThanOrEqual(200);
      expect(op.dy + op.dh).toBeLessThanOrEqual(200);
      area += op.dw * op.dh;
    }
    expect(area).toBe(200 * 200);
    expect(() => cropDrawOps({ x: 700, y: 0, size: 100 }, 640, 480)).toThrow('crop_outside_video');
  });
  it('rejects faces too small for PAD before touching canvas/model', () => {
    expect(() => createPadTensors({}, { x: 0, y: 0, width: 20, height: 20 })).toThrow('pad_face_too_small');
    expect(() => createPadTensors({}, { x: 0, y: 0, width: 60, height: 60 })).toThrow('canvas_unavailable');
  });

  it('returns PAD_WORKER_UNAVAILABLE instead of faking a result when Worker is absent', async () => {
    const pad = createAntiSpoofPad();
    // Provider harus callable karena FaceScanOverlay memanggilnya sebagai fungsi.
    expect(typeof pad).toBe('function');
    expect(pad.pad).toBe(pad);
    expect(pad.modelId).toBe('antispoofing-bin-1.5-128');
    expect(pad.licenseStatus).toBe(ANTISPOOF_LICENSE_STATUS);
    await expect(pad.load()).rejects.toMatchObject({ code: 'PAD_WORKER_UNAVAILABLE' });
    pad.reset();
  });

  it('retries worker load after an init failure instead of caching the error', async () => {
    let created = 0;
    class FakeWorker {
      constructor() {
        created += 1;
        this.num = created;
        this.onmessage = null;
        this.onerror = null;
      }
      postMessage(msg) {
        if (msg.type !== 'init') return;
        setTimeout(() => {
          if (this.num === 1) {
            this.onmessage?.({ data: { type: 'error', id: msg.id, code: 'PAD_INIT_ERROR', message: 'init_gagal' } });
          } else {
            this.onmessage?.({ data: { type: 'ready', id: msg.id } });
          }
        }, 0);
      }
      terminate() {}
    }
    vi.stubGlobal('Worker', FakeWorker);
    try {
      const pad = createAntiSpoofPad();
      await expect(pad.load()).rejects.toMatchObject({ message: 'init_gagal' });
      await expect(pad.load()).resolves.toMatchObject({ type: 'ready' });
      expect(created).toBe(2);
      pad.reset();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('ships the exact custom ONNX model and manifest metadata', () => {
    const manifestPath = new URL('../../public/models/antispoof/manifest.json', import.meta.url);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    expect(ANTISPOOF_MODEL_PATH).toBe('/models/antispoof/AntiSpoofing_bin_1.5_128.onnx');
    expect(ANTISPOOF_INPUT_SIZE).toBe(128);
    expect(manifest.input.shape).toEqual([1, 3, 128, 128]);
    expect(manifest.output.classes).toEqual(['real', 'fake']);
    expect(manifest.license.commercialUseAllowed).toBe(false);
    const modelPath = new URL('../../public/models/antispoof/AntiSpoofing_bin_1.5_128.onnx', import.meta.url);
    expect(sha256(modelPath)).toBe(manifest.sha256);
    expect(readFileSync(modelPath).length).toBe(manifest.sizeBytes);
  });

  it('keeps bundled TF.js detector/landmark/recognition weights identical to the custom FaceAPI repo', () => {
    const expected = {
      'tiny_face_detector_model.bin': 'b7503ce7df31039b1c43316a9b865cab6a70dd748cc602d3fa28b551503c3871',
      'face_landmark_68_model.bin': '4611ef65c87d836d03d684b30eec4d195d8b219fa1dd58fc58945831c6b9299b',
      'face_recognition_model.bin': 'b413e420d6840b2775fba32008db6f3cddb07d485967fb42cfcf379c16a8c589',
    };
    for (const [name, digest] of Object.entries(expected)) {
      const path = new URL(`../../public/models/${name}`, import.meta.url);
      expect(sha256(path)).toBe(digest);
    }
  });
});
