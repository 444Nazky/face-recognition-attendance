import { describe, expect, it } from 'vitest';
import { isDifferentAppVersion, normalizeAppVersion } from '../../src/lib/appVersion.js';

describe('perbandingan versi update aplikasi', () => {
  it('menormalkan prefix v dan spasi', () => {
    expect(normalizeAppVersion(' v0.1.97 ')).toBe('0.1.97');
    expect(normalizeAppVersion(null)).toBe('');
  });

  it('update hanya aktif bila versi mobile berbeda dari server', () => {
    expect(isDifferentAppVersion('0.1.97', '0.1.97')).toBe(false);
    expect(isDifferentAppVersion('v0.1.97', '0.1.97')).toBe(false);
    expect(isDifferentAppVersion('0.1.97', '0.1.98')).toBe(true);
    expect(isDifferentAppVersion('0.1.98', '0.1.97')).toBe(true);
    expect(isDifferentAppVersion('', '0.1.98')).toBe(false);
    expect(isDifferentAppVersion('0.1.98', '')).toBe(false);
  });
});
