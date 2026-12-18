# Mobile Scanning Fix Report — Integrasi Custom FaceAPI

Status: **implemented & locally verified (working tree, tidak di-commit, tidak di-push, tidak deploy)**.
Tanggal: 2026-12-18. Backup checkpoint `20550c1` tetap ada di riwayat. Working tree berada di atas commit `0619010` yang sudah ada di riwayat saat sesi berjalan.

Lingkungan verifikasi: host BlackArch x86_64 (Node/Vitest/TypeScript/Vite + Android Gradle JVM unit test + inspeksi ONNX host). **Belum ada verifikasi emulator kamera atau perangkat fisik.**

## 1. Integrasi Custom FaceAPI

### 1.1 Sumber dan bukti model
- Repository yang diinspeksi: `/tmp/opencode/face-api` (`github.com/444Nazky/face-api`, fork `@vladmandic/face-api` v1.7.15).
- Perbedaan fork terhadap upstream hanya pada `demo/webcam.js`, `demo/webcam.html`, `demo/ort/*`, dan `model/antispoof/AntiSpoofing_bin_1.5_128.onnx`; kode detektor/landmark/recognition face-api sama.
- Bobot detektor/landmark/recognition (`tiny_face_detector_model.bin`, `face_landmark_68_model.bin`, `face_recognition_model.bin`) di `public/models/` diverifikasi **byte-identical** dengan model di repo custom (SHA-256 cocok, diuji di `tests/unit/antiSpoof.test.ts`).
- Model PAD: `AntiSpoofing_bin_1.5_128.onnx`, ukuran 1.895.015 byte, SHA-256 `a6c0553fab996a56962baeb0a49013a03c32b866999f6aea76936b6833929bda`, sama dengan `hairymax/Face-AntiSpoofing/saved_models/AntiSpoofing_bin_1.5_128.onnx`.
- Inspeksi ONNX host (onnxruntime 1.32.0): input `input` shape `[1, 3, 128, 128]` float32; output `output` shape `[1, 2]` float32; opset 9.
- **Class ordering diverifikasi**, bukan diasumsikan: `hairymax/Face-AntiSpoofing/video_predict.py` memakai `label = argmax(pred)` dan `label == 0` dengan `score > threshold` sebagai **REAL**; `FaceAntiSpoofing.py` melakukan softmax atas 2 logit. Karena itu `realProbability = softmax(logits)[0]` (index 0 = real, index 1 = fake). Default upstream threshold 0.5; kebijakan produk memakai band konservatif (lihat §6) yang **belum dikalibrasi** pada dataset nyata.

### 1.2 Aset yang dibundel
- `public/models/antispoof/AntiSpoofing_bin_1.5_128.onnx` + `manifest.json` (checksum, shape, urutan kelas, status lisensi).
- `public/ort/ort.min.js`, `ort-wasm-simd-threaded.mjs`, `ort-wasm-simd-threaded.wasm` dari repo custom (distribusi onnxruntime-web).
- `public/models/*` weights yang sudah ada dipakai ulang; tidak ada model YuNet/MiniFASNet yang ditambahkan ke scan mobile aktif.

## 2. File yang Diubah / Ditambahkan

