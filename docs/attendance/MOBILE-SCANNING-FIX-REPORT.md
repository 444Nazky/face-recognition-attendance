# Mobile Scanning Fix Report

Status: **implemented & locally tested**; menunggu persetujuan. Tidak ada deploy.
Tanggal: 2026-12-18. Basis: commit backup `20550c1`.

## 1. Root Cause Kebekuan Scan Setelah "Wajah Tidak Dikenal"

`src/mobile/FaceScanOverlay.jsx` menjalankan loop deteksi `tick()` yang menjadwalkan dirinya sendiri di akhir fungsi. Saat hasil terminal (unknown/success/schedule error) ditampilkan, `settledRef` menjadi `true`. Di dalam blok `try`, kode lama berhenti dengan `return` polos ketika `settledRef` masih `true`:

```js
if (!runRef.current || cancelled || settledRef.current) return;
```

`return` tersebut keluar dari `tick()` sebelum baris penjadwalan berikutnya, sehingga tidak ada `setTimeout(tick, ...)` baru. `resetToReady()` setelah feedback memang mengubah state UI kembali ke `ready`, tetapi **loop deteksi sudah mati** dan tidak pernah dimulai ulang. Karena itu kamera tampak hidup tetapi scan tidak pernah berjalan lagi.

Perbaikan:
- Semua jalur keluar dari blok inference sekarang melewati `finally`, dan penjadwalan ulang dipindah ke `finally`:
  ```js
  } finally {
    busyRef.current = false;
    if (runRef.current && !cancelled) timerRef.current = setTimeout(tick, SCAN_TICK_MS);
  }
  ```
- Selama feedback (`settledRef`), frame dilewati tetapi loop tetap hidup, jadi setelah cooldown scan otomatis lanjut.
- Tidak ada `return` di dalam `try` yang bisa mematikan loop lagi.

## 2. Files Modified

| File | Perubahan |
|---|---|
| `src/mobile/FaceScanOverlay.jsx` | Perbaikan loop; attempt ID; anti-spam notifikasi; jendela observasi PAD/fallback maksimal 2 detik; pesan hasil terpisah |
| `src/mobile/MobileApp.jsx` | Slider "Jeda Antar Scan" di halaman Pengaturan; state dan prop `cooldownSec` |
| `src/lib/store.js` | Persistensi `absensi.scanCooldownSec` (1–10 detik, default 3) |
| `src/lib/scanPolicy.js` | Helper murni: normalisasi cooldown, verdict presentasi, keputusan jendela PAD, notifikasi, anti-spam, attempt gating |
| `tests/unit/scanPolicy.test.ts` | Test kebijakan scan |

## 3. State Machine

Arsitektur yang ada memakai phase UI `starting | ready | scanning | success | error` plus guard ref (`settled`, `busy`, `padBusy`, `attempt`). Alih-alih membuat sistem state kedua, pemetaan yang dipakai:

| State yang diminta | Representasi aktual |
|---|---|
| IDLE | `ready` tanpa wajah |
| DETECTING | `scanning` saat deteksi frame/quality/pose |
| PAD_OBSERVATION | `padProvider` aktif atau fallback heuristik dengan progress ≤ 50 |
| RECOGNIZING | pencocokan descriptor 1:N |
| RESULT_DISPLAY | `success` atau `error` + toast |
| COOLDOWN | `skipUntilRef` selama `cooldownSec` |
| ERROR | `error` fatal (kamera/tidak ada model) atau error recoverable |

Jaminan:
- Hanya satu attempt aktif (`busyRef`, `padBusyRef`).
- Setiap attempt punya ID (`attemptRef`) dan hasil async yang terlambat diabaikan (`isLateResult`).
- Setiap hasil terminal menaikkan attempt ID sehingga inference lama tidak diproses.
- Loop selalu dijadwalkan ulang kecuali komponen unmount/cancelled.

## 4. Scan Interval

- Slider 1–10 detik di halaman Pengaturan, default 3 detik.
- Disimpan di localStorage (`absensi.scanCooldownSec`) dan dipulihkan saat aplikasi dibuka.
- Nilai dipakai sebagai durasi feedback/cooldown sebelum attempt berikutnya; perubahan di halaman pengaturan langsung dipakai scan berikutnya (tanpa restart).
- Ini **bukan** FPS CameraX atau durasi inference PAD.

## 5. Notifikasi

| Hasil | Judul |
|---|---|
| Unknown face | `Wajah tidak dikenal` / `Silakan coba lagi.` |
| Spoof | `absen jgn pake foto woi` / `Wajah asli diperlukan.` |
| Ambiguous | `Wajah belum jelas` / `Posisikan wajah lagi.` |
| Camera error | `Kamera bermasalah` / `Periksa izin kamera lalu coba lagi.` |
| Processing error | `Pemindaian gagal` / `Coba lagi.` |

- Wajah tidak dikenal, error inference, dan timeout **tidak** memakai pesan spoof.
- Anti-spam: streak kategori yang sama hanya menampilkan toast sekali; reset setelah hasil berbeda atau sukses.

## 6. PAD Observation Window

- Batas atas **2 detik**, bukan waktu tunggu wajib.
- `padProvider` (opsional) mengembalikan probabilitas real per frame; agregasi `padWindowDecision`:
  - keputusan dini hanya jika ≥3 observasi semuanya ≥0.7 (real) atau ≤0.3 (spoof);
  - saat 2 detik lewat: minimal 2 observasi; mean ≥0.6 real, ≤0.4 spoof, selain itu **inconclusive** (retry/error, bukan real/spoof).
- Satu sesi PAD per attempt (`padBusyRef`), hasil terlambat diabaikan.
- **Kondisi saat ini:** tidak ada model PAD di WebView mobile. Bila `padProvider` tidak tersedia, overlay memakai fallback heuristik presentasi (bukan PAD tersertifikasi) untuk memunculkan pesan spoof saat descriptor/box melompat berulang dalam 2 detik. Ini didokumentasikan jujur dan tidak boleh disebut passive PAD yang tervalidasi.

## 7. Tests & Results

| Perintah | Hasil |
|---|---|
| `npm run build` | sukses |
| `npm run test` | 19 test vitest lulus (termasuk scanPolicy: cooldown 1–10, verdict, PAD window ≤2 detik, insufficient observations, inconclusive, teks spoof persis, anti-spam, attempt gating) + 7 test server lulus |
| `npm run typecheck` | lulus (bagian `npm run test`) |

Belum dijalankan: Android unit test dan Android build untuk perubahan web ini (tidak ada perubahan native pada commit ini).

## 8. Remaining Limitations

1. Fallback heuristik bukan anti-spoofing tersertifikasi dan tidak menangkap foto cetak diam.
2. Model PAD native (MiniFASNet) masih legal hold dan belum tersedia di WebView.
3. Belum ada uji kamera end-to-end di perangkat fisik atau browser HTTPS.
4. Threshold recognition tidak diubah.
5. APK release belum dibangun (tidak ada signing config/keystore).

## 9. Physical-Device Validation Requirements

- Uji di perangkat Android dengan kamera depan: unknown → cooldown → scan ulang otomatis.
- Uji berulang unknown berturut-turut dan pastikan loop tetap hidup.
- Uji slider 1 dan 10 detik, restart aplikasi (persistensi), serta perubahan saat aplikasi berjalan.
- Uji serangan foto cetak, layar ponsel, dan video replay dengan PAD nyata (bukan heuristik) setelah model berlisensi tersedia; ukur APCER/BPCER.
- Uji latency dan memori pada minimal perangkat low-end.
