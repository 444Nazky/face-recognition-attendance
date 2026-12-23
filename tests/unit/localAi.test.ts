import { describe, expect, it } from 'vitest';
import {
  classifyLocalAiProbability,
  LOCAL_AI_DEFAULT_THRESHOLDS,
} from '../../server/validation/localAi.js';

describe('Local AI Fraud Verification classification', () => {
  const thresholds = LOCAL_AI_DEFAULT_THRESHOLDS;

  it('memberi verdict valid untuk skor kecurigaan rendah', () => {
    const result = classifyLocalAiProbability({ spoofProbability: 0.08, thresholds, modelId: 'test-model' });
    expect(result.verdict).toBe('valid');
    expect(result.spoofScore).toBe(8);
    expect(result.confidence).toBe(92);
    expect(result.modelId).toBe('test-model');
    expect(result.reasons[0].code).toBe('local_ai_no_spoof_pattern');
  });

  it('memberi verdict fraud_suspected untuk skor kecurigaan tinggi', () => {
    const result = classifyLocalAiProbability({ spoofProbability: 0.96, thresholds, modelId: 'test-model' });
    expect(result.verdict).toBe('fraud_suspected');
    expect(result.spoofScore).toBe(96);
    expect(result.confidence).toBe(96);
    expect(result.reasons[0].code).toBe('local_ai_spoof_pattern');
    expect(result.reasons[0].severity).toBe('high');
  });

  it('memberi verdict manual_review pada zona abu-abu', () => {
    const result = classifyLocalAiProbability({ spoofProbability: 0.6, thresholds, modelId: 'test-model' });
    expect(result.verdict).toBe('manual_review');
    expect(result.reasons[0].code).toBe('local_ai_uncertain');
    expect(result.metrics.decision).toBe('evaluation_only');
  });

  it('menggunakan ambang batas inklusif dan input di luar rentang tetap aman', () => {
    expect(classifyLocalAiProbability({ spoofProbability: thresholds.validMax, thresholds }).verdict).toBe('valid');
    expect(classifyLocalAiProbability({ spoofProbability: thresholds.fraudMin, thresholds }).verdict).toBe('fraud_suspected');
    const outOfRange = classifyLocalAiProbability({ spoofProbability: Number.NaN, thresholds });
    expect(outOfRange.verdict).toBe('valid');
    expect(outOfRange.spoofScore).toBe(0);
  });
});
