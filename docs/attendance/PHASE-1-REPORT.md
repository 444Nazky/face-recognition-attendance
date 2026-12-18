# Phase 1 Report — Benchmark Harness, Artifact/License Verification, and Roadmap

- Status: **Phase 1 selesai; menunggu persetujuan sebelum implementasi produksi (Phase 2).**
- Tanggal: 2026-12-18
- Batas lingkup dipatuhi: tidak ada perubahan pada `src/`, `server/`, `android/`, database, dashboard, maupun migrasi. Semua pekerjaan Phase 1 berada di `benchmarks/` dan `docs/attendance/`.
- Dokumen terkait: [Consent, Privacy & Retention](./CONSENT-PRIVACY-AND-RETENTION.md) · [Phase 0 Benchmark Plan](./PHASE-0-BENCHMARK-PLAN.md) · [Sync Design](./MULTI-DEVICE-SYNC-DESIGN.md) · [Security Review](./SECURITY-PRIVACY-REVIEW.md) · [ADR](./ARCHITECTURE-DECISION-RECORD.md)

## 1. Ringkasan

1. Harness benchmark Android Kotlin (CameraX + ONNX Runtime Android 1.32.0) dibuat dan **berhasil dibuild** (`assembleDebug`, APK 149 MB berisi 4 ABI ORT).
2. Empat artifact model berhasil diunduh/diverifikasi SHA-256; MiniFASNet `.pth` berhasil dikonversi ke ONNX dan diverifikasi ekuivalen numerik terhadap PyTorch (max diff < 2e-6 pada percobaan yang direkam).
3. Semua model lolos `onnx.checker` (IR 6, opset 11) dan dapat dimuat/dijalankan di **host ORT CPU** serta **ORT Android di emulator**.
4. **Tidak ada perangkat Android fisik yang terhubung** (`adb devices` kosong), sehingga seluruh metrik hardware fisik tetap `PENDING`. Hasil emulator dicatat terpisah dan **bukan** hasil hardware.
5. Lisensi: YuNet (MIT) paling jelas; AuraFace (Apache-2.0 dideklarasikan) perlu konfirmasi tertulis; MiniFASNet (Apache-2.0 dideklarasikan) belum ada jawaban atas permintaan klarifikasi bobot/training data (issue #146/#150 masih open per 2026-12-18) → status **legal hold** untuk rilis komersial.
6. Dokumen consent/privacy/retensi/offline TTL disusun; penerapan ke kode belum dilakukan.

## 2. Artifact yang Dibuat

| Path | Keterangan |
|---|---|
| `benchmarks/models/manifest.json` | Manifest artifact: URL, pinned commit, ukuran, SHA-256, lisensi, konversi |
| `benchmarks/tools/fetch_models.mjs` | Unduh + verifikasi SHA-256 artifact upstream dan `.pth` MiniFASNet |
| `benchmarks/tools/convert_minifas.py` | Konversi reproducible MiniFASNet V2/V1SE `.pth` → ONNX + cek numerik |
| `benchmarks/tools/minifas_net.py` | Salinan arsitektur MiniFASNet upstream (Apache-2.0) untuk konversi |
| `benchmarks/tools/host_compat.py` | Cek ONNX + benchmark latency sintetis host (bukan Android) |
| `benchmarks/android-biometric/` | Aplikasi harness Kotlin: synthetic model benchmark, matcher microbenchmark, CameraX+YuNet latency smoke |
| `benchmarks/android-biometric/scripts/push_models.sh` | Push model ke app private files via adb |
| `benchmarks/README.md` | Cara pakai & batasan harness |
| `docs/attendance/evidence/` | Lisensi resmi, README model card, hasil host, hasil smoke emulator |
| `docs/attendance/CONSENT-PRIVACY-AND-RETENTION.md` | Kebijakan consent, retensi, RBAC, offline expiration/revocation |

## 3. Verifikasi Artifact & SHA-256

Semua hash dihitung ulang dari file yang diunduh pada 2026-12-18.

| Artifact | Sumber (pinned) | Ukuran | SHA-256 | Status |
|---|---|---|---|---|
| `face_detection_yunet_2023mar.onnx` | `opencv/opencv_zoo` path commit `f12e1279…` | 232.589 B | `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4` | Verifikasi lokal OK |
| `glintr100.onnx` (AuraFace-v1) | `fal/AuraFace-v1` HF commit `af6d057c…` | 260.694.151 B | `a7933ea5330113b01c9b60351d8f4c33003f145d8470ac5f0e52ee2effe25c60` | Verifikasi lokal OK |
| `2.7_80x80_MiniFASNetV2.pth` | `minivision-ai/Silent-Face-Anti-Spoofing` `b6d5f04a…` | 1.849.453 B | `a5eb02e1843f19b5386b953cc4c9f011c3f985d0ee2bb9819eea9a142099bec0` | Verifikasi lokal OK |
| `4_0_0_80x80_MiniFASNetV1SE.pth` | repo yang sama `b6d5f04a…` | 1.856.130 B | `84ee1d37d96894d5e82de5a57df044ef80a58be2b218b5ed7cdfd875ec2f5990` | Verifikasi lokal OK |
| `2.7_80x80_MiniFASNetV2.onnx` | Konversi lokal (torch 2.16.0+cpu, opset 11) | 1.743.495 B | `d5a5b12845df336baceed7f5a2dd65b042cc2681b586a64be187b49822511587` | Numeric diff 7.15e-7 vs torch |
| `4_0_0_80x80_MiniFASNetV1SE.onnx` | Konversi lokal | 1.742.663 B | `a13cbd87f2b8c7ccdcd106a0fbc642b6960dbc2d487b030f31e3d80860c8b521` | Numeric diff 6.93e-7 vs torch |

Catatan: ONNX MiniFASNet adalah artifact turunan lokal, bukan rilis resmi upstream. Checksum upstream `.pth` tetap diverifikasi.

## 4. Bukti Lisensi & Status Komersial

File lisensi yang diunduh disimpan di `docs/attendance/evidence/`.

| Model | Bukti | Kesimpulan saat ini |
|---|---|---|
| **YuNet** | `models/face_detection_yunet/LICENSE` + README: "All files in this directory are licensed under MIT License"; LICENSE disimpan (`yunet-LICENSE-MIT.txt`). Repo Zoo Apache-2.0; folder model MIT. | **MIT jelas untuk kode & bobot artifact.** Tetap pin SHA-256 dan sertakan notice MIT saat distribusi. Kandidat deteksi disetujui untuk benchmark/lanjut. |
| **AuraFace-v1** | `LICENSE.md` (Apache-2.0) + README model card: Apache-2.0 dan dilatih pada data komersial/publik untuk penggunaan komersial; disimpan (`auraface-LICENSE-Apache-2.0.md`, `auraface-README-model-card.md`). | Deklarasi Apache-2.0 kuat; **konfirmasi tertulis pemegang hak masih disarankan sebelum rilis komersial** (ada diskusi komunitas yang meminta konfirmasi). Bukan blocker benchmark internal. |
| **MiniFASNet** | Repo Apache-2.0 (`minifas-LICENSE-Apache-2.0.txt`); README menyatakan model open-source. Issue publik #146 (0 komentar) dan #150 (1 komentar permintaan, belum ada jawaban maintainer) per 2026-12-18. | **Legal hold untuk rilis komersial**: perlu jawaban tertulis izin bobot/training data. Boleh dipakai untuk benchmark internal, belum boleh dipakai rilis komersial. |
| **SFace** (tidak dipakai) | Apache-2.0 dideklarasikan tetapi issue #313/#318 masih open dan mempertanyakan provenance data latih. | Tidak dipilih; jangan rilis tanpa klarifikasi. |
| **SCRFD / InsightFace** | InsightFace `server/LICENSING.md`: model package non-commercial academic research; commercial perlu izin. | Non-komersial; dilarang untuk produk komersial. |
| **EdgeFace** | Model card `Idiap/EdgeFace-*`: CC BY-NC-SA 4.0. | Non-komersial; dilarang untuk produk komersial. |

## 5. Hasil Kompatibilitas & Benchmark

### 5.1 Fakta graph ONNX (verified)

| Model | Input (name, shape, dtype) | Output | Opset / IR | Catatan |
|---|---|---|---|---|
| YuNet 2023mar | `input`, `[1,3,640,640]`, float32 | 12 tensor (cls/obj/bbox/kps untuk stride 8/16/32) | 11 / 6 | Fixed input shape; decode & preprocessing resmi belum diimplementasikan di harness |
| AuraFace glintr100 | `data`, `[None,3,112,112]`, float32 | `1333`, `[1,512]`, float32 | 11 / 6 | Berat: 249 MiB ONNX |
| MiniFASNetV2 | `input`, `[1,3,80,80]`, float32 | `logits`, `[1,3]`, float32 | 11 / 6 | Konversi lokal, diff < 1e-6 |
| MiniFASNetV1SE | `input`, `[1,3,80,80]`, float32 | `logits`, `[1,3]`, float32 | 11 / 6 | Konversi lokal, diff < 1e-6 |

Semua lolos `onnx.checker.check_model` dan dapat dimuat `onnxruntime 1.32.0` CPU.

### 5.2 Host x86_64 CPU (hanya cek kompatibilitas; BUKAN hardware Android)

Host: Intel i7-13650HX, Linux x86_64, Python 3.14.10, ORT 1.32.0 CPU EP. Tabel diambil dari `evidence/phase1-host-ort-results.json`.

| Model | Session init (ms) | Synthetic latency p50 / p95 (ms) |
|---|---|---|
| YuNet | 8.69 | 2.42 / 2.51 |
| AuraFace | 220.61 | 42.09 / 42.69 |
| MiniFASNetV2 | 6.47 | 1.68 / 1.76 |
| MiniFASNetV1SE | 8.07 | 1.92 / 2.00 |

### 5.3 Emulator Android (smoke compatibility saja; BUKAN hardware)

Perangkat: AVD `Pixel_API_34`, Android 14 API 34, `sdk_gphone64_x86_64`, virtual 4 vCPU, RAM total 2474 MB, max heap 192 MB. Dianggap valid hanya untuk membuktikan library ORT Android 1.32.0, JNI, dan CameraX analyzer berjalan. Data mentah: `evidence/phase1-emulator-smoke-result.json`.

| Model | Status | Session init (ms) | Synthetic p50 / p95 (ms) | Delta PSS (KB) |
|---|---|---|---|---|
| YuNet | OK | 17.0 | 3.76 / 3.90 | 56.532 |
| AuraFace | OK | 1.001,9 | 76.84 / 164.41 | 288.090 |
| MiniFASNetV2 | OK | 16.0 | 1.08 / 2.05 | 8.440 |
| MiniFASNetV1SE | OK | 15.0 | 1.07 / 1.63 | 7.174 |

- Matcher sintetis 1.000 karyawan × 3 template × 512-d (compute-only): p50 3.25 ms, p95 3.26 ms di emulator.
- CameraX analyzer smoke: 9 frame diproses (RGBA→NCHW resize + YuNet forward), file hasil tersimpan. Frame pertama ORT ~1075 ms lalu ~1034 ms pada CPU emulator software; angka ini tidak mewakili ponsel nyata dan tidak dipakai sebagai gate performa.
- APK harness debug 149 MB; merged native lib ORT per ABI: arm64-v8a 36,3 MB, armeabi-v7a 25,8 MB, x86 43,3 MB, x86_64 45,0 MB. Ini menunjukkan perlunya ABI split / arm64-only untuk rilis (keputusan menunggu approval).

### 5.4 Hardware fisik — PENDING

Tidak ada perangkat fisik terhubung selama Phase 1. **Semua metrik berikut tetap `PENDING` dan tidak diisi estimasi:**

Inisialisasi model di ponsel, latency deteksi/embedding/PAD/total pipeline p50/p95, FPS, peak/steady RAM di 3 kelas perangkat, termal & baterai, ukuran APK rilis + model, akurasi 1:N (FAR/FRR/ROC/DET), APCER/BPCER/ACER, scrape/false reject pada low-light/jarak/sudut, reliabilitas sync offline.

### 5.5 Temuan preprocessing

- Bentuk input dan dtype keempat model sudah terverifikasi; model dapat dieksekusi tanpa operator khusus ORT `cpu`.
- **Belum** ada validasi preprocessing terhadap implementasi referensi resmi dengan citra nyata:
  - YuNet: input 640×640 fixed; decode 12 output tensor (grid stride 8/16/32, anchor, NMS) belum diimplementasikan; harness hanya menjalankan forward dengan resize nearest-neighbor BGR sementara.
  - AuraFace: perlu crop + alignment 5-point + normalisasi/warna yang tepat sesuai referensi ArcFace/InsightFace; embedding output 512-d harus dinormalisasi sebelum cosine similarity; belum divalidasi.
  - MiniFASNet: perlu crop wajah dengan scale patch yang benar (2.7 untuk V2; 4.0_0_0 untuk V1SE) dan preprocessing `ToTensor`/warna yang sesuai; belum diimplementasikan di harness.
- Semua ini menjadi deliverable Fase 2 sebelum klaim akurasi.

## 6. Batasan Teknis (jujur, sebelum Fase 2)

1. **AuraFace berat**: 249 MiB file ONNX, input 112×112, ResNet100; di emulator butuh ~1 detik init dan delta PSS ~288 MB. Risiko besar untuk perangkat low-end/RAM 2–3 GB; wajib diukur di perangkat fisik dan dipertimbangkan kuantisasi/alternatif sebelum produksi.
2. **Passive PAD belum tervalidasi**: MiniFASNet baru berhasil dikonversi/dijalankan; belum ada angka APCER/BPCER dan lisensi komersialnya masih open issue.
3. **Tidak ada perangkat fisik**: benchmark belum bisa menghasilkan angka untuk gate keputusan rilis.
4. **Harness belum lengkap untuk akurasi**: belum alignment, belum decode YuNet, belum tracking multi-frame PAD, belum state machine; harness sengaja hanya mengukur inference & smoke CameraX/ORT.
5. **Emulator bukan pengganti hardware**: angka emulator tidak boleh dipakai untuk klaim performa.
6. **Ukuran APK**: harness debug berisi semua ABI ORT; rilis produksi harus memakai split ABI.
7. **Belum ada data biometrik nyata**: consent/privacy workflow belum diterapkan di kode; belum boleh enrollment nyata sampai dokumen kebijakan disetujui.
8. **Kamera**: `setTargetResolution` deprecated di CameraX 1.5.3 (warning build), akan diganti `ResolutionSelector` saat implementasi produksi.

## 7. Roadmap Implementasi yang Diusulkan (Menunggu Approval)

### 7.1 Android Mobile Attendance Terminal

| Fase | Deliverable | Exit criteria |
|---|---|---|
| **Phase 2A — Engine native** | Plugin Kotlin `BiometricTerminalPlugin`; CameraX ImageAnalysis dengan `ResolutionSelector`; preprocessing + decode YuNet; alignment 5-point; preprocessing resmi AuraFace; preprocessing MiniFASNet multi-scale; PAD agregasi multi-frame; embedding & matcher 1:N dengan top-2 margin | Unit test preprocessing; numeric match dengan referensi Python pada fixture gambar uji; smoke CameraX di perangkat fisik |
| **Phase 2B — Local storage & keamanan** | SQLite + SQLCipher; DEK dibungkus Android Keystore; skema employees/templates/schedules/attendance/sync_queue/device_config/model_registry; backup dimatikan; no raw image | Uji enkripsi at-rest, wipe key, restore behavior; instrumentation test di beberapa API level |
| **Phase 2C — Offline attendance engine** | State machine deterministik: check-in/out, shift overnight, grace, duplicate, unknown, ambiguity; event UUID; provisional flags; WorkManager sync queue; offline TTL + lock/wipe | Semua skenario state machine lulus unit test; uji 100 siklus offline/online; tidak ada kehilangan event |
| **Phase 3 — Integrasi backend** | Koneksi CI4/MySQL untuk device auth, signed request, manifest/delta package, upload batch idempotent, ack, conflict resolution, audit | Uji kontrak API skema; replay ditolak; duplikat batch idempotent; konflik tercatat |

### 7.2 Web Admin Dashboard (Supervised Face Enrollment)

| Fase | Deliverable | Exit criteria |
|---|---|---|
| **Phase 2D — Auth & RBAC** | Login admin wajib (email dari client), hash password kuat, rate limit, session HTTPS, role Super Admin/Operator Enrollment/Auditor/DPO sesuai dokumen consent; audit log akses | Tidak ada endpoint admin tanpa autentikasi; test RBAC & audit; kredensial awal tidak tersimpan plaintext |
| **Phase 3B — Supervised enrollment** | Halaman enrollment terkontrol: verifikasi identitas, consent record versioned, kamera in-app HTTPS, multi-pose (depan/kiri/kanan), quality validation, review operator, template versioning, tombol revoke/delete; tanpa menyimpan foto mentah default | Uji alur consent→capture→approve→template; template tersimpan & teraudit; tidak ada raw image tersimpan; semua role sesuai matriks |
| **Phase 3C — Device management & distribution** | Daftar device pending/approved/revoked, approval/reject admin, tampilan package version, generate delta bertanda tangan Ed25519, status sync & conflict review, dashboard provisional vs accepted | Uji approve/revoke end-to-end dengan >1 device; konfirmasi perangkat revoked ditolak server; template terkirim ke semua device approved |
| **Phase 4 — Attendance monitoring & policies** | Halaman kehadiran membaca data server akurat (tanpa fake data), filter/konflik review, konfigurasi `offline_ttl_hours`, grace/jadwal, audit viewer | Semua angka dashboard cocok dengan query MySQL; uji multi-device conflict review |

### 7.3 Gate Rilis & Validasi

| Fase | Deliverable | Exit criteria |
|---|---|---|
| **Phase 5 — Kalibrasi & evaluasi biometric** | Dataset karyawan ber-consent; pengujian 3 kelas hardware fisik; kalibrasi threshold dari ROC/DET; evaluasi PAD APCER/BPCER dengan serangan cetak/layar/video; benchmark low-light/jarak/sudut | Laporan benchmark terisi data aktual; threshold disetujui; keputusan PAD (open-source berlisensi vs komersial) |
| **Phase 6 — Pilot & rollout** | Pilot terbatas, monitoring sync/konflik/PAD, rollback plan, pelatihan operator, dekomisioning `attendance.photo` lama setelah approval | Pilot lolos; backup/restore teruji; kebijakan privasi & retensi berjalan; persetujuan rilis final |

## 8. Keputusan yang Perlu Persetujuan Sebelum Phase 2

1. Setujui hasil Phase 1 dan pilih model final (YuNet + AuraFace + MiniFASNet bersyarat) atau minta evaluasi kandidat alternatif.
2. Setujui dokumen consent/privacy/retensi (`CONSENT-PRIVACY-AND-RETENTION.md`), termasuk angka retensi dan default `offline_ttl_hours` (usulan 72 jam).
3. Putuskan lisensi MiniFASNet: tunggu klarifikasi maintainer, ganti PAD komersial, atau izinkan benchmark internal sambil menunggu.
4. Setujui kebijakan ekspor template (default tidak ada; dual-control untuk migrasi).
5. Sediakan minimal 3 perangkat Android fisik untuk benchmark aktual; tanpa ini gate performa/akurasi tidak dapat ditutup.
6. Setujui urutan Phase 2 (engine native + admin auth/consent dulu, backend CI4/MySQL paralel) dan batasan bahwa data biometrik nyata belum boleh dipakai sebelum consent workflow diimplementasikan.
7. Putuskan apakah produksi cukup arm64-v8a atau perlu armeabi-v7a (berdampak ukuran APK dan performa AuraFace).
