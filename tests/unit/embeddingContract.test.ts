import { describe, expect, it, vi } from 'vitest';

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false },
}));

import {
  EMBEDDING_CONTRACT,
  embeddingContractMismatch,
  isDescriptorCompatible,
  isEmbeddingContractCompatible,
  validateSyncedUsers,
} from '../../src/lib/embeddingContract.js';
import { EMBEDDING_CONTRACT as SERVER_CONTRACT } from '../../server/embeddingContract.js';
import { setSyncData } from '../../src/lib/store.js';

function installStorage() {
  const map = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (map.has(key) ? map.get(key) : null),
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
    clear: () => map.clear(),
  });
  return map;
}

describe('embedding contract guard', () => {
  it('keeps client and server contracts identical', () => {
    expect(SERVER_CONTRACT).toEqual(EMBEDDING_CONTRACT);
    expect(EMBEDDING_CONTRACT.dimension).toBe(128);
    expect(EMBEDDING_CONTRACT.modelId).toBe('experimental-browser-faceapi-128');
  });

  it('rejects model, dimension, preprocessing, and alignment mismatches', () => {
    expect(isEmbeddingContractCompatible({ ...EMBEDDING_CONTRACT })).toBe(true);
    expect(embeddingContractMismatch(null)).toMatch(/tidak tersedia/);
    expect(embeddingContractMismatch({ ...EMBEDDING_CONTRACT, modelId: 'auraface-v1-glintr100' })).toMatch(/tidak kompatibel/);
    expect(embeddingContractMismatch({ ...EMBEDDING_CONTRACT, dimension: 512 })).toMatch(/Dimensi/);
    expect(embeddingContractMismatch({ ...EMBEDDING_CONTRACT, preprocessing: 'lain' })).toMatch(/preprocessing/);
    expect(embeddingContractMismatch({ ...EMBEDDING_CONTRACT, alignment: 'lain' })).toMatch(/alignment/);
  });

  it('validates descriptors and rejects incompatible synced users', () => {
    expect(isDescriptorCompatible(new Array(128).fill(0.1))).toBe(true);
    expect(isDescriptorCompatible(new Array(512).fill(0.1))).toBe(false);
    expect(isDescriptorCompatible([1, 2, NaN])).toBe(false);

    const goodUsers = [
      { id: 1, name: 'Budi', faceDescriptors: [new Array(128).fill(0.25)] },
      { id: 2, name: 'Sari', faceDescriptors: [] },
    ];
    const ok = validateSyncedUsers(goodUsers, { ...EMBEDDING_CONTRACT });
    expect(ok.ok).toBe(true);
    expect(ok.users).toHaveLength(2);

    const badDim = validateSyncedUsers(goodUsers, { ...EMBEDDING_CONTRACT, dimension: 512 });
    expect(badDim.ok).toBe(false);
    expect(badDim.error).toMatch(/Dimensi/);

    const badDescriptor = validateSyncedUsers(
      [{ id: 1, name: 'Budi', faceDescriptors: [new Array(512).fill(0.1)] }],
      { ...EMBEDDING_CONTRACT },
    );
    expect(badDescriptor.ok).toBe(false);
    expect(badDescriptor.error).toMatch(/Budi/);
  });

  it('persists embedding metadata together with synced users', () => {
    installStorage();
    const data = setSyncData('2026-12-23T00:00:00.000Z', [], { ...EMBEDDING_CONTRACT });
    expect(data.embedding).toEqual(EMBEDDING_CONTRACT);
    expect(JSON.parse(localStorage.getItem('absensi.sync')).embedding).toEqual(EMBEDDING_CONTRACT);
  });
});
