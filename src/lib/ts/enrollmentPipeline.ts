import { loadFaceModels, detectFace, checkFrameQuality, checkHeadPose } from '../face.js';
import { clampQualityScore, type EnrollmentPose, validateDescriptor } from './enrollmentState';
import { EMBEDDING_CONTRACT } from '../embeddingContract.js';

export type DetectionBox = { x: number; y: number; width: number; height: number };

export type EnrollmentFrameAnalysis = {
  descriptor: number[];
  box: DetectionBox;
  points: { x: number; y: number }[];
  yaw: number;
  poseOk: boolean;
  poseGuide: string;
  qualityOk: boolean;
  qualityReason: string;
  qualityScore: number;
};

export interface EnrollmentPipelineAdapter {
  modelId: string;
  dimension: number;
  experimental: boolean;
  ensureReady(): Promise<void>;
  analyze(video: HTMLVideoElement, pose: EnrollmentPose): Promise<EnrollmentFrameAnalysis | null>;
}

export interface EnrollmentPipelineFactoryOptions {
  modelId?: string;
  dimension?: number;
}

/**
 * Modular enrollment pipeline adapter.
 * The dashboard talks only to EnrollmentPipelineAdapter so the embedding model
 * can be replaced without rewriting enrollment UI/workflow.
 */
export function createBrowserFaceApiPipeline(options: EnrollmentPipelineFactoryOptions = {}): EnrollmentPipelineAdapter {
  const modelId = options.modelId || EMBEDDING_CONTRACT.modelId;
  const dimension = options.dimension || EMBEDDING_CONTRACT.dimension;
  return {
    modelId,
    dimension,
    experimental: true,
    async ensureReady() {
      await loadFaceModels();
    },
    async analyze(video: HTMLVideoElement, pose: EnrollmentPose): Promise<EnrollmentFrameAnalysis | null> {
      const det = await detectFace(video);
      if (!det || !det.descriptor || !det.detection?.box) return null;
      const rawBox = det.detection.box;
      const box: DetectionBox = { x: rawBox.x, y: rawBox.y, width: rawBox.width, height: rawBox.height };
      const points = (det.landmarks?.positions || []).map((p: { x: number; y: number }) => ({ x: p.x, y: p.y }));
      const descriptor = Array.from(det.descriptor as ArrayLike<number>, (n) => Number(n));
      const descriptorError = validateDescriptor(descriptor, dimension);
      if (descriptorError) return null;
      const quality = checkFrameQuality(video, box);
      const poseCheck = checkHeadPose(det, pose);
      return {
        descriptor,
        box,
        points,
        yaw: poseCheck.yaw,
        poseOk: poseCheck.ok,
        poseGuide: poseCheck.guide || '',
        qualityOk: Boolean(quality.ok),
        qualityReason: quality.reason || '',
        qualityScore: clampQualityScore(quality.sharpness ?? 0, Boolean(quality.ok)),
      };
    },
  };
}
