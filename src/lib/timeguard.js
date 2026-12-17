import { Capacitor, registerPlugin } from '@capacitor/core';
import { getSyncData } from './store.js';

const TimeSettings = registerPlugin('TimeSettings');
// Toleransi selisih jam perangkat dengan server.
const MAX_CLOCK_OFFSET_MS = 2 * 60 * 1000;

const MANUAL_TIME_MESSAGE =
  'Tanggal & waktu otomatis wajib aktif. Matikan pengaturan jam manual di HP (Setelan → Tanggal & waktu → Aktifkan otomatis) untuk bisa absen.';

// Menolak absensi bila waktu perangkat diatur manual atau jamnya menyimpang.
export async function assertAutomaticTime() {
  if (Capacitor.isNativePlatform()) {
    try {
      const res = await TimeSettings.getAutoTime();
      if (!res?.autoTime) throw new Error(MANUAL_TIME_MESSAGE);
    } catch (err) {
      if (err?.message === MANUAL_TIME_MESSAGE) throw err;
      // Plugin tidak tersedia: lanjut ke pemeriksaan selisih jam server.
    }
  }

  const offset = Math.abs(Number(getSyncData().clockOffsetMs) || 0);
  if (offset > MAX_CLOCK_OFFSET_MS) {
    const minutes = Math.round(offset / 60000);
    throw new Error(
      `Jam perangkat tidak sinkron dengan server (selisih ${minutes} menit). Aktifkan waktu otomatis lalu lakukan Sinkronisasi.`
    );
  }
}
