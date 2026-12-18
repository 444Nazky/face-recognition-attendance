# Phase 2 Review & Custom FaceAPI Integration Assessment

- Status: **REVIEW / INSPECTION ONLY** — tidak ada perubahan source code, skema, dependency, atau deployment.
- Tanggal: 2026-12-18
- Lingkup: verifikasi implementasi Phase 2 yang belum di-commit + audit repo kustom `444Nazky/face-api`.
- Aturan klasifikasi: **VERIFIED** (diperiksa langsung di kode/uji), **PARTIALLY VERIFIED** (sebagian kode/uji/emulator saja), **NOT VERIFIED** (diklaim tapi belum ada bukti), **BLOCKED** (tidak bisa dilanjutkan karena lisensi/akses/hardware).
- Catatan bukti: emulator **bukan** perangkat fisik; semua klaim berbasis emulator/unit test tidak boleh dianggap production-ready.

## 1. Metode Review

- Membaca 8 dokumen Phase 2 yang ditugaskan (report, architecture, API contracts, native plugin, enrollment, device lifecycle, security, consent).
- Inspeksi file implementasi aktual (Android Kotlin, Express phase2, CI4 API, TS admin modules, tests).
- Menjalankan ulang suite test yang tidak mengubah source: `npm run test` (typecheck + vitest + node:test) dan `./gradlew :app:testDebugUnitTest`.
- Meng-clone `444Nazky/face-api` dan upstream `vladmandic/face-api` ke `/tmp` (read-only, bukan bagian repo), lalu membandingkan isi.
- Inspeksi graph ONNX model PAD dengan `onnx.checker` + `onnxruntime` (host x86_64 CPU; compatibility/latency host, **bukan** Android).

## 2. Git Status & Change Summary

**VERIFIED** (`git status`, `git log`, `git rev-parse`):

- Branch `main`, `HEAD = origin/main = 2c70e40` ("fix: hilangkan transform shake dari bingkai kamera scan mobile").
- Tidak ada commit/push/deploy selama review.
- 11 file tracked modified:
  - `.gitignore`, `android/app/build.gradle`, `android/.../MainActivity.java`, `package.json`, `package-lock.json`
  - `server/db.js`, `server/index.js`
  - `src/admin/AdminApp.jsx`, `src/admin/pages/EmployeesPage.jsx`, `src/admin/pages/SettingsPage.jsx`, `src/lib/office.js`
- Untracked (belum di-commit, **dipertahankan**):
  - `android/app/src/main/java/com/karyamas/absensi/terminal/`, `android/app/src/test/java/com/karyamas/`, `android/app/src/androidTest/java/com/karyamas/`
  - `server/phase2/`, `src/lib/ts/`, `src/admin/AdminLogin.jsx`, `EmployeeModal.jsx`, `EnrollmentModal.jsx`, `HistoryModal.jsx`, `pages/AuditPage.jsx`, `pages/DevicesPage.jsx`, `src/lib/face.d.ts`, `tsconfig.json`, `scripts/create-admin.mjs`, `tests/`, `backend-ci4/`, `docs/`, `benchmarks/`, `graphify-out/`, `release/`

Implikasi: seluruh Phase 2 masih berupa working-tree change; belum ada backup di remote. Review ini tidak mengubahnya.

## 3. Verifikasi Implementasi Phase 2

