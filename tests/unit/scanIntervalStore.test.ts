import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false },
}));

import { normalizeCooldownSec } from '../../src/lib/scanPolicy.js';
import { getScanCooldownSec, setScanCooldownSec } from '../../src/lib/store.js';

function installStorage() {
  const map = new Map();
  const storage = {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, value); },
    removeItem: (key) => { map.delete(key); },
    clear: () => map.clear(),
  };
  vi.stubGlobal('localStorage', storage);
  return map;
}

describe('jeda waktu scan mobile', () => {
  beforeEach(() => {
    installStorage();
  });

  it('membatasi jeda 1-10 detik dengan default 3 dan pembulatan', () => {
    expect(normalizeCooldownSec(1)).toBe(1);
    expect(normalizeCooldownSec(10)).toBe(10);
    expect(normalizeCooldownSec(0)).toBe(1);
    expect(normalizeCooldownSec(99)).toBe(10);
    expect(normalizeCooldownSec(4.6)).toBe(5);
    expect(normalizeCooldownSec('abc')).toBe(3);
    expect(normalizeCooldownSec(undefined)).toBe(3);
  });

  it('default 3 detik bila belum ada pengaturan valid', () => {
    expect(getScanCooldownSec()).toBe(3);
    localStorage.setItem('absensi.scanCooldownSec', 'not-json');
    expect(getScanCooldownSec()).toBe(3);
    localStorage.setItem('absensi.scanCooldownSec', JSON.stringify('bad'));
    expect(getScanCooldownSec()).toBe(3);
  });

  it('menyimpan nilai 1..10 yang sudah dibatasi dan membacanya kembali', () => {
    expect(setScanCooldownSec(7)).toBe(7);
    expect(localStorage.getItem('absensi.scanCooldownSec')).toBe('7');
    expect(getScanCooldownSec()).toBe(7);
    expect(setScanCooldownSec(0)).toBe(1);
    expect(getScanCooldownSec()).toBe(1);
    expect(setScanCooldownSec(99)).toBe(10);
    expect(getScanCooldownSec()).toBe(10);
    expect(setScanCooldownSec(4.6)).toBe(5);
  });
});
