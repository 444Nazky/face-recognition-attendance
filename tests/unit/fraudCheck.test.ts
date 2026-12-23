import { describe, expect, it } from 'vitest';
import {
  computeDHash,
  hammingDistanceHex,
  evaluateFraudCheck,
} from '../../server/validation/fraudCheck.js';

function gradientImage(width = 18, height = 8) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const v = Math.round((1 - x / (width - 1)) * 255);
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

function flatImage(width = 9, height = 8) {
  const data = new Uint8Array(width * height * 4).fill(128);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return { width, height, data };
}

describe('fraud check foto bukti absensi', () => {
  it('menghitung dHash dari citra gradien dan jarak hamming', () => {
    const hash = computeDHash(gradientImage());
    expect(hash).toBe('ffffffffffffffff');
    expect(computeDHash(flatImage())).toBe('0000000000000000');
    expect(hammingDistanceHex(hash, '0000000000000000')).toBe(64);
    expect(hammingDistanceHex(hash, hash)).toBe(0);
    expect(hammingDistanceHex(hash, 'abc')).toBe(Infinity);
  });

  it('verdict valid saat wajah cocok, PAD lolos, tanpa duplikasi', () => {
    const result = evaluateFraudCheck({
      faceCount: 1,
      identity: { username: 'budi', ownScore: 98, bestOther: { username: 'sari', name: 'Sari', score: 40 } },
      pad: { wide: 0.9, tightMax: 0.95, tightMin: 0.8 },
      duplicate: null,
    });
    expect(result.verdict).toBe('valid');
    expect(result.reasons).toEqual([]);
    expect(result.score).toBeGreaterThanOrEqual(70);
    expect(result.metrics.identityScore).toBe(98);
    expect(result.metrics.padScore).toBe(0.9);
  });

  it('fraud saat PAD mendeteksi foto/layar/video', () => {
    const result = evaluateFraudCheck({
      faceCount: 1,
      identity: { username: 'budi', ownScore: 97 },
      pad: { wide: 0.15, tightMax: 0.4, tightMin: 0.2 },
    });
    expect(result.verdict).toBe('fraud');
    expect(result.reasons.map((r: { code: string }) => r.code)).toContain('spoof_detected');
    expect(result.score).toBeLessThanOrEqual(49);
  });

  it('fraud saat crop ketat PAD sangat rendah (pola layar dekat wajah)', () => {
    const result = evaluateFraudCheck({
      faceCount: 1,
      identity: { username: 'budi', ownScore: 97 },
      pad: { wide: 0.99, tightMax: 0.01, tightMin: 0.0 },
    });
    expect(result.verdict).toBe('fraud');
    expect(result.reasons.map((r: { code: string }) => r.code)).toContain('spoof_detected');
  });

  it('curiga saat skor crop lebar PAD di zona abu-abu', () => {
    const result = evaluateFraudCheck({
      faceCount: 1,
      identity: { username: 'budi', ownScore: 97 },
      pad: { wide: 0.5, tightMax: 0.9, tightMin: 0.8 },
    });
    expect(result.verdict).toBe('suspect');
    expect(result.reasons.map((r: { code: string }) => r.code)).toContain('pad_uncertain');
  });

  it('fraud saat wajah tidak cocok dengan data master atau milik karyawan lain', () => {
    const mismatch = evaluateFraudCheck({
      faceCount: 1,
      identity: { username: 'budi', ownScore: 60 },
      pad: { wide: 0.9, tightMax: 0.95, tightMin: 0.8 },
    });
    expect(mismatch.verdict).toBe('fraud');
    expect(mismatch.reasons.map((r: { code: string }) => r.code)).toContain('identity_mismatch');

    const proxy = evaluateFraudCheck({
      faceCount: 1,
      identity: { username: 'budi', ownScore: 70, bestOther: { username: 'sari', name: 'Sari', score: 97 } },
      pad: { wide: 0.9, tightMax: 0.95, tightMin: 0.8 },
    });
    expect(proxy.verdict).toBe('fraud');
    expect(proxy.reasons.map((r: { code: string }) => r.code)).toContain('other_person');
  });

  it('fraud saat foto identik dipakai ulang, curiga saat foto sangat mirip', () => {
    const exact = evaluateFraudCheck({
      faceCount: 1,
      identity: { username: 'budi', ownScore: 98 },
      pad: { wide: 0.9, tightMax: 0.95, tightMin: 0.8 },
      duplicate: { exact: true, ids: [12, 34] },
    });
    expect(exact.verdict).toBe('fraud');
    expect(exact.duplicateOf).toEqual([12, 34]);

    const near = evaluateFraudCheck({
      faceCount: 1,
      identity: { username: 'budi', ownScore: 98 },
      pad: { wide: 0.9, tightMax: 0.95, tightMin: 0.8 },
      duplicate: { near: true, hamming: 3, ids: [9] },
    });
    expect(near.verdict).toBe('suspect');
    expect(near.reasons.map((r: { code: string }) => r.code)).toContain('duplicate_near');
  });

  it('curiga saat wajah tidak terdeteksi, banyak wajah, atau PAD tidak tersedia', () => {
    const noFace = evaluateFraudCheck({ faceCount: 0, identity: null, pad: { wide: 0.9, tightMax: 0.95, tightMin: 0.8 } });
    expect(noFace.verdict).toBe('suspect');
    expect(noFace.reasons.map((r: { code: string }) => r.code)).toContain('no_face');

    const multi = evaluateFraudCheck({ faceCount: 2, identity: { username: 'budi', ownScore: 98 }, pad: { wide: 0.9, tightMax: 0.95, tightMin: 0.8 } });
    expect(multi.verdict).toBe('suspect');
    expect(multi.reasons.map((r: { code: string }) => r.code)).toContain('multi_face');

    const noPad = evaluateFraudCheck({ faceCount: 1, identity: { username: 'budi', ownScore: 98 }, pad: null, padError: 'model gagal' });
    expect(noPad.verdict).toBe('suspect');
    expect(noPad.reasons.map((r: { code: string }) => r.code)).toContain('pad_unavailable');
    expect(noPad.score).toBeLessThanOrEqual(74);
  });
});