| Area / klaim dokumentasi | Bukti aktual | Klasifikasi |
|---|---|---|
| Capacitor plugin `BiometricTerminal` terdaftar dan punya method getStatus/startCamera/stopCamera/configureEndpoint/getDeviceIdentity/syncNow | `android/.../terminal/BiometricTerminalPlugin.kt`; `MainActivity.java` `registerPlugin(BiometricTerminalPlugin.class)`; `PluginContractTest` (2 test) lulus | **VERIFIED** (kontrak & kompilasi) |
| CameraX lifecycle + frame processing native | `TerminalCameraService.kt`, `CameraLifecycleController.kt`; bind `ImageAnalysis` front 640×480 RGBA `KEEP_ONLY_LATEST`; unit test transisi state lulus | **PARTIAL** — kode & kompilasi terverifikasi; runtime kamera aplikasi ini belum diuji di perangkat/emulator |
| SQLite + SQLCipher | `TerminalDatabase.kt`; `net.zetetic:sqlcipher-android:4.22.0`; `TerminalDatabaseInstrumentedTest` lulus `OK (1 test)` di emulator API 34 (header plaintext tidak ada, passphrase salah gagal) | **VERIFIED (emulator)**; perangkat fisik belum |
| Android Keystore key management | `SecureKeyManager.kt`: AES-256-GCM Keystore, StrongBox diminta lalu fallback; wrapped DEK di prefs; test instrumentation memvalidasi passphrase dapat di-unwrap | **PARTIAL** — perilaku emulator; StrongBox/TEE fisik belum diuji |
| Offline TTL: blokir event baru, preservasi pending/key/DB, safe sync/recovery, revalidasi, revocation terpisah | `OfflineTtlPolicy.kt`, `TerminalAttendanceService.kt`, `TerminalDatabase.kt` (`markOfflineTtlExpired` tanpa DELETE; `applyVerifiedDeviceRevocation` hapus template/employees saja); `OfflineTtlAndServiceTest` 5 test lulus; instrumentation memvalidasi TTL & revoke | **VERIFIED** (logika + emulator). Default 72h configurable (`settings` + registry). |
| Attendance state machine (shift, overnight, grace, duplicate, unknown) | `AttendanceStateMachine.kt`; `AttendanceStateMachineTest` 6 test lulus | **VERIFIED** (unit test sintetis) |
| UUID-based idempotent sync | `TerminalSyncManager.kt`, `TerminalDatabase.kt` event_uuid unique; `TerminalSyncManagerTest` 4 test lulus; backend idempotency test lulus | **VERIFIED** (logika/backend). Sync jaringan nyata belum diuji |
| WorkManager scheduling/retry | `SyncWorker.kt`, `TerminalSyncScheduler.kt` (unique periodic 15 menit + immediate, network constraint, `Result.retry()`); compile sukses | **PARTIAL** — belum ada eksekusi WorkManager nyata di perangkat |
| Admin authentication, session, CSRF, RBAC | `server/phase2/auth.js`, `rbac.js`; `tests/phase2/server.test.mjs` lulus (cookie HttpOnly/SameSite, CSRF 403, expiry, logout, role 403, legacy endpoint 401) | **VERIFIED** (backend). UI login hanya build/test unit, belum E2E browser |
| Employee & enrollment workflow | `server/phase2/adminRoutes.js`, `src/admin/EmployeeModal.jsx`, `EnrollmentModal.jsx`; backend test consent→capture→review→v2 lulus | **PARTIAL** — backend VERIFIED; alur kamera browser belum diuji end-to-end |
| Device registration, approval, revocation | `server/phase2/deviceRoutes.js`, `DevicesPage.jsx`; server test signed request/replay/approve/revoke lulus; CI4 smoke lulus | **VERIFIED** (backend). UI approve/revoke belum E2E browser |
| Express vs CI4 consistency | Parity endpoint utama ada (`backend-ci4/app/Config/Routes.php` vs `server/phase2/adminRoutes.js`); perbedaan nyata ditemukan (lihat §3.1) | **PARTIAL** |
| Template package signing & verification | `server/phase2/packageService.js` (Node Ed25519), `backend-ci4/app/Libraries/PackageService.php` (PHP OpenSSL Ed25519); test Node & CI4 smoke memverifikasi signature | **PARTIAL** — server VERIFIED; verifikasi di Android baru interface `TemplatePackageSyncClient`, belum implementasi |

### 3.1 Discrepancy yang Ditemukan

