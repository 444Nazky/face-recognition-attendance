export const ENROLLMENT_POSES = ['front', 'left', 'right'] as const;
export type EnrollmentPose = (typeof ENROLLMENT_POSES)[number];
export type CaptureLike = { pose: EnrollmentPose | string; passed: boolean; qualityScore?: number };
export type EnrollmentStatus = 'capturing' | 'quality_failed' | 'ready_for_review';

export function nextPose(captures: CaptureLike[]): EnrollmentPose | null {
  const passed = new Set(captures.filter((c) => c.passed).map((c) => c.pose));
  for (const pose of ENROLLMENT_POSES) {
    if (!passed.has(pose)) return pose;
  }
  return null;
}

export function computeSessionStatus(captures: CaptureLike[]): EnrollmentStatus {
  const allPassed = ENROLLMENT_POSES.every((pose) => captures.some((c) => c.pose === pose && c.passed));
  if (allPassed) return 'ready_for_review';
  if (captures.some((c) => !c.passed)) return 'quality_failed';
  return 'capturing';
}

export function canApproveSession(status: string, captures: CaptureLike[]): boolean {
  if (status !== 'ready_for_review') return false;
  return ENROLLMENT_POSES.every((pose) => captures.some((c) => c.pose === pose && c.passed));
}

export function validateDescriptor(input: unknown, dimension: number): string | null {
  if (!Array.isArray(input)) return 'Descriptor harus berupa array angka';
  if (input.length !== dimension) return `Descriptor harus terdiri dari ${dimension} angka`;
  if (input.some((n) => typeof n !== 'number' || !Number.isFinite(n))) return 'Descriptor mengandung nilai tidak valid';
  return null;
}

export function clampQualityScore(sharpness: number, ok: boolean): number {
  if (!ok) return 25;
  const raw = 60 + Math.max(0, sharpness) / 10;
  return Math.round(Math.max(60, Math.min(100, raw)));
}
