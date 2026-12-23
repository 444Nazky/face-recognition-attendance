// Pemeriksaan fraud pada foto bukti absensi:
// - deteksi wajah (dihitung di browser dengan model face-api yang sama dengan mobile)
// - kecocokan descriptor wajah dengan data master karyawan
// - skor anti-spoof (PAD) dari model ONNX MiniFASNet di server
// - duplikasi foto (hash persis + perceptual dHash) antar record absensi

export const IDENTITY_VALID_SCORE = 95;
export const IDENTITY_FRAUD_SCORE = 80;
export const PAD_REAL_GM_MIN = 0.46;
export const PAD_REAL_WIDE_MIN = 0.35;
export const PAD_SPOOF_GM_MAX = 0.30;
export const PAD_SPOOF_WIDE_MAX = 0.20;
export const DHASH_NEAR_MAX = 4;

// Perceptual difference hash 8x8 (64 bit, 16 karakter hex) dari citra RGBA.
export function computeDHash(image) {
  if (!image || !image.width || !image.height || !image.data) return '';
  const cols = 9;
  const rows = 8;
  const gray = new Float64Array(cols * rows);
  for (let r = 0; r < rows; r += 1) {
    const y0 = Math.floor((r * image.height) / rows);
    const y1 = Math.max(y0 + 1, Math.min(image.height, Math.floor(((r + 1) * image.height) / rows)));
    for (let c = 0; c < cols; c += 1) {
      const x0 = Math.floor((c * image.width) / cols);
      const x1 = Math.max(x0 + 1, Math.min(image.width, Math.floor(((c + 1) * image.width) / cols)));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const i = (y * image.width + x) * 4;
          sum += 0.299 * image.data[i] + 0.587 * image.data[i + 1] + 0.114 * image.data[i + 2];
          count += 1;
        }
      }
      gray[r * cols + c] = count ? sum / count : 0;
    }
  }
  let hex = '';
  for (let r = 0; r < rows; r += 1) {
    let byte = 0;
    for (let c = 0; c < 8; c += 1) {
      byte = (byte << 1) | (gray[r * cols + c] > gray[r * cols + c + 1] ? 1 : 0);
    }
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

export function hammingDistanceHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return Infinity;
  let distance = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    if (!Number.isFinite(x)) return Infinity;
    distance += (x & 1) + ((x >> 1) & 1) + ((x >> 2) & 1) + ((x >> 3) & 1);
  }
  return distance;
}

/**
 * Menentukan verdict fraud dari sinyal-sinyal yang sudah dihitung.
 * Murni (tanpa IO) agar dapat diuji dan dipakai ulang.
 *
 * @param {object} input
 * @param {number|null} input.faceCount jumlah wajah terdeteksi pada foto bukti
 * @param {object|null} input.identity { username, ownScore, bestOther: { username, name, score } }
 * @param {object|null} input.pad { tight, mid, wide, gm } probabilitas asli 0..1
 * @param {object|null} input.duplicate { exact, hamming, ids, details }
 * @param {string} input.padError pesan error bila analisis PAD gagal
 * @returns {{verdict:'valid'|'suspect'|'fraud', score:number, reasons:Array<{code:string,severity:string,message:string}>, metrics:object}}
 */