1. **`src/admin/FaceEnrollCapture.jsx` menjadi dead code.** AdminApp sekarang memakai `EnrollmentModal.jsx`; tidak ada import tersisa ke `FaceEnrollCapture.jsx` (**VERIFIED** via grep). File tidak dihapus (sesuai aturan), tetapi dokumentasi tidak menyebut status ini.
2. **CI4 tidak punya route `locations`/`geofence`**, sedangkan Express punya (`/api/admin/locations`, `/api/admin/geofence`). `SitesPage.jsx` via `src/lib/office.js` akan gagal bila dashboard diarahkan ke CI4. API-CONTRACTS menandainya "Express compatibility", tetapi parity fungsional dashboard belum ada (**VERIFIED**).
3. **CI4 belum punya rate limit login**; Express punya in-memory (5 percobaan/10 menit). Ini tercatat sebagai known limitation, konsisten dengan dokumen.
4. **Bentuk respons employee berbeda**: Express menyertakan `username`/`role` legacy; CI4 tidak. Kontrak hanya sebagian identik; mobile legacy memakai Express.
5. **`GET /api/admin/settings` di CI4 hanya butuh autentikasi** (guard tanpa permission), Express memakai `requireAdmin`; keduanya setara untuk sesi valid, tetapi aturan permission tidak identik.
6. **Klaim "no raw image" perlu nuansa**: alur baru tidak menyimpan gambar, tetapi kolom legacy `attendance.photo` masih ada di Express SQLite (sengaja dipertahankan) dan dashboard lama masih bisa menampilkannya. MySQL/terminal database tidak menyimpan foto.
7. **Dokumentasi "template package terverifikasi di Android" tidak ada**: NATIVE-PLUGIN menyebut interface; implementasi verifier belum ditulis. Ini dinyatakan sebagai gap, bukan overclaim.
8. Dokumentasi Phase 2 mengklaim 30 unit test Android; recount test suite saat review: 1 existing + 6 + 5 + 5 + 7 + 2 + 4 = **30** (**VERIFIED**).
9. `package.json` version tetap `0.1.48` meskipun HEAD sekarang dua commit setelah `fc6e779` (dua fix kamera mobile tanpa bump versi). Bukan masalah fungsional, tetapi status versi/rilis tidak sinkron dengan jumlah commit.

### 3.2 Hasil Re-run Test (review ini)

| Suite | Perintah | Hasil |
|---|---|---|
| Typecheck + vitest + node:test | `npm run test` | rc=0; vitest 8/8; node:test 7/7 |
| Android JVM unit test | `cd android && ./gradlew :app:testDebugUnitTest --no-daemon` | BUILD SUCCESSFUL; 30/30 test, 0 failure |
| Instrumented SQLCipher | dijalankan pada sesi Phase 2 sebelumnya (emulator API 34) | `OK (1 test)`; tidak diulang dalam review ini (emulator dimatikan) |
| CI4 smoke E2E | dijalankan pada sesi Phase 2 sebelumnya (MariaDB lokal) | lulus (`ok:true`, Ed25519 verified) |

## 4. Fitur yang Terkonfirmasi Selesai

- **Android**: plugin Capacitor, CameraX foundation, adapter deteksi/embedding/PAD, registry model dengan flag production OFF, matcher 1:N top-2+margin, state machine, SQLCipher+Keystore, TTL policy koreksi, revocation terpisah, sync queue idempotent, WorkManager foundation, unit test 30 lulus.
- **Admin**: login/session/CSRF client, RBAC menu, employee CRUD & status, history consent/template, supervised enrollment UI, devices approve/revoke, TTL setting, audit page, build & typecheck lulus.
- **Backend Express**: auth/RBAC/audit, enrollment/template versioning, device signed auth + nonce replay, signed package, batch idempotent + konflik tersimpan.
- **Backend CI4**: skema MySQL, controller parity utama, Ed25519 package, smoke E2E lulus.
- **Dokumentasi**: arsitektur, kontrak API, plugin, enrollment, lifecycle, security, consent/retensi, setup dev.

## 5. Fitur Incomplete / Partially Implemented

1. Verifikasi signature package di Android (interface saja; belum ada pull/apply nyata).
2. Integrasi UI scan mobile ke plugin native; attendance otomatis end-to-end belum aktif. Layar mobile existing masih memakai TF.js WebView.
3. Kiosk mode / Device Owner provisioning (opsional) belum ada.
4. Rate limiting CI4, mTLS/attestation, TLS produksi belum ada.
5. Endpoint legacy Express `/api/sync` dan `POST /api/attendance` masih unauthenticated untuk APK lama.
6. ABI split/optimasi APK rilis belum.
7. Test UI browser (kamera enrollment) belum otomatis.
8. `FaceEnrollCapture.jsx` dead code; CI4 belum melayani Sites/geofence.
9. Kalibrasi threshold dan validasi PAD/akurasi belum ada.

## 6. Custom FaceAPI Technical Assessment

Repo: `https://github.com/444Nazky/face-api`, commit `d9feeb4` ("demo: stabilize anti-spoof verdicts"), 60 MB working tree. Clone read-only di `/tmp/faceapi-audit` (sementara, bukan bagian repo).

### 6.1 Identitas repo

