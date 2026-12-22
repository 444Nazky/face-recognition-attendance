export function loadFaceModels(): Promise<void>;
export function detectFace(video: HTMLVideoElement, opts?: { inputSize?: number; scoreThreshold?: number; withDescriptor?: boolean; withLandmarks?: boolean }): Promise<any | null>;
export function checkFrameQuality(video: HTMLVideoElement, box: { x: number; y: number; width: number; height: number }): { ok: boolean; mean?: number; sharpness?: number; reason?: string };
export function checkHeadPose(detection: any, direction?: string): { ok: boolean; yaw: number; guide: string };
export function openCamera(video: HTMLVideoElement, facingMode?: string): Promise<MediaStream>;
export function stopStream(stream: MediaStream | null): void;
export function cameraErrorMessage(err: unknown): string;
export function captureSnapshot(video: HTMLVideoElement, width?: number): string;