export function evaluateFraudCheck({ faceCount = null, identity = null, pad = null, duplicate = null, padError = '' } = {}) {
  const reasons = [];
  const add = (code, severity, message) => reasons.push({ code, severity, message });

  if (faceCount == null) {
    add('face_unknown', 'suspect', 'Deteksi wajah pada foto bukti tidak tersedia.');
  } else if (faceCount === 0) {
    add('no_face', 'suspect', 'Tidak ada wajah terdeteksi pada foto bukti.');
  } else if (faceCount > 1) {
    add('multi_face', 'suspect', `Terdeteksi ${faceCount} wajah pada foto bukti.`);
  }

  let identityScore = null;
  if (identity && Number.isFinite(identity.ownScore)) {
    identityScore = identity.ownScore;
    const other = identity.bestOther;
    const otherIsBetter =
      other &&
      other.username &&
      other.username !== identity.username &&
      other.score >= IDENTITY_VALID_SCORE &&
      other.score > identity.ownScore + 3;
    if (otherIsBetter) {
      add('other_person', 'fraud', `Wajah foto cocok dengan karyawan lain (${other.name || other.username}, ${other.score}%).`);
    } else if (identityScore < IDENTITY_FRAUD_SCORE) {
      add('identity_mismatch', 'fraud', `Wajah foto tidak cocok dengan data master karyawan (kecocokan ${identityScore}%).`);
    } else if (identityScore < IDENTITY_VALID_SCORE) {
      add('identity_low', 'suspect', `Kecocokan wajah dengan data master rendah (${identityScore}%).`);
    }
  } else if (identity && identity.noMaster) {
    add('no_master', 'suspect', 'Data master wajah karyawan belum tersedia untuk pencocokan.');
  } else if (faceCount !== 0) {
    add('descriptor_missing', 'suspect', 'Descriptor wajah tidak dapat dihitung dari foto bukti.');
  }

  let padScore = null;
  let padWide = null;
  if (pad && Number.isFinite(pad.gm)) {
    padScore = Number(pad.gm.toFixed(4));
    padWide = Number.isFinite(pad.wide) ? Number(pad.wide.toFixed(4)) : null;
    if (padScore <= PAD_SPOOF_GM_MAX || (padWide != null && padWide <= PAD_SPOOF_WIDE_MAX)) {
      add('spoof_detected', 'fraud', `Terdeteksi wajah dari foto/layar/video (skor keaslian ${Math.round(padScore * 100)}%).`);
    } else if (padScore < PAD_REAL_GM_MIN || (padWide != null && padWide < PAD_REAL_WIDE_MIN)) {
      add('pad_uncertain', 'suspect', `Skor keaslian wajah meragukan (${Math.round(padScore * 100)}%).`);
    }
  } else {
    add('pad_unavailable', 'suspect', padError ? `Analisis anti-spoof tidak tersedia: ${padError}` : 'Analisis anti-spoof tidak tersedia untuk foto ini.');
  }

  let duplicateOf = [];
  if (duplicate?.exact) {
    duplicateOf = duplicate.ids || [];
    add('duplicate_exact', 'fraud', `Foto bukti identik dipakai ulang pada absensi lain${duplicateOf.length ? ` (#${duplicateOf.join(', #')})` : ''}.`);
  } else if (duplicate?.near) {
    duplicateOf = duplicate.ids || [];
    add('duplicate_near', 'suspect', `Foto bukti sangat mirip dengan absensi lain${duplicateOf.length ? ` (#${duplicateOf.join(', #')})` : ''} (jarak ${duplicate.hamming}).`);
  }

  const verdict = reasons.some((r) => r.severity === 'fraud')
    ? 'fraud'
    : reasons.some((r) => r.severity === 'suspect')
      ? 'suspect'
      : 'valid';

  const parts = [];
  if (padScore != null) parts.push(padScore * 100);
  if (identityScore != null) parts.push(identityScore);
  let score = parts.length ? Math.round(parts.reduce((a, b) => a + b, 0) / parts.length) : 0;
  if (verdict === 'fraud') score = Math.min(score, 49);
  else if (verdict === 'suspect') score = Math.min(score, 74);
  score = Math.max(0, Math.min(100, score));

  return {
    verdict,
    score,
    duplicateOf,
    reasons,
    metrics: {
      faceCount,
      identityScore,
      padScore,
      padWide,
      padTight: pad && Number.isFinite(pad.tight) ? Number(pad.tight.toFixed(4)) : null,
      padMid: pad && Number.isFinite(pad.mid) ? Number(pad.mid.toFixed(4)) : null,
    },
  };
}
