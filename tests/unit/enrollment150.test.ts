import { describe, expect, it, vi } from 'vitest';

vi.mock('@vladmandic/face-api', () => ({
  TinyFaceDetectorOptions: class {},
  detectSingleFace: vi.fn(),
  nets: {
    tinyFaceDetector: { loadFromUri: vi.fn() },
    faceLandmark68Net: { loadFromUri: vi.fn() },
    faceRecognitionNet: { loadFromUri: vi.fn() },
  },
}));

import { ENROLL_TARGET_SAMPLES, trainFaceDescriptors } from '../../src/lib/face.js';

describe('enrollment 150 sampel', () => {
  it('menargetkan 150 sampel', () => {
    expect(ENROLL_TARGET_SAMPLES).toBe(150);
  });

  it('melatih centroid dari 150 descriptor sintetis secara deterministik', () => {
    const samples = Array.from({ length: 150 }, (_, i) => {
      const d = new Array(128).fill(0);
      d[i % 128] = 1;
      return d;
    });
    const centroids = trainFaceDescriptors(samples, 3);
    expect(centroids.length).toBe(3);
    expect(centroids[0].length).toBe(128);
    expect(centroids).toEqual(trainFaceDescriptors(samples, 3));
  });
});