| File | Perubahan |
|---|---|
| `src/lib/antiSpoof.js` *(baru)* | Preprocessing crop/tensor, interpretasi logits, worker client PAD (single-flight, load model + warmup, reset). |
| `src/lib/antiSpoofWorker.js` *(baru)* | Web Worker klasik: memuat `ort.min.js` + wasm, membuat sesi ORT, inferensi berantai tanpa sesi konkuren, softmax index 0. |
| `public/models/antispoof/*` *(baru)* | Model ONNX custom + manifest provenance/lisensi. |
| `public/ort/*` *(baru)* | Runtime onnxruntime-web untuk WebView. |
| `src/lib/face.js`, `src/lib/face.d.ts` | `detectFace(..., { withDescriptor: false })` agar fase PAD hanya menjalankan detektor + landmark (tanpa network recognition). |
| `src/lib/scanPolicy.js` | `padWindowDecision` memisahkan `error` vs `inconclusive`; `UNKNOWN_NOTIFICATION_TEXT` persis; notifikasi `pad_inconclusive`/`pad_error`/`inference_timeout`; `withTimeout`, `ScanAttemptGate`, `PadObservationSession`. |
| `src/mobile/FaceScanOverlay.jsx` | Pipeline scan berurutan `idle → pad → recognize`; gate attempt/late result; batas observasi PAD 2 detik; penanganan timeout; pembersihan listener track kamera; fallback aman saat PAD gagal dimuat; overlay debug hitbox + facemesh + label PAD. |
| `src/mobile/MobileApp.jsx` | Membuat singleton `createAntiSpoofPad()` dan meneruskan `padProvider` ke `FaceScanOverlay`. |
| `src/styles.css` | Styling toast warning untuk hasil spoof (bukan merah error) dan canvas overlay debug. |
| `src/lib/store.js`, slider `MobileApp.jsx` | Sudah ada di commit `0619010`: persistensi `absensi.scanCooldownSec` dan slider 1–10 detik. |
| `android/.../biometric/CustomAntiSpoofingPad.kt` *(baru)* | Adapter PAD ONNX native memakai `OnnxSupport`/ORT Android; preprocessing crop 1.3/1.7 + padding hitam + RGB 0..1; softmax index 0; error inference terpisah. |
| `android/.../biometric/ModelRegistry.kt`, `TerminalRuntime.kt` | Default registry PAD diarahkan ke model custom (`antispoofing-bin-1.5-128`, input 128), tetap `experimental=true`, `internalBenchmarkOnly=true`, `productionEnabled=false`, `allowInAttendance=false`. |
| `tests/unit/antiSpoof.test.ts` *(baru)* | Preprocessing, interpretasi logits, checksum model/weights, worker unavailable tidak fake. |
| `tests/unit/faceDetector.test.ts` *(baru)* | Integrasi wrapper detektor custom FaceAPI (model load, options, landmark, descriptor skip saat PAD). |
| `tests/unit/scanRecovery.test.ts` *(baru)* | Recovery semua outcome, late result, PAD error vs inconclusive, batas 2 detik, timeout, teks notifikasi. |
| `tests/unit/scanIntervalStore.test.ts` *(baru)* | Default/persistensi/clamp jeda scan 1–10 detik. |
| `android/.../CustomAntiSpoofingPadTest.kt` *(baru)*, `PipelineAndRegistryTest.kt` | Test JVM softmax index 0, invalid logits, crop geometry, average, default registry custom PAD, interruption lifecycle kamera. |
| `docs/attendance/MOBILE-SCANNING-FIX-REPORT.md` | Laporan ini. |

## 3. Strategi Integrasi Android

**Keputusan berbasis bukti:** pemindaian absensi mobile aktif berjalan di WebView (`MobileApp.jsx` → `FaceScanOverlay.jsx` → `getUserMedia` + `@vladmandic/face-api`). Plugin native `BiometricTerminal`/CameraX Phase 2 **belum terhubung ke UI scan aktif** (feature flag default OFF, belum ada kontrak event hierarki UI, dan dokumentasi Phase 2 menyatakan scan mobile lama belum diganti). Menulis ulang seluruh pipeline ke native CameraX akan memerlukan bridge preview + pemindahan UI, menambah copy frame, dan mengubah lifecycle tanpa bukti kebutuhan.