**VERIFIED**: repo ini adalah **fork langsung `@vladmandic/face-api` v1.7.15** (MIT, Copyright Vladimir Mandic). Perbandingan `diff -rq` terhadap upstream `vladmandic/face-api` menunjukkan perbedaan **hanya** pada:
- `demo/webcam.html` dan `demo/webcam.js`,
- `demo/ort/` (distribusi onnxruntime-web: `ort.min.js`, `ort-wasm-simd-threaded.mjs/.wasm`),
- `model/antispoof/AntiSpoofing_bin_1.5_128.onnx`.

`package.json` masih bernama `@vladmandic/face-api` versi 1.7.15; seluruh model face-api (`tiny_face_detector`, `ssd_mobilenetv1`, `face_landmark_68`, `face_recognition`) identik byte-per-byte dengan upstream (SHA-256 dibandingkan).

### 6.2 Face Detection

| Aspek | Temuan | Klasifikasi |
|---|---|---|
| Arsitektur | TensorFlow.js. Demo webcam memakai **SSD MobileNetV1** (`demo/webcam.js:343`, `detectAllFaces(..., optionsSSDMobileNet)`); aplikasi Absensi kita memakai **tinyFaceDetector** (`src/lib/face.js`). | **VERIFIED** |
| Model file | `model/tiny_face_detector_model.bin` 193.321 B; `model/ssd_mobilenetv1_model.bin` 5.616.957 B; manifest TFJS tersedia. | **VERIFIED** |
| Input/output shape | Didefinisikan graph TFJS; tiny deteksi pada input 320 di aplikasi kita (`TinyFaceDetectorOptions({inputSize:320})`), SSD memakai input model-defined di manifest (512 default face-api). Output bounding box + score. | **PARTIAL** (shape input aplikasi VERIFIED; output decoding internal library) |
| Akurasi & ukuran wajah yang didukung | Tidak ada evaluasi di repo kustom; tidak ada dataset uji. Klaim akurasi tidak dapat disimpulkan dari kode. | **NOT VERIFIED** |
| Preprocessing / decoding | Ditangani library face-api upstream (canvas resize, padding, anchor decoding); tidak dimodifikasi fork. | **PARTIAL** |
| Landmark & alignment | `face_landmark_68_model.bin` tersedia (356.840 B) dan `withFaceLandmarks()` upstream; alignment 5-point tersedia via `computeFaceDescriptor` di library. | **VERIFIED** (modul ada) |
| Browser/WebView compatibility | Didesain untuk browser/WebView; demo berjalan via HTTP; tidak ada uji di WebView Android kustom. | **PARTIAL** |
| Performance Android | Tidak ada pengukuran TF.js di perangkat Android. Estimasi tidak boleh diisi tanpa data. | **NOT VERIFIED** |

### 6.3 Face Recognition

**VERIFIED**: fork masih berisi modul upstream `src/faceRecognitionNet/`, `src/globalApi/FaceMatcher.ts`, `ComputeFaceDescriptorsTasks.ts`, dan bobot 128-d `face_recognition_model.bin` (6.444.032 B, identik upstream). **Tidak ada model recognition baru, training ulang, atau fine-tuning** di fork ini (`diff` hanya demo/antispoof).

Nuansa terhadap pernyataan "No completed face recognition or employee matching implementation yet": di repo kustom ini modul recognition upstream ada, tetapi tidak ada integrasi 1:N employee terminal yang baru. Di aplikasi Absensi kita, enrollment admin sudah memakai 128-d face-api eksperimental; terminal native memakai adapter ArcFace ONNX. Untuk 500–1.000 karyawan, 128-d dlib-style adalah kandidat lemah dan tetap perlu diganti model 512-d berlisensi (lihat §9).

### 6.4 Passive Anti-Spoofing (PAD)

