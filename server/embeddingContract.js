// Salinan kontrak untuk runtime server (server tidak mengimpor bundle src).
// Nilai harus sama dengan src/lib/embeddingContract.js; diuji di unit test.
export const EMBEDDING_CONTRACT = Object.freeze({
  modelId: 'experimental-browser-faceapi-128',
  dimension: 128,
  preprocessing: 'face-api:tiny-face-detector-320+landmark68+face-recognition-net-v1',
  alignment: 'face-api-descriptor-128',
});

export function isDescriptorCompatible(descriptor, contract = EMBEDDING_CONTRACT) {
  return (
    Array.isArray(descriptor) &&
    descriptor.length === contract.dimension &&
    descriptor.every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}

export function validateFaceDescriptors(faceDescriptors, contract = EMBEDDING_CONTRACT) {
  if (faceDescriptors == null) return [];
  if (!Array.isArray(faceDescriptors)) throw new Error('faceDescriptors harus berupa array');
  return faceDescriptors.map((descriptor) => {
    if (!isDescriptorCompatible(descriptor, contract)) {
      throw new Error(`Setiap face descriptor harus terdiri dari ${contract.dimension} angka`);
    }
    return descriptor.map((n) => Number(n));
  });
}