Karena itu:
- **Detektor TF.js + landmark tetap di WebView** memakai stack custom FaceAPI (kode/weights terverifikasi identik). Ini mempertahankan deteksi/bounding-box/landmark yang ada dan menghindari port model tanpa bukti.
- **PAD ONNX berjalan di Web Worker** (`antiSpoofWorker.js`) memakai onnxruntime-web dari repo custom, sehingga inferensi berat tidak memblokir UI thread WebView. Yang dikirim ke worker hanya tensor crop wajah 128×128 (bukan raw frame penuh/embedding ke bridge native). Worker memproses pesan secara serial; client menolak sesi konkuren (`PAD_CONCURRENT_SESSION`).
- **Integrasi ORT Android yang sudah ada tetap direuse**: ditambahkan `CustomAntiSpoofingPad` native untuk pipeline Phase 2 (`TerminalRuntime`), dengan preprocessing/interpretasi output yang sama dan unit test JVM. Adapter ini tetap di bawah gate legal (`allowInAttendance=false`, `productionEnabled=false`) dan **tidak diaktifkan untuk produksi**.
- Detektor native Phase 2 (`YunetDetector`) tidak diganti secara paksa karena belum ada model TF.js native/konversi tervalidasi; detektor mobile aktif adalah TF.js custom FaceAPI. Penggantian detector native memerlukan fase konversi/benchmark terpisah.

## 4. Jalur Eksekusi Detektor, PAD, dan Recognition

### 4.1 Deteksi wajah (custom FaceAPI / TensorFlow.js)
`FaceScanOverlay.tick()` → `detectFace(video, { inputSize: 256, withDescriptor: false })` saat fase PAD → `@vladmandic/face-api`:
1. `TinyFaceDetectorOptions({ inputSize: 256, scoreThreshold })`
2. `detectSingleFace(video, options).withFaceLandmarks()`
3. bounding box + 68 landmark dipakai untuk `checkFrameQuality()` dan `checkScanPose()`.

Setelah PAD memutuskan `real`, tick berikutnya memanggil `detectFace(video, { withDescriptor: true })` → `.withFaceDescriptor()` (128-d) untuk recognition. Ini mencegah network recognition berjalan bersamaan dengan sesi PAD.

### 4.2 Passive anti-spoofing (custom ONNX)
1. `MobileApp` membuat satu instance `createAntiSpoofPad()`; `FaceScanOverlay` memanggil `load()` paralel dengan model face-api dan membuka kamera.
2. Worker memuat `/ort/ort.min.js`, mengatur `wasmPaths=/ort/`, `numThreads=1` (tanpa cross-origin isolation di WebView), membuat `InferenceSession` untuk `/models/antispoof/AntiSpoofing_bin_1.5_128.onnx`, dan menjalankan warm-up tensor nol `[1,3,128,128]`.
3. Untuk setiap observasi valid, `createPadTensors()` membuat 2 crop skala `[1.3, 1.7]` mengikuti geometri `increased_crop()`/`faceCropRect()` repo custom: kotak persegi di sekitar bounding box, area luar frame hitam, resize aspect-preserving ke kanvas 128×128 hitam, lalu tensor RGB CHW `/255`.
4. Tensor dikirim sebagai transferable `ArrayBuffer` ke worker; worker menjalankan `session.run` berurutan (satu per satu) untuk kedua skala, membaca logits `[real, fake]`, menghitung `softmax(logits)[0]`, lalu mengembalikan rata-rata probabilitas real.
5. Window observasi dimulai pada frame valid pertama dan dibatasi ketat `PAD_MAX_OBSERVATION_MS = 2000`. Sisa waktu dipakai untuk membatasi timeout inferensi (`min(PAD_INFERENCE_TIMEOUT_MS, remaining)`), sehingga hasil tidak menunggu melewati 2 detik.
6. Tidak ada auto-REAL bila bukti kurang; tidak ada auto-FAKE bila inferensi gagal. Kegagalan/timeout dicatat sebagai error/inconclusive dan tidak pernah menjadi verdict spoof.