| Aspek | Temuan | Klasifikasi |
|---|---|---|
| Implementasi | **Hanya di demo web** (`demo/webcam.js`), bukan kelas/library API. Memakai `onnxruntime-web` WASM, bukan native Android. | **VERIFIED** |
| File model | `model/antispoof/AntiSpoofing_bin_1.5_128.onnx`, **1.896.015 B**, SHA-256 `a6c0553fab996a56962baeb0a49013a03c32b866999f6aea76936b6833929bda` | **VERIFIED** |
| ONNX graph | IR 4, **opset 9**, producer PyTorch 1.11.0; input `input` `[1,3,128,128]` float32; output `output` `[1,2]` float32; output akhir adalah **MatMul tanpa softmax** (logits). | **VERIFIED** |
| Provenance | Dinyatakan di demo: "ported from https://github.com/hairymax/Face-AntiSpoofing". Repo tersebut adalah proyek Lanit-Tercom 2022, arsitektur mengikuti Silent-Face-Anti-Spoofing, dilatih pada **CelebA-Spoof** (`--bbox_inc 1.5 --size 128` sesuai nama file). Repo hairymax **tidak memiliki file lisensi**; tidak ada catatan konversi ONNX resmi di fork. | **VERIFIED (asal-usul), NOT VERIFIED (kesetaraan bobot dengan upstream)** |
| Preprocessing demo | Square crop `max(w,h) * inc` dengan `inc ∈ {1.3, 1.7}`, area luar hitam, resize aspect-preserving ke 128×128 dengan padding hitam, CHW float32 = RGB/255 (tanpa mean/std). | **VERIFIED** (kode) |
| Output interpretation | Demo mengasumsikan logit index 0 = "real" (`// [real, fake] logits`, `pReal = e0/(e0+e1)`). Urutan kelas **tidak didokumentasikan** oleh produsen model. Pada input noise acak output `[-5.28, +5.28]`. | **NOT VERIFIED** (asumsi label) |
| Kalibrasi skor | Threshold smoothed 0.5 real / 0.45 fake (hysteresis), tanpa kalibrasi dataset. | **NOT VERIFIED** |
| Temporal multi-frame | Ada di demo: EMA α=0.35 per tracker, hysteresis, minimal 3 sampel, tracker TTL 1500 ms, maks 2 pemeriksaan/frame, min wajah 48 px. **Tidak ada** di library API. | **VERIFIED (demo-level only)** |
| Attack types diuji | Tidak ada bukti pengujian cetak/layar/video di repo; tidak ada dataset atau laporan APCER/BPCER. Publikasi hairymax melaporkan akurasi test CelebA-Spoof 0.9292 (AUC 0.9869) untuk binary, tetapi itu bukan pengujian pada perangkat/kondisi Anda. | **NOT VERIFIED** untuk sistem kita |
| Latency host (bukan Android) | ORT 1.32.0 CPU x86_64 i7-13650HX: session init **30,46 ms**, inference p50 **6,32 ms**, p95 **16,36 ms** untuk input 128×128 (synthetic). | **VERIFIED (host)**, Android `PENDING` |
| Lisensi bobot | Repo hairymax **tanpa lisensi** (default all-rights-reserved); model dilatih dari **CelebA-Spoof** yang menyatakan "non-commercial research purposes only" dan melarang mengeksploitasi komersial "any portion of the images and any portion of derived data". | **BLOCKED** untuk penggunaan komersial |
| Kemungkinan false accept/reject | Tidak diketahui tanpa evaluasi; model biner CelebA-Spoof rentan domain shift kamera/lighting; ensemble crop tidak mengatasi replay berkualitas. | **NOT VERIFIED** |

Pernyataan penting: model ini **mendeteksi beberapa contoh spoof** bukan berarti andal. Tidak ada bukti APCER/BPCER pada kondisi nyata, dan label kelas belum diverifikasi.

## 7. Perbandingan dengan Model Phase 2

### 7.1 Face detection: YuNet vs custom TF.js detector

| Kriteria | YuNet (Phase 2) | Custom TF.js (tiny / SSD) | Klasifikasi |
|---|---|---|---|
| Model size | 232.589 B ONNX | tiny 193.321 B; SSD 5.616.957 B (+manifest) | **VERIFIED** |
| Runtime | ONNX Runtime native (XNNPACK/CPU) | TensorFlow.js di WebView | **VERIFIED** |
| Preprocessing | BGR 0..255, input 640×640 fixed, decode 12 tensor | Library TFJS; demo SSD | **PARTIAL** |
| Landmark / alignment | 5 landmark dari output YuNet | 68 landmark terpisah (model tambahan) | **VERIFIED** |
| Accuracy evidence | Tidak ada evaluasi dataset nyata di sistem kita (WIDER Face publik hanya referensi upstream) | Tidak ada evaluasi di fork | **NOT VERIFIED (keduanya)** |
| Android latency | `PENDING` (perangkat fisik) | `PENDING` | **NOT VERIFIED** |
| Integration dengan pipeline native | Sudah `FaceDetectorAdapter` | Harus lewat WebView/JS atau konversi model | **VERIFIED** (kesulitan integrasi) |
| Licensing weights | MIT folder model | Model weights upstream `justadudewhohacks/face-api.js-models` **tanpa lisensi** | **BLOCKED/uncertain** untuk rilis komersial |

