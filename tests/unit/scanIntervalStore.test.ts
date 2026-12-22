import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false },
}));

import {
  getScanCooldownSec,
  getScanLooping,
  setScanCooldownSec,
  setScanLooping,
} from '../../src/lib/store.js';

function installStorage() {
  const map = new Map<string, string>();
  const storage = {
    getItem: (key: string) => (map.has(key) ? map.get(key) : null),
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
    clear: () => map.clear(),
  };
  vi.stubGlobal('localStorage', storage);
  return map;
}

describe('mobile scan interval persistence', () => {
  beforeEach(() => {
    installStorage();
  });

  it('defaults to 3 seconds when no valid setting exists', () => {
    expect(getScanCooldownSec()).toBe(3);
    localStorage.setItem('absensi.scanCooldownSec', 'not-json');
    expect(getScanCooldownSec()).toBe(3);
    localStorage.setItem('absensi.scanCooldownSec', JSON.stringify('bad'));
    expect(getScanCooldownSec()).toBe(3);
  });

  it('persists clamped 1..10 second values and reads them back', () => {
    expect(setScanCooldownSec(7)).toBe(7);
    expect(localStorage.getItem('absensi.scanCooldownSec')).toBe('7');
    expect(getScanCooldownSec()).toBe(7);
    expect(setScanCooldownSec(0)).toBe(1);
    expect(getScanCooldownSec()).toBe(1);
    expect(setScanCooldownSec(99)).toBe(10);
    expect(getScanCooldownSec()).toBe(10);
    expect(setScanCooldownSec(4.6)).toBe(5);
  });

  it('defaults looping mode to active and persists toggles', () => {
    expect(getScanLooping()).toBe(true);
    expect(setScanLooping(false)).toBe(false);
    expect(localStorage.getItem('absensi.scanLooping')).toBe('false');
    expect(getScanLooping()).toBe(false);
    expect(setScanLooping(true)).toBe(true);
    expect(localStorage.getItem('absensi.scanLooping')).toBe('true');
    expect(getScanLooping()).toBe(true);
    localStorage.setItem('absensi.scanLooping', 'not-json');
    expect(getScanLooping()).toBe(true);
  });
});