### 4.3 Face recognition
- Abstraksi `EmbeddingAdapter` tidak diubah. Pipe recognition mobile tetap memakai descriptor 128-d dari `face-api` yang sudah ada, lalu `identifyBestMatch()` + `MATCH_SCORE_THRESHOLD`; detection confidence/score **tidak** dipakai sebagai identity confidence.
- Adapter native `ArcFaceOnnxEmbedder` (AuraFace/glintr100, 512-d) tetap tersedia dan tetap eksperimental; provenance/lisensi belum clearance produksi.
- Tidak ada embedding yang dibuat-buat; recognition hanya dijalankan setelah PAD memberi verdict `real`.

## 5. Perubahan State Machine Scanning & Perbaikan Bug

**Root cause bug berhenti setelah Unknown:** `tick()` lama melakukan `return` di dalam `try` ketika `settledRef` true tanpa menjadwalkan ulang timer; loop mati meski UI reset ke `ready`.

Perbaikan sekarang:
- Penjadwalan ulang selalu di `finally` selama `runRef.current && !cancelled`.
- `ScanAttemptGate`: setiap attempt punya ID; `settle(attemptId)` menandai selesai dan menaikkan ID; `isActive(oldId)` menolak hasil terlambat; `startNew()` selalu memulihkan state ready setelah feedback/cooldown.
- `PadObservationSession`: menyimpan observasi/error per attempt aktif, menolak hasil attempt lama, membatasi 2 detik, menghitung remaining.
- Tahapan eksplisit per attempt: `idle → pad → recognize`; hanya ada satu inferensi berurutan pada satu `tick` (`busyRef`), PAD tidak berjalan bersamaan dengan recognition; PAD call berikutnya diberi jarak `PAD_PROBE_INTERVAL_MS = 120ms`.
- Outcome terminal ditangani seragam dan selalu recoverable setelah cooldown: Matched/success, Unknown, Spoof detected, Ambiguous (matcher existing), PAD inconclusive, PAD error, Inference timeout (detector timeout 4000ms / PAD timeout), Camera error, Processing exception.
- Kamera: track video `ended` menandai fatal error terkontrol dan menghentikan loop; cleanup melepas timer, listener track, dan stream; `stopStream()` tetap dipakai. Peringatan: verifikasi lifecycle background/foreground di perangkat fisik masih diperlukan.
- **Fallback heuristik presentasi lama dihapus** dari jalur scan: spoof hanya berasal dari verdict model PAD nyata.

## 6. Perilaku Notifikasi

| Outcome | Judul / pesan |
|---|---|
| Unknown face | `Wajah tidak dikenal. Silakan coba lagi.` |
| Confirmed spoof | `absen jgn pake foto woi` |
| Ambiguous | `Wajah belum jelas` / `Posisikan wajah lagi.` |
| PAD inconclusive | `Keaslian wajah belum dapat dipastikan` / `Coba lagi dengan pencahayaan cukup.` |
| PAD error | `Pemeriksaan keaslian wajah gagal` / `Coba lagi.` |
| Inference timeout | `Pemindaian waktu habis` / `Coba lagi.` |
| Camera error | `Kamera bermasalah` / `Periksa izin kamera lalu coba lagi.` |
| Processing exception | `Pemindaian gagal` / `Coba lagi.` |

- `absen jgn pake foto woi` **hanya** ditampilkan setelah `padWindowDecision` memberi verdict `spoof` (observasi valid yang yakin, bukan error/timeout/unknown/ambiguous).
- PAD error dan PAD inconclusive adalah outcome terpisah; inference yang gagal tidak pernah diklasifikasikan sebagai fake/spoof.
- Toast spoof memakai gaya warning (`is-warning`), anti-spam streak hanya menampilkan sekali untuk kategori sama dan reset setelah hasil berbeda/sukses.
- Ambiguous matching tetap ditangani oleh logika matcher yang ada (tidak memilih tebakan); notifikasi ambiguous tidak memakai teks spoof.

