// Kontrak embedding yang sama-sama dipakai alur enrollment admin dan
// verifikasi mobile. Ubah hanya jika model, preprocessing, alignment, dan
// dimensi ikut diverifikasi ulang.
export const EMBEDDING_CONTRACT = Object.freeze({
  modelId: 'experimental-browser-faceapi-128',
  dimension: 128,
  preprocessing: 'face-api:tiny-face-detector-320+landmark68+face-recognition-net-v1',
  alignment: 'face-api-descriptor-128',
});

export function embeddingContractMismatch(meta) {
  if (!meta || typeof meta !== 'object') {
    return 'Metadata model embedding dari server tidak tersedia.';
  }
  if (meta.modelId !== EMBEDDING_CONTRACT.modelId) {
    return `Model embedding server (${meta.modelId || '-'}) tidak kompatibel dengan aplikasi (${EMBEDDING_CONTRACT.modelId}).`;
  }
  if (Number(meta.dimension) !== EMBEDDING_CONTRACT.dimension) {
    return `Dimensi embedding server (${meta.dimension ?? '-'}) harus ${EMBEDDING_CONTRACT.dimension}.`;
  }
  if (meta.preprocessing !== EMBEDDING_CONTRACT.preprocessing) {
    return 'Versi preprocessing embedding server tidak kompatibel dengan aplikasi.';
  }
  if (meta.alignment !== EMBEDDING_CONTRACT.alignment) {
    return 'Versi alignment embedding server tidak kompatibel dengan aplikasi.';
  }
  return '';
}

export function isEmbeddingContractCompatible(meta) {
  return !embeddingContractMismatch(meta);
}

export function isDescriptorCompatible(descriptor, contract = EMBEDDING_CONTRACT) {
  return (
    Array.isArray(descriptor) &&
    descriptor.length === contract.dimension &&
    descriptor.every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}

export function validateSyncedUsers(users, meta) {
  const mismatch = embeddingContractMismatch(meta);
  if (mismatch) return { ok: false, error: mismatch, users: [] };
  if (!Array.isArray(users)) return { ok: false, error: 'Data pengguna sinkronisasi tidak valid.', users: [] };
  const checked = [];
  for (const user of users) {
    const descriptors = Array.isArray(user?.faceDescriptors) ? user.faceDescriptors : [];
    for (const descriptor of descriptors) {
      if (!isDescriptorCompatible(descriptor)) {
        const who = user?.name || user?.username || user?.id || '-';
        return {
          ok: false,
          error: `Descriptor wajah ${who} tidak cocok dengan kontrak embedding ${EMBEDDING_CONTRACT.dimension}-d.`,
          users: [],
        };
      }
    }
    checked.push(user);
  }
  return { ok: true, error: '', users: checked };
}
