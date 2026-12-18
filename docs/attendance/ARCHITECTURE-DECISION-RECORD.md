# Architecture Decision Record — Shared Offline-First Biometric Attendance Terminal

- Status: **PROPOSED — menunggu persetujuan.** Tidak ada kode aplikasi yang diubah pada Phase 0.
- Tanggal: 2026-12-18
- Basis audit: commit `fc6e779` pada repo `Face Recognition (Absensi)`
- Referensi: [Benchmark Plan](./PHASE-0-BENCHMARK-PLAN.md) · [Sync Design](./MULTI-DEVICE-SYNC-DESIGN.md) · [Security Review](./SECURITY-PRIVACY-REVIEW.md)

## 1. Keputusan Arsitektur yang Direkomendasikan

### 1.1 Bentuk sistem
Sistem adalah **shared multi-device biometric attendance terminal**, bukan satu kiosk. Setiap perangkat Android yang disetujui admin memegang salinan lokal seluruh karyawan aktif + template (embedding) dan dapat memproses check-in/check-out secara offline. Backend adalah source of truth.

```
┌──────────── Android device (banyak) ────────────┐
│ React UI (Capacitor WebView)                    │
│   └─ bridge tipis ke plugin native Kotlin       │
│ Kotlin + CameraX ImageAnalysis                  │
│   frame sequence                                │
│   → Face Detection (ONNX)                       │
│   → Face Alignment                              │
│   → Passive PAD multi-frame (ONNX)              │
│   → Face Embedding (ONNX)                       │
│   → 1:N Matcher (top-2 + margin)                │
│   → Attendance state machine                    │
│   ↓                                             │
│ SQLite via SQLCipher; DEK dibungkus Android     │
│ Keystore (StrongBox opsional); WorkManager sync  │
└───────────────────┬─────────────────────────────┘
                    │ HTTPS + request signature (ECDSA)
┌───────────────────▼─────────────────────────────┐
│ CodeIgniter 4 + MySQL 8 (backend target)        │
│  employees │ enrollment │ templates │ devices   │
│  schedules │ attendance │ sync │ audit │ model  │
│  package signing (Ed25519) + idempotent batches │
│ Admin dashboard: login wajib (belum ada)        │
└─────────────────────────────────────────────────┘
```

### 1.2 Keputusan utama

| ID | Keputusan | Status |
|---|---|---|
| ADR-01 | Multi-device shared terminal; semua device approved memegang seluruh template karyawan aktif | Diusulkan |
| ADR-02 | Pipeline biometrik utama dipindah ke native Kotlin (CameraX + ONNX Runtime); WebView hanya UI/bridge | Diusulkan |
| ADR-03 | Model: deteksi **YuNet** (MIT folder weights), embedding **AuraFace-v1 glintr100** (Apache-2.0, perlu konfirmasi tertulis), PAD **MiniFASNet** (Apache-2.0, perlu konfirmasi tertulis) — semua kandidat bersyarat legal clearance dan benchmark | Diusulkan — belum dipilih final |
| ADR-04 | Runtime: **ONNX Runtime Android**, EP default **XNNPACK**; NNAPI opsional per device (dideprekasi Android 15) | Diusulkan |
| ADR-05 | Local DB: SQLite + SQLCipher (Community Edition BSD-style), kunci di Android Keystore; tidak menyimpan raw face image | Diusulkan |
| ADR-06 | Sinkronisasi: full snapshot awal + delta bertanda tangan Ed25519; upload attendance batch idempotent + ack eksplisit; WorkManager exponential backoff | Diusulkan |
| ADR-07 | Offline TTL + lock/wipe lokal saat revoked/TTL habis; batasan offline revocation diterima | Diusulkan, nilai TTL perlu approval |
| ADR-08 | Kiosk hanya opsional untuk perangkat perusahaan; perangkat pribadi tanpa forced kiosk; admin/maintenance mode terautentikasi | Diusulkan |
| ADR-09 | Tidak memakai vector database untuk 500–1.000 karyawan; brute-force matrix matching native dioptimalkan (mis. flat float32) | Diusulkan, verifikasi benchmark |
| ADR-10 | Admin dashboard wajib login sebelum rilis; autentikasi admin belum ada hari ini | **Release blocker — perlu approval desain** |

## 2. Rekomendasi Model dan Runtime

### 2.1 Pilihan saat ini (bersyarat)