### Threshold & temporal aggregation
- `padWindowDecision`: keputusan dini hanya jika ≥3 observasi valid dan semuanya `>= 0.7` (real) atau `<= 0.3` (spoof).
- Saat tepat 2 detik: minimal 2 observasi valid; mean `>= 0.6` → real, mean `<= 0.4` → spoof; selain itu inconclusive. Jika observasi valid kurang dari 2 dan ada error → `action='error'`; jika tanpa error → `inconclusive`.
- Threshold ini konservatif dan **belum dikalibrasi** pada data nyata/perangkat; bukan klaim akurasi.

## 7. Pengaturan Jeda Scan

- Slider draggable di halaman Settings mobile (`MobileApp.jsx`): min 1 detik, max 10 detik, step 1, default 3 detik.
- Disimpan di `localStorage` key `absensi.scanCooldownSec` (JSON number) melalui `getScanCooldownSec()`/`setScanCooldownSec()` di `src/lib/store.js`; nilai dinormalisasi/clamp 1–10.
- Perubahan langsung dipakai scan berikutnya tanpa restart (state `scanCooldownSec` → prop `cooldownSec` → `feedbackMs`).
- Ini mengatur cooldown setelah hasil scan, **bukan FPS kamera**.

## 8. Hasil Pengujian

Semua angka di bawah adalah hasil nyata dari perintah yang dijalankan di host; tidak ada klaim latency/akurasi perangkat.

| Perintah | Hasil |
|---|---|
| `npm run test` | **Lulus**: TypeScript `tsc --noEmit`; Vitest **7 file / 41 test lulus**; server node:test **7 test lulus**. |
| `npm run build` | **Lulus**: Vite build sukses; worker `dist/assets/antiSpoofWorker-DRMbI-Xr.js` (2.23 kB) dibuat; `dist/models/antispoof/*` (1.9 MB + manifest) dan `dist/ort/*` (12 MB) tersalin. |
| Uji runtime PAD di Chromium headless (CDP, bukan Android WebView) | **Lulus**: worker klasik memuat `ort.min.js`, membuat sesi ONNX, dan mengembalikan `realProbability = 0.99999994` (2 crop scale) untuk wajah asli `sample1.jpg`; sesi ORT juga berhasil dibuat (`session-ok`). |
| `cd android && ./gradlew :app:testDebugUnitTest` | **Lulus**: 35 unit test JVM, 0 failure/error (termasuk 4 test `CustomAntiSpoofingPadTest` dan 8 test `PipelineAndRegistryTest`). |
| `cd android && ./gradlew :app:assembleDebug` | **Lulus** (build debug APK untuk kompilasi; bukan build release/publish APK). |
| Inspeksi ONNX host (`python3` onnx/onnxruntime 1.32.0) | Shape input `[1,3,128,128]`, output `[1,2]`, SHA-256 model terverifikasi; class ordering diverifikasi dari kode upstream, bukan dari asumsi. |

Cakupan test baru:
- integrasi wrapper detektor TF.js (`faceDetector.test.ts`) dan checksum model;
- preprocessing crop/CHW + interpretasi softmax/error logits (`antiSpoof.test.ts`)
- temporal aggregation, batas 2 detik, PAD inconclusive vs error, timeout, notifikasi spoof vs unknown, late result, recovery setelah Unknown (`scanPolicy.test.ts`, `scanRecovery.test.ts`);
- persistensi scan interval (`scanIntervalStore.test.ts`);
- adapter PAD Android + interruption lifecycle kamera (`CustomAntiSpoofingPadTest.kt`, `PipelineAndRegistryTest.kt`).

**Pemisahan hasil:** semua di atas adalah **host test/JVM/build**, bukan emulator dan bukan perangkat fisik. Tidak ada pengukuran akurasi APCER/BPCER/FAR/FRR atau latency Android nyata yang dilakukan.

## 9. Debug Visual Sementara (Hitbox + Facemesh)

Diminta saat validasi: overlay debug di dalam lingkaran kamera scan.