### 7.2 Passive PAD: MiniFASNet vs custom ONNX PAD

| Kriteria | MiniFASNet (Phase 2) | Custom AntiSpoofing ONNX | Klasifikasi |
|---|---|---|---|
| Ukuran | 1.743.495 B (V2), 1.742.663 B (V1SE) | 1.896.015 B | **VERIFIED** |
| Input | `[1,3,80,80]` | `[1,3,128,128]` | **VERIFIED** |
| Output | `[1,3]` logits | `[1,2]` logits | **VERIFIED** |
| Arsitektur | MiniFASNet (Silent-Face family) | CNN MiniFASNet-like dari proyek hairymax | **PARTIAL** (provenance menyebut arsitektur sama; graph tidak diidentifikasi nama) |
| Temporal aggregation | Belum di pipeline; `PassivePadAggregator` disiapkan | Ada di demo (EMA/hysteresis), bukan API | **PARTIAL** |
| Lisensi bobot | Apache-2.0 declared, clearance komersial open issue #146/#150 → legal hold | Tanpa lisensi + CelebA-Spoof non-commercial → **lebih buruk** | **BLOCKED** |
| APCER/BPCER | Tidak ada | Tidak ada | **NOT VERIFIED** |
| Android latency | `PENDING` | `PENDING` (host 6,32 ms p50) | **NOT VERIFIED** |

### 7.3 Face recognition

| Kriteria | ArcFace adapter (Phase 2) | Custom FaceAPI |
|---|---|---|
| Status | `ArcFaceOnnxEmbedder` ada dengan model registry; default AuraFace eksperimental | Modul 128-d upstream ada; tidak ada model recognition baru |
| Dimensi | 512-d (AuraFace) | 128-d |
| Lisensi | AuraFace Apache-2.0 declared, konfirmasi tertulis disarankan | Bobot face-api tanpa lisensi eksplisit |
| 1:N 500–1.000 | Perlu validasi/threshold | Belum ada implementasi terminal |

## 8. Licensing & Provenance Findings

| Komponen | Lisensi | Status untuk komersial |
|---|---|---|
| FaceAPI code (fork) | MIT (Vladimir Mandic) | **OK** dengan notice |
| Face-api model weights | Repo `justadudewhohacks/face-api.js-models` **tanpa lisensi** | **Tidak jelas / risiko tinggi** |
| Anti-spoof ONNX | Repo asal hairymax **tanpa lisensi** | **BLOCKED** |
| Anti-spoof training data | CelebA-Spoof: non-commercial research only, derived data dilarang dieksploitasi komersial | **BLOCKED** |
| onnxruntime-web (demo/ort) | MIT (ONNX Runtime) | OK dengan notice |
| YuNet weights | MIT | OK dengan notice + checksum |
| MiniFASNet weights | Apache-2.0 declared, clearance belum ada | Legal hold |
| AuraFace | Apache-2.0 declared | Bersyarat konfirmasi tertulis |

Kesimpulan lisensi: **custom PAD tidak boleh dipakai di produk komersial** tanpa izin tertulis dari pemegang hak model dan kejelasan penggunaan turunan CelebA-Spoof. Bobot detektor/recognition face-api juga tidak punya lisensi eksplisit; wajib klarifikasi sebelum distribusi.

## 9. Rekomendasi Arsitektur Integrasi

Rekomendasi (belum diimplementasikan; menunggu approval):