| Peran | Rekomendasi | Alasan | Syarat rilis |
|---|---|---|---|
| Deteksi | YuNet (OpenCV Zoo) | Lisensi folder MIT jelas, format ONNX, ringan; benchmark untuk kondisi 30–80 cm & low-light | Verifikasi SHA-256 artifact & lisensi file |
| Embedding | AuraFace-v1 (`glintr100.onnx`) | Klaim Apache-2.0 + data latih komersial; 512-d ArcFace-style | Konfirmasi tertulis pemegang hak, salin LICENSE, checksum; cek preprocessing resmi |
| PAD | MiniFASNet (`2.7_80x80_MiniFASNetV2`/`4_0_0_80x80_MiniFASNetV1SE`) | Repo Apache-2.0, kandidat open-source passive PAD | Klarifikasi isu #146/#150 tertulis; verifikasi pada dataset serangan nyata |
| Runtime | ONNX Runtime Android (MIT) | Dukungan ONNX, XNNPACK/NNAPI | Ukur ukuran APK, latensi, RAM di semua kelas hardware |

Alternatif yang dipertimbangkan tetapi tidak dipilih default:
- **SFace 2021dec**: 128-d, Apache-2.0 dideklarasikan; ditahan karena pertanyaan provenance data latih/upstream (#313/#318) belum terjawab. Bisa jadi fallback bila ada klarifikasi tertulis.
- **SCRFD**: bobot InsightFace non-commercial-only; hanya eksperimen internal.
- **MobileFaceNet**: tanpa bobot pretrained berlisensi komersial; hanya jika melatih sendiri pada data berizin.
- **EdgeFace**: CC BY-NC-SA 4.0 (non-komersial) — ditolak.
- **TFLite/LiteRT**: fallback bila ORT tidak memenuhi gate performa/ukuran.

Ambang batas **tidak ditentukan** di Phase 0; ditetapkan dari kurva ROC/DET dataset nyata setelah benchmark. Tidak ada angka 0.98 yang diwariskan.

### 2.2 Passthrough / pre-processing
- Embedding wajib memakai preprocessing resmi model (crop alignment 5-point, ukuran input, warna, normalisasi). Mismatch preprocessing akan menurunkan akurasi.
- PAD berjalan pada frame crop wajah dengan agregasi temporal multi-frame; tidak ada promp/liveness aktif saat attendance.
- Semua model disimpan/di-load dari bundle aplikasi atau artifact bertanda tangan; checksum diverifikasi saat update model.

## 3. Strategi Migrasi Least-Disruptive

Temuan audit: aplikasi sekarang **React 19 + Vite + JavaScript** (bukan Ionic/TS) dan backend **Express 5 + SQLite** (bukan CI4/MySQL). Karena itu ada tiga pilihan yang jujur:

### 3.1 UI Mobile & Admin
- **Opsi A (rekomendasi):** pertahankan React 19 + Vite + Capacitor yang sudah jalan; tambahkan TypeScript untuk modul baru (engine bridge, sync, state) secara bertahap; jangan migrasi ke Ionic kecuali dibutuhkan. Trade-off: tidak memakai komponen Ionic, tetapi perubahan paling kecil dan risiko regresi UI rendah. Capacitor tidak mensyaratkan Ionic.
- **Opsi B:** tulis ulang UI mobile ke Ionic React + TypeScript. Trade-off: konsisten dengan permintaan awal dan komponen mobile siap pakai, tetapi effort dan risiko lebih besar, serta tidak ada jaminan lebih baik daripada Opsi A untuk kebutuhan native.
- **Opsi C:** bangun aplikasi terminal native baru terpisah dari aplikasi web/APK yang ada. Trade-off: isolasi risiko tertinggi, tetapi duplikasi UI/admin dan biaya maintenance paling besar.

**Usulan:** Opsi A. Keputusan final ada di Anda. Terlepas dari opsi, seluruh pipeline biometrik tidak boleh di WebView lagi.

### 3.2 Backend
- **Opsi A:** bangun layanan baru **CodeIgniter 4 + MySQL 8** berdampingan dengan Express (Express dibekukan); migrasikan endpoint dan data secara bertahap; API lama tetap melayani versi lama selama transisi. Trade-off: sementara ada dua layanan, butuh sinkronisasi data/feature flag, tetapi rollback mudah.
- **Opsi B:** tulis langsung CI4 + MySQL lalu ganti Express sekaligus; migrasi data satu kali. Trade-off: lebih bersih sesudahnya, tetapi downtime/risiko lebih tinggi.

**Usulan:** Opsi A, backend CI4 dijalankan sebagai container/service baru; migrasi data direncanakan dengan backup dan feature flag. MySQL Community Server berlisensi GPLv2 — tidak didistribusikan bersama aplikasi; kepatuhan lisensi backend perlu dicek saat deploy.

### 3.3 Database migrasi (ringkas, tanpa eksekusi Phase 0)
- `users` → `employees` + metadata (tanpa password login karyawan).
- `face_descriptors` 128-d lama → **wajib enrollment ulang**; tidak ada konversi ke 512-d. Jangan hapus data lama tanpa persetujuan; simpan read-only/archive setelah cutover.
- `attendance.photo` → tidak lagi ditulis pada sistem baru; kebijakan pembersihan data lama menunggu persetujuan.
- `locations`, `settings` → schedule/device config.
- Tambah kolom idempotency (`event_uuid`), device registry, template versions, audit log.

## 4. Perangkat dan Lifecycle
Lihat detail di [MULTI-DEVICE-SYNC-DESIGN.md](./MULTI-DEVICE-SYNC-DESIGN.md). Ringkas: install → keypair Keystore + device_id → register pending → admin approve → konfigurasi + template download → periodic sync → revoke. Personal dan company device didukung; kiosk wajib hanya untuk device perusahaan yang ditandai kiosk mode. Offline device tetap berjalan sampai `offline_ttl_hours`; pencabutan offline tidak instan.

## 5. Strategi Distribusi Data
Full snapshot saat pertama; delta bertanda tangan untuk perubahan; tombstones untuk penghapusan; model compatibility dicek; tidak ada raw photo; apply atomik; anti-downgrade. Detail di dokumen sync.

## 6. Kebijakan Offline & Keamanan
- Event offline provisional sampai ack server; server-authoritative saat online; semua konflik disimpan dan direview.
- Enkripsi SQLCipher + Keystore; backup dieksklusi; audit log append-only.
- Batasan: passive PAD tidak foolproof; root device dapat mengekstrak template saat runtime; revocation offline tertunda; tidak ada jaminan klaim keamanan absolut. Lihat [SECURITY-PRIVACY-REVIEW.md](./SECURITY-PRIVACY-REVIEW.md).

## 7. Kebutuhan Hardware (usulan, perlu validasi benchmark)
- Android arm64-v8a (64-bit); minSdk 26 dipertahankan sementara karena aplikasi saat ini; ORT + CameraX harus diverifikasi pada minSdk tersebut.
- RAM minimal 2 GB (usulan); 4 GB direkomendasikan untuk pengalaman scanning stabil.
- Android 8.1+ (API 27) untuk NNAPI; Android 9+ direkomendasikan; NNAPI dideprekasi di Android 15 sehingga XNNPACK CPU tetap default.
- Kamera depan dengan dukungan CameraX; kualitas rendah tetap didukung tetapi akurasi harus diukur.
- Perangkat uji fisik minimal tiga kelas; detail di benchmark plan.

## 8. Known Limitations
1. Passive PAD tidak mencegah semua serangan replay/layar/masker; tanpa depth/IR risiko tetap ada.
2. Perangkat rooted/compromised dapat mengekstrak template saat runtime; enkripsi bukan jaminan.
3. Pencabutan perangkat offline tertunda hingga online atau TTL habis.
4. Pergantian model/template menyebabkan semua karyawan harus enroll ulang; tidak ada konversi template lama.
5. Admin dashboard belum punya login; semua endpoint saat ini terbuka (release blocker).
6. Backend target CI4/MySQL dan engine native belum ada di implementasi sekarang.
7. Ambang akurasi/PAD belum terkalibrasi dan belum ada hasil benchmark.
8. Tidak ada vector database; untuk 1.000 karyawan diandalkan matcher native teroptimasi — validitasnya harus dibuktikan benchmark (bukan asumsi).
9. Raw image attendance masih disimpan di implementasi lama; dihentikan pada sistem baru, pembersihan lama perlu persetujuan.

## 9. Keputusan yang Masih Perlu Persetujuan Anda
1. Pilihan UI: Opsi A React+TS bertahap, Opsi B Ionic React+TS, atau Opsi C app native baru.
2. Pilihan backend: CI4+MySQL berdampingan (A) atau penggantian langsung (B); dan apakah MySQL boleh berjalan di server Ubuntu yang sama (Docker) atau harus host terpisah.
3. Lisensi dan legal clearance bobot AuraFace + MiniFASNet (dan YuNet artifact checksum); siapa yang menandatangani klarifikasi.
4. Apakah produk komersial; bila ya, kandidat non-commercial (SCRFD, EdgeFace, SFace tanpa klarifikasi) dilarang.
5. Nilai `offline_ttl_hours` default dan perilaku antrean attendance pada perangkat revoked/TTL habis.
6. Desain login admin (wajib) dan kredensial awal.
7. Apakah foto attendance lama dan data biometrik lama boleh dihapus/diarsipkan setelah cutover; kebijakan consent karyawan.
8. Perangkat uji fisik yang tersedia (3 kelas) dan siapa pemilik dataset uji 500–1.000 karyawan.
9. Apakah kiosk mode diaktifkan untuk perangkat perusahaan tertentu dan siapa yang akan provisioning Device Owner.
10. Apakah NNAPI perlu diuji atau cukup XNNPACK CPU + fallback untuk rilis pertama.

## 10. Fase Berikutnya (belum dimulai)
**Fase 1 (setelah approval):** spike benchmark harness terpisah + verifikasi artifact/lisensi + protokol dataset; belum menyentuh aplikasi produksi. Fase 2+: plugin CameraX, engine biometrik native, SQLite+SQLCipher, sync backend CI4/MySQL, admin auth, migrasi bertahap.
