import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@vladmandic/face-api', () => {
  const options: Array<Record<string, unknown>> = [];
  const detectSingleFace = vi.fn();
  const withFaceLandmarks = vi.fn();
  const withFaceDescriptor = vi.fn();
  const loadFromUri = vi.fn(() => Promise.resolve());
  const detection = { box: { x: 10, y: 12, width: 80, height: 90 }, score: 0.91 };
  const landmarks = { positions: [] };
  const descriptorResult = { detection, landmarks, descriptor: new Array(128).fill(0.25) };
  const landmarksResult = { detection, landmarks };
  withFaceDescriptor.mockImplementation(() => Promise.resolve(descriptorResult));
  withFaceLandmarks.mockImplementation(() => ({
    withFaceDescriptor,
    then: (resolve: any, reject: any) => Promise.resolve(landmarksResult).then(resolve, reject),
  }));
  detectSingleFace.mockImplementation(() => ({
    withFaceLandmarks,
    then: (resolve: any, reject: any) => Promise.resolve({ detection, score: 0.91 }).then(resolve, reject),
  }));
  class TinyFaceDetectorOptions {
    constructor(opts: Record<string, unknown>) {
      options.push(opts);
    }
  }
  return {
    TinyFaceDetectorOptions,
    detectSingleFace,
    nets: {
      tinyFaceDetector: { loadFromUri },
      faceLandmark68Net: { loadFromUri },
      faceRecognitionNet: { loadFromUri },
    },
    __test: { options, detectSingleFace, withFaceLandmarks, withFaceDescriptor, loadFromUri },
  };
});

import * as faceapi from '@vladmandic/face-api';
import { detectFace, loadFaceModels } from '../../src/lib/face.js';

const mock = (faceapi as any).__test;

describe('custom FaceAPI detector wrapper integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads the custom FaceAPI tiny detector, landmark and recognition model weights', async () => {
    await loadFaceModels();
    expect(mock.loadFromUri).toHaveBeenCalledTimes(3);
    const uris = mock.loadFromUri.mock.calls.map((call: any[]) => call[0]);
    expect(uris).toEqual(['/models', '/models', '/models']);
  });

  it('runs tiny detector + landmarks + descriptor with requested options', async () => {
    const video = {} as HTMLVideoElement;
    const result = await detectFace(video, { inputSize: 256, scoreThreshold: 0.7 });
    expect(mock.detectSingleFace).toHaveBeenCalledWith(video, expect.any(faceapi.TinyFaceDetectorOptions));
    expect(mock.options.at(-1)).toEqual({ inputSize: 256, scoreThreshold: 0.7 });
    expect(mock.withFaceLandmarks).toHaveBeenCalledTimes(1);
    expect(mock.withFaceDescriptor).toHaveBeenCalledTimes(1);
    expect(result.descriptor).toHaveLength(128);
  });

  it('can skip the recognition network during PAD observation', async () => {
    const video = {} as HTMLVideoElement;
    const result = await detectFace(video, { inputSize: 256, withDescriptor: false });
    expect(mock.withFaceLandmarks).toHaveBeenCalledTimes(1);
    expect(mock.withFaceDescriptor).not.toHaveBeenCalled();
    expect(result.landmarks).toBeDefined();
    expect(result.descriptor).toBeUndefined();
  });

  it('runs detection only (no landmarks/descriptor) during PAD for speed', async () => {
    const video = {} as HTMLVideoElement;
    const result = await detectFace(video, { inputSize: 160, withLandmarks: false, withDescriptor: false });
    expect(mock.options.at(-1)).toEqual({ inputSize: 160, scoreThreshold: 0.5 });
    expect(mock.withFaceLandmarks).not.toHaveBeenCalled();
    expect(mock.withFaceDescriptor).not.toHaveBeenCalled();
    expect(result.detection.box.width).toBe(80);
  });
});
