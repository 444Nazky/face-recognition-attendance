import { describe, expect, it } from 'vitest';
import {
  ENROLLMENT_POSES, nextPose, computeSessionStatus, canApproveSession, validateDescriptor, clampQualityScore,
} from '../../src/lib/ts/enrollmentState.ts';

describe('enrollment state machine', () => {
  it('orders poses front, left, right', () => {
    expect(ENROLLMENT_POSES).toEqual(['front', 'left', 'right']);
    expect(nextPose([])).toBe('front');
    expect(nextPose([{ pose: 'front', passed: true }])).toBe('left');
    expect(nextPose([{ pose: 'front', passed: true }, { pose: 'left', passed: true }])).toBe('right');
    expect(nextPose([{ pose: 'front', passed: true }, { pose: 'left', passed: true }, { pose: 'right', passed: true }])).toBeNull();
  });

  it('ignores failed captures and reports quality_failed', () => {
    expect(computeSessionStatus([{ pose: 'front', passed: false }])).toBe('quality_failed');
    expect(nextPose([{ pose: 'front', passed: false }])).toBe('front');
    expect(computeSessionStatus([{ pose: 'front', passed: true }])).toBe('capturing');
  });

  it('ready only after all three poses pass and can approve', () => {
    const captures = [
      { pose: 'front', passed: true, qualityScore: 92 },
      { pose: 'left', passed: true, qualityScore: 88 },
      { pose: 'right', passed: true, qualityScore: 90 },
    ];
    expect(computeSessionStatus(captures)).toBe('ready_for_review');
    expect(canApproveSession('ready_for_review', captures)).toBe(true);
    expect(canApproveSession('quality_failed', captures)).toBe(false);
    expect(canApproveSession('ready_for_review', captures.slice(0, 2))).toBe(false);
  });

  it('validates descriptor dimensions and finite numbers', () => {
    expect(validateDescriptor([1, 2, 3], 3)).toBeNull();
    expect(validateDescriptor([1, 2], 3)).toMatch(/3 angka/);
    expect(validateDescriptor('x', 3)).toMatch(/array/);
    expect(validateDescriptor([1, NaN, 3], 3)).toMatch(/tidak valid/);
  });

  it('clamps synthetic quality score into 25-100', () => {
    expect(clampQualityScore(0, false)).toBe(25);
    expect(clampQualityScore(10, true)).toBe(61);
    expect(clampQualityScore(9999, true)).toBe(100);
  });
});
