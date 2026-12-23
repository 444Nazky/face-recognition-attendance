export const EMBEDDING_MODEL_ID = 'experimental-browser-faceapi-128';
export const EMBEDDING_DIMENSION = 128;
export const MATCH_SCORE_THRESHOLD = 95;

export function isDescriptorValid(descriptor) {
  return (
    Array.isArray(descriptor) &&
    descriptor.length === EMBEDDING_DIMENSION &&
    descriptor.every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}

export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) return -1;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (!normA || !normB) return -1;
  return dot / Math.sqrt(normA * normB);
}

export function scoreFromSimilarity(similarity) {
  return Math.max(0, Math.min(100, Math.round(similarity * 100)));
}

export function findBestMatch(descriptor, users, threshold = MATCH_SCORE_THRESHOLD) {
  let best = null;
  for (const user of users || []) {
    const descriptors = Array.isArray(user.faceDescriptors) ? user.faceDescriptors : [];
    for (const stored of descriptors) {
      if (!Array.isArray(stored) || stored.length !== EMBEDDING_DIMENSION) continue;
      const similarity = cosineSimilarity(descriptor, stored);
      const score = scoreFromSimilarity(similarity);
      if (!best || similarity > best.similarity) {
        best = {
          username: String(user.username || '').toLowerCase(),
          name: user.name || '',
          score,
          similarity,
        };
      }
    }
  }
  if (!best || best.score < threshold) return null;
  return best;
}

/**
 * Validasi server-side Face Recognition: descriptor harus 128-d model yang sama
 * dan cocok dengan master descriptor milik pegawai yang mengklaim absensi.
 */
export function validateFaceRecognition({
  username,
  descriptor,
  embeddingModel,
  users,
  threshold = MATCH_SCORE_THRESHOLD,
}) {
  if (embeddingModel && embeddingModel !== EMBEDDING_MODEL_ID) {
    return { ok: false, reason: `Model embedding ${embeddingModel} tidak kompatibel dengan server.` };
  }
  if (!isDescriptorValid(descriptor)) {
    return { ok: false, reason: `Descriptor wajah harus ${EMBEDDING_DIMENSION} angka valid.` };
  }
  const target = String(username || '').trim().toLowerCase();
  if (!target) return { ok: false, reason: 'Username wajib diisi.' };
  const best = findBestMatch(descriptor, users, threshold);
  if (!best) return { ok: false, reason: 'Wajah tidak cocok dengan data master pegawai.' };
  if (best.username !== target) {
    return { ok: false, reason: `Wajah cocok dengan pegawai lain (${best.username}), bukan ${target}.` };
  }
  return { ok: true, score: best.score, username: best.username, reason: '' };
}