- `FaceScanOverlay` menambahkan `<canvas class="scan-debug-canvas">` di atas video, dengan ukuran intrinsik sama dengan `videoWidth/videoHeight` dan `object-fit: cover` sehingga koordinat deteksi dipetakan persis.
- Yang digambar per frame: bounding box wajah, facemesh 68 landmark (kontur wajah, alis, hidung, mata, bibir), dan label PAD: `FACE`, `ANALYZING <pReal>%`, `REAL <pReal>%`, `FAKE <1-pReal>%`, atau `PAD ERROR`.
- Video selfie dicerminkan (`scaleX(-1)`), sedangkan canvas menggambar koordinat tercermin secara manual agar teks label tetap terbaca.
- Warna label: kuning saat menganalisis, hijau untuk REAL, merah untuk FAKE/ERROR.
- Ini **debug visual sementara**, bukan klaim akurasi. Mesh hanya menunjukkan landmark model TF.js; label PAD hanya menampilkan probabilitas model ONNX apa adanya.
- Bila model PAD gagal dimuat (worker/wasm/model), aplikasi tidak lagi memblokir scan: PAD dinonaktifkan untuk sesi itu, hint menampilkan `Pemeriksaan keaslian wajah tidak tersedia`, dan tidak ada klaim spoof/real. Scan tetap berjalan.

## 10. Batasan Lisensi (Gate)- Model PAD berasal dari `hairymax/Face-AntiSpoofing`; repository tersebut **tidak menyatakan lisensi**.
- Dataset pelatihan CelebA-Spoof dibatasi untuk riset non-komersial; eksploitasi komersial data turunan dilarang.
- Karena itu model PAD ini **hanya untuk validasi internal/eksperimental**; `public/models/antispoof/manifest.json` menandai `commercialUseAllowed: false`, `ANTISPOOF_LICENSE_STATUS = EXPERIMENTAL_INTERNAL_VALIDATION_ONLY`; registry native menandai `experimental=true`, `internalBenchmarkOnly=true`, `productionEnabled=false`, `allowInAttendance=false`.
- Tidak ada klaim clearance komersial; tidak dilakukan substitusi diam-diam ke model lain (YuNet/MiniFASNet).
- Kode fork face-api berlisensi MIT (dengan notice), tetapi bobot model upstream `justadudewhohacks/face-api.js-models` tidak memiliki lisensi eksplisit; perlu klarifikasi sebelum distribusi komersial. onnxruntime-web berlisensi MIT.
- Isu lisensi ini **belum selesai** dan wajib diselesaikan sebelum penggunaan produksi/komersial.

## 11. Sisa Validasi yang Diperlukan di Perangkat Fisik

1. Muat worker ORT + wasm dari WebView Capacitor (HTTPS/localhost scheme) dan pastikan model PAD benar-benar berjalan di APK; sinkronkan aset web ke Android (`npx cap sync android`) hanya setelah approval.
2. Uji kamera depan nyata: foto asli, foto cetak, layar ponsel, video replay; ukur akurasi (APCER/BPCER/FAR/FRR) dan latency/memori/panas. Jangan memakai data biometrik karyawan nyata.
3. Uji alur Unknown → cooldown → scan ulang otomatis berulang; pastikan loop tidak pernah berhenti.
4. Uji PAD inconclusive/error/timeout agar tidak pernah memunculkan pesan spoof atau meloloskan identitas; uji kualitas frame rendah/kamera tertutup.
5. Uji slider 1–10 detik saat berjalan dan setelah restart aplikasi; verifikasi cooldown bukan FPS.
6. Uji interupsi lifecycle kamera (background/resume, panggilan, track ended) dan pemulihan setelah error.
7. Kalibrasi threshold PAD/recognition pada perangkat dan dataset ber-consent sebelum produksi; verifikasi hukum/lisensi model.
8. Bangun/publish APK release dan update versi hanya setelah approval terpisah (tidak dilakukan di sesi ini).