1. **Pertahankan YuNet sebagai detector terminal native (default).** Custom TF.js detector tidak direkomendasikan menggantikan YuNet di pipeline terminal karena (a) TF.js harus berjalan di WebView sehingga frame kamera perlu menyeberang ke JS (melanggar prinsip minimalisasi dan menambah copy), (b) tidak ada bukti akurasi/latensi Android, (c) bobot upstream tanpa lisensi. Jika ingin dievaluasi, jalankan hanya di benchmark terpisah/konteks admin browser, bukan pipeline terminal.
2. **Custom PAD: jangan ganti MiniFASNet sekarang.** Boleh diuji di benchmark internal setelah lisensi jelas. Untuk integrasi native, model ONNX `[1,3,128,128]` opset 9 kompatibel dengan ONNX Runtime Android dan bisa masuk `PassivePadAdapter`, tetapi status lisensi harus `ALLOWED` sebelum `allowInAttendance=true`. MiniFASNet tetap fallback (juga legal hold).
3. **Embedding tetap model terpisah** (`EmbeddingAdapter`) dan registry-driven; JANGAN pakai model 128-d face-api sebagai model produksi terminal 1:N. Recognition perlu model 512-d berlisensi terverifikasi + validasi.
4. **Satu pipeline kamera native CameraX** untuk deteksi, PAD, dan embedding; jangan kirim bitmap mentah ke JavaScript. Bila model TF.js wajib dievaluasi, konversi graph ke ONNX/TFLite dan jalankan native, atau batasi ke admin web.
5. **Fallback adapter tetap tersedia**: `YunetDetector` dan `MiniFasNetPad` tetap ada sebagai implementasi default/fallback sampai kandidat baru lolos lisensi dan benchmark.
6. **Alur verifikasi model**: setiap artifact harus punya manifest (URL, commit, ukuran, SHA-256, lisensi) seperti `benchmarks/models/manifest.json`; tolak model tanpa checksum/lisensi.

## 10. Security & Privacy Review (gap)

| Cek | Temuan | Klasifikasi |
|---|---|---|
| Frame kamera mentah tidak diekspos ke JS | Pipeline terminal memproses Bitmap di Kotlin dan hanya mengirim event status (`frameProcessed`) tanpa bitmap; `getStatus` tidak mengembalikan embedding | **VERIFIED** (kode) |
| Embedding tidak bocor lewat log/event | Tidak ada log embedding di plugin; admin API tidak mengembalikan embedding; audit menyimpan metadata saja | **VERIFIED** (kode) |
| Template terenkripsi at rest | SQLCipher + wrapped key Keystore; test emulator membuktikan header terenkripsi | **VERIFIED (emulator)** |
| Checksum model | `benchmarks/models/manifest.json` memuat SHA-256 artifact Phase 1; model PAD kustom dihitung di review ini tetapi belum ada manifest in-repo | **PARTIAL** |
| PAD failure & ambiguities aman | `TerminalPipeline` mengembalikan `NotReady`/`SpoofRejected`/`AmbiguousEmployee` tanpa auto-match; default PAD disabled | **VERIFIED** (kode/unit test) |
| Tidak ada recognition setelah TTL | `TerminalAttendanceService` memblokir scan saat `EXPIRED_LOCKED`; unit test | **VERIFIED** (logika) |
| Pending events recoverable | TTL/revocation mempertahankan pending events, sync queue, key, DB; test unit + instrumentation | **VERIFIED (emulator)** |
| Revocation tidak menghancurkan attendance | `applyVerifiedDeviceRevocation` hanya hapus template/employees; pending tetap | **VERIFIED** (kode + test) |
| Kelemahan yang tersisa | Legacy `/api/sync` + `POST /api/attendance` unauthenticated; admin UI belum E2E; Android package verifier belum ada; revocation offline tertunda; rooted device dapat ekstrak template saat runtime; CI4 tanpa rate limit/mTLS | **BLOCKED/PARTIAL** untuk production |

## 11. Known Risks & Unresolved Questions

1. **Risiko utama**: PAD kustom secara legal tidak dapat dipakai komersial; detektor/recognition face-api weights tanpa lisensi eksplisit.
2. Belum ada bukti akurasi/PAD pada dataset nyata; semua metrik APCER/BPCER/FAR/FRR `PENDING`.
3. Latensi TF.js di WebView Android vs native ORT belum diukur; arsitektur hybrid JS/native berisiko boros memori dan copy.
4. Label kelas PAD (`[real, fake]`) belum diverifikasi; kalibrasi threshold belum.
5. Model PAD dilatih pada CelebA-Spoof (dataset riset) sehingga generalisasi ke kamera/lingkungan kantor belum diketahui.
6. AuraFace 249 MB berisiko di perangkat RAM kecil; belum diuji.
7. Emulator tidak membuktikan perilaku StrongBox/TEE, kamera, termal, atau akurasi.
8. Pertanyaan terbuka: apakah perusahaan akan komersial? Jika ya, keputusan model harus mengutamakan lisensi yang jelas (atau beli lisensi/SDK komersial).
9. Pertanyaan terbuka: apakah custom FaceAPI dimaksudkan untuk mengganti detector di admin enrollment, terminal, atau hanya eksperimen?

