import { describe, expect, it } from 'vitest';
import {
  failedValidationDetails,
  isDeletedEmployeeValidation,
  stalePendingUsernames,
} from '../../src/lib/syncCleanup.js';

describe('pembersihan pegawai terhapus saat sinkronisasi mobile', () => {
  it('mendeteksi antrean milik pegawai yang sudah tidak ada di server', () => {
    const stale = stalePendingUsernames(
      [
        { username: 'budi' },
        { username: 'Sari' },
        { username: 'dihapus' },
      ],
      [{ username: 'budi' }, { username: 'sari' }],
    );
    expect([...stale]).toEqual(['dihapus']);
  });

  it('mengenali penolakan karena pegawai dihapus di server', () => {
    const validations = {
      faceRecognition: { ok: false, reason: 'Wajah tidak cocok dengan data master pegawai.' },
      employeeStatus: { ok: false, reason: 'Pengguna tidak ditemukan di server.' },
    };
    expect(isDeletedEmployeeValidation(validations)).toBe(true);
    expect(failedValidationDetails(validations)).toEqual([
      'employeeStatus: Pengguna tidak ditemukan di server.',
    ]);
    expect(
      isDeletedEmployeeValidation({
        employeeStatus: { ok: false, reason: 'Akun pegawai tidak aktif.' },
      }),
    ).toBe(false);
  });
});
