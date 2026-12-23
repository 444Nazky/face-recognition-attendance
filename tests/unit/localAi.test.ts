import { describe, expect, it } from 'vitest';
import {
  classifyLocalAiProbability,
  fuseWithPad,
  applyExistingFraudContext,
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

  it('membuat marking kotak dan keterangan untuk kategori mencurigakan/fraud', async () => {    const { buildLocalAiAnnotation } = await import('../../server/validation/localAiMarking.js');
    const width = 16; const height = 16;
    const data = new Uint8Array(width * height * 4).fill(128);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    const result = {
      verdict: 'fraud_suspected', confidence: 97, spoofScore: 97,
      reasons: [{ code: 'local_ai_spoof_pattern', message: 'Terdeteksi pola foto layar.' }],
    };
    const mark = await buildLocalAiAnnotation({ image: { width, height, data }, result });
    expect(mark.shape).toBe('box');
    expect(mark.label).toBe('FRAUD SUSPECTED');
    expect(mark.caption).toContain('pola foto layar');
    expect(mark.box.width).toBeGreaterThan(0);
    expect(mark.box.height).toBeGreaterThan(0);
    expect(mark.imageWidth).toBe(width);
    const validMark = await buildLocalAiAnnotation({ image: { width, height, data }, result: { verdict: 'valid', reasons: [{ message: 'Tidak ditemukan indikasi.' }] } });
    expect(validMark.label).toBe('AI VALID');
    expect(validMark.color).toBe('green');
  });

  it('menggabungkan skor MobileNet dengan anti-spoofing hairymax', () => {
    // PAD sangat yakin wajah asli -> pakai skor MobileNet.
    expect(fuseWithPad(0.2, 0.99).combined).toBeCloseTo(0.2, 5);
    // MobileNet ragu tapi PAD yakin spoof -> tidak boleh lolos valid.
    const fused = fuseWithPad(0.38, 0.26);
    expect(fused.combined).toBeGreaterThanOrEqual(0.9);
    expect(fused.source).toBe('pad');
    // PAD zona ragu -> minimal manual review.
    expect(fuseWithPad(0.1, 0.6).combined).toBeGreaterThanOrEqual(0.6);
    // Tanpa PAD tetap memakai MobileNet saja.
    expect(fuseWithPad(0.4, null)).toEqual({ combined: 0.4, source: 'mobilenet_only' });
  });

  it('tidak menurunkan Curiga/Fraud existing menjadi Valid', () => {
    const validResult = {
      verdict: 'valid', confidence: 62, spoofScore: 38.4, modelId: 'test',
      reasons: [{ code: 'local_ai_no_spoof_pattern', message: 'Tidak ada indikasi.' }],
      metrics: {},
    };
    const suspect = applyExistingFraudContext(validResult, {
      verdict: 'suspect', score: 74,
      reasons: [{ message: 'Terdeteksi 2 wajah pada foto bukti.' }],
    });
    expect(suspect.verdict).toBe('manual_review');
    expect(suspect.confidence).toBe(74);
    expect(suspect.reasons[0].message).toContain('2 wajah');
    expect(suspect.metrics.existingFraudVerdict).toBe('suspect');

    const fraud = applyExistingFraudContext(validResult, {
      verdict: 'fraud', score: 49, reasons: [{ message: 'Spoof terdeteksi.' }],
    });
    expect(fraud.verdict).toBe('fraud_suspected');
    expect(fraud.reasons[0].code).toBe('existing_fraud_fraud');
    // Hasil Local AI yang sudah lebih berat tidak diturunkan.
    expect(applyExistingFraudContext({ ...validResult, verdict: 'fraud_suspected', reasons: [] }, { verdict: 'suspect', score: 50, reasons: [] }).verdict).toBe('fraud_suspected');
  });
});