## 12. Rekomendasi Langkah Berikutnya (belum dikerjakan)

1. **Keputusan lisensi dulu**: minta izin tertulis untuk bobot anti-spoof + face-api weights, atau tetapkan model/SDK berlisensi komersial. Tanpa ini, integrasi tidak boleh maju ke produksi.
2. Lengkapi manifest model in-repo (SHA-256, URL, commit, lisensi, preprocessing) untuk semua artifact termasuk PAD kustom.
3. Bila ingin mengevaluasi custom PAD: buat benchmark terisolasi (bukan produksi) dengan dataset serangan berizin, ukur APCER/BPCER dan latensi native; jangan aktifkan di attendance.
4. Verifikasi label output PAD dengan sampel nyata berizin dan bandingkan dengan MiniFASNet pada dataset yang sama.
5. Implementasikan package signature verifier Android (`TemplatePackageSyncClient`) dan uji dengan package tersandatangani dari server.
6. Siapkan perangkat fisik 3 kelas + dataset ber-consent untuk kalibrasi threshold dan pengukuran latensi/akurasi sebelum klaim apa pun.
7. Tutup gap parity: route locations/geofence CI4, rate limit CI4, keputusan dead code `FaceEnrollCapture.jsx`.
8. Putuskan target UI/engine terminal (native penuh) dan arsitektur backend jangka panjang (Express vs CI4) sebelum Phase 3.

## 13. Decision Gate

| Pertanyaan | Jawaban berbasis bukti |
|---|---|
| **Apakah Phase 2 siap secara struktural untuk fase berikutnya?** | **Sebagian.** Fondasi terminal, backend admin/device, enkripsi lokal, TTL, dan state machine terbukti secara unit/backend/emulator. Belum siap untuk produksi: belum ada validasi perangkat fisik, threshold terkalibrasi, package verifier Android, dan integrasi UI native end-to-end. |
| **Apakah custom FaceAPI menggantikan YuNet?** | **Belum/tidak untuk terminal.** Tidak ada bukti akurasi/latensi Android; TF.js di WebView menambah copy frame; bobot face-api tanpa lisensi eksplisit. YuNet tetap detector native default sampai ada bukti sebaliknya. |
| **Apakah custom PAD menggantikan MiniFASNet?** | **Tidak.** Model tanpa lisensi dan berbasis CelebA-Spoof non-commercial (BLOCKED), label output belum diverifikasi, tanpa APCER/BPCER. MiniFASNet juga masih legal hold; keduanya hanya boleh benchmark internal. |
| **Model recognition apa yang masih dibutuhkan?** | Model embedding 512-d ArcFace-class yang **berlisensi komersial jelas** dan tervalidasi untuk 1:N 500–1.000 orang (AuraFace hanya setelah konfirmasi tertulis; alternatif: model/SDK komersial atau model yang dilatih pada data berizin). Model 128-d face-api tidak memadai sebagai dasar produksi. |
| **Apa yang harus diperbaiki sebelum validasi perangkat fisik?** | (a) lisensi model tertulis; (b) manifest checksum/preprocessing; (c) package verifier Android; (d) integrasi pipeline camera native end-to-end; (e) threshold default tidak dipakai sampai kalibrasi; (f) perangkat uji 3 kelas + dataset ber-consent; (g) parity backend/gap admin UI; (h) rate limit CI4/mTLS & TLS produksi; (i) backup perubahan uncommitted. |
| **Milestone berikutnya yang direkomendasikan?** | **Phase 3A (setelah approval): Model & Legal Clearance + Native Package Verification + Integration Readiness** — selesaikan lisensi, manifest model, verifier package Android, dan benchmark perangkat fisik terisolasi. Jangan mulai integrasi biometrik produksi sebelum gate tersebut lulus. |

Tidak ada pekerjaan Phase 3, integrasi biometrik, atau perubahan lain yang dimulai. Menunggu persetujuan eksplisit.
