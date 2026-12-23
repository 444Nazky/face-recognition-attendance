# Local AI Fraud Verification (Mode Evaluasi)

Tambahan pemeriksaan foto bukti absensi yang berjalan **sepenuhnya lokal/offline** di server kantor. Hasil disimpan di tabel terpisah `attendance_local_ai_checks`, tidak mengubah tabel `attendance`, tidak mengganti `attendance_fraud_checks` (PAD existing), dan tidak mengubah status absensi.

## Keputusan Model (berdasarkan riset + benchmark)

Hardware target: Ubuntu, Intel i7-8700 (6c/12t), RAM 15 GB, AMD RX 550 + Intel UHD 630. Tidak ada GPU compute yang stabil untuk inference (RX 550 bukan target ROCm/CUDA), jadi inference memakai **CPU ONNX Runtime**.

| Kandidat | Ukuran | Benchmark | Keputusan |
|---|---|---|---|
| **MobileNetV3-Small fine-tuned** (torchvision ImageNet, ONNX opset 17, 224x224) | 6.1 MB model | **18.5 ms/foto** rata-rata (p95 37 ms), RSS 142 MB, 16 foto campuran, container `--network none`, `--cpus=6` di server i7-8700 | **Final: pemeriksa utama** |
| SmolVLM-500M-Instruct Q4 ONNX (vision 67 MB + decoder 229 MB + embed 189 MB) | ~485 MB model + ~827 MB runtime | Load 0.7-1.1 dtk; inference **12.7-26.9 dtk/foto** (64-72 token) di CPU dev i7-13650HX; output tidak konsisten mengikuti JSON; pada i7-8700 diproyeksikan lebih lambat | **Opsional, on-demand saja** untuk foto yang perlu tinjauan manual; tidak dijalankan untuk semua foto |
| Model PAD existing (`AntiSpoofing_bin_1.5_128.onnx`, fine-tune internal) | 1.9 MB | 27.1 ms/foto, 13/13 spoof, 1 live false positive pada 275 foto (evaluasi data latih, bukan holdout murni) | **Tidak diubah**; tetap sebagai pembanding terpisah |

Alasan tidak memilih VLM sebagai pemeriksa massal: latency puluhan detik/foto dan output belum terstruktur; 275 foto akan memakan waktu berjam-jam di i7-8700 dan menambah ~1.3 GB data volume. MobileNetV3-Small cukup ringan untuk memeriksa seluruh foto bukti secara otomatis, sedangkan SmolVLM tetap tersedia sebagai second opinion on-demand.

## Alur Hybrid

1. **Pemeriksa utama (otomatis, semua foto)**: `server/validation/localAi.js`
   - JPEG data URL -> decode `jpeg-js` -> letterbox 224x224 + normalisasi ImageNet (bilinear 2x2, identik dengan training).
   - ONNX Runtime CPU (`onnxruntime-node`, default 2 intra-op threads, bisa diatur `LOCAL_AI_THREADS`).
   - **Fusion dengan anti-spoofing hairymax**: skor PAD existing (`AntiSpoofing_bin_1.5_128.onnx`, crop lebar 3.2x di kotak wajah YuNet) dibaca sebagai second opinion. `liveProb = min(liveMobileNet, padReal)`; bila PAD < 0.50 hasil minimal Fraud Suspected, bila PAD 0.50–0.75 minimal Manual Review. Skor PAD hanya dibaca — tabel dan keputusan `attendance_fraud_checks` existing tidak diubah.
   - **Guard kategori existing**: bila tabel `attendance_fraud_checks` existing menandai **Curiga** (mis. 2 wajah — kasus #375) maka Local AI minimal **Manual Review**; bila menandai **Fraud** maka minimal **Fraud Suspected**. Skor existing hanya dibaca, tidak diubah. Ini mencegah foto kategori curiga existing ditampilkan sebagai Valid oleh Local AI.
   - **Setiap foto diberi marking + keterangan**: foto Valid mendapat lingkaran hijau `AI VALID` + alasan; Manual Review lingkaran oranye + alasan; Fraud Suspected lingkaran merah + alasan.
   - **Retrain v2 (23 Des 2026)**: fine-tune dari checkpoint v1 pada 48 foto hari ini (32 live + 16 spoof, termasuk #375 yang dikonfirmasi pengguna sebagai foto absensi orang lain yang ditampilkan ulang dan 15 foto ber-PAD rendah), augmentasi close-up layar tanpa border HP. Hasil pada 48 foto: 32 live Valid (0 false Fraud), 16 spoof tidak ada yang Valid (15 Fraud Suspected + #375 Manual Review 70%). Karena contoh hari ini ikut dilatih, angka ini bukan holdout independen; estimasi generalisasi tetap dari holdout v1 (AUROC 0,9957). Model v2 sudah terpasang (`local-ai-mobilenetv3-small-v2`).
   - Output probabilitas spoof 0..1 dengan 3 verdict:
     - `valid`: spoof <= 0.50
     - `manual_review`: 0.50 < spoof < 0.90
     - `fraud_suspected`: spoof >= 0.90
   - Confidence = `max(spoof, live)` (0..100). Reason selalu diisi (termasuk alasan valid), dan alasan PAD ditambahkan bila hairymax juga menilai spoof.
   - Latency terukur (i7 dev): ~79 ms/foto termasuk deteksi wajah YuNet + PAD; masih ringan untuk puluhan foto per hari.
   - Catatan evaluasi: pada 48 foto hari ini, 15 foto yang dinilai PAD sebagai spoof semuanya berakhir Fraud Suspected (0 lolos Valid, termasuk #374 yang sempat Valid karena border HP tidak terlihat), dan 33 foto live tidak ada yang masuk Fraud Suspected (2 Manual Review).
2. **Pemeriksa tambahan (opsional, on-demand)**: `server/validation/localAiVlm.js` + `localAiVlmWorker.mjs`
   - Tombol **"Cek Tambahan dengan SmolVLM Lokal"** muncul di preview foto hanya jika runtime + model VLM lokal terpasang.
   - Dijalankan di proses child terpisah (menghindari konflik versi `onnxruntime-node`, memori model dilepas setelah selesai), offline (`allowRemoteModels=false`), timeout 240 dtk.
   - Hasil disimpan di kolom `vlm_json` pada baris pemeriksaan Local AI yang sama; bukan penentu status absensi.
3. **Mode evaluasi & batas scan harian**: semua hasil diberi `evaluation_mode=1` dan `decision='evaluation_only'`. Local AI **hanya memindai absensi tanggal hari ini (WIB)** — endpoint menolak/skip foto historis dan frontend hanya auto-scan foto `date === today` sehingga riwayat lama tidak diproses dan server tetap ringan. Tidak ada perubahan pada status kehadiran/validasi absensi.
4. **Selalu aktif di server**: `startLocalAiWatcher()` berjalan otomatis di proses aplikasi (cek awal 3 detik setelah start lalu periodik default 5 menit; bisa diatur `LOCAL_AI_WATCH_INTERVAL_MS`, minimum 30 detik, tanpa saklar off) untuk memindai foto hari ini yang belum punya hasil/marking. Absensi baru yang tersimpan juga langsung dijadwalkan `scheduleAutoLocalAiCheck()` sehingga tidak bergantung pada dashboard dibuka. Status API menyertakan `alwaysOn` dan `watcherActive`. Perubahan Local AI ini murni server-side sehingga versi APK mobile tidak dinaikkan (tetap 0.1.85/versionCode 86).

## Dataset & Evaluasi

Snapshot read-only database produksi 23 Des 2026: **275 foto bukti** (262 live + 13 spoof/replay/print yang sudah diketahui dari riwayat pengujian: ID 74, 76, 84, 87, 272, 292, 293, 301, 334, 335, 342, 357, 358).

Protokol holdout jujur: model holdout dilatih **tanpa** 5 spoof sulit (334, 335, 342, 357, 358) dan tanpa 47 foto live yang diholdout (total 52 foto unseen), memakai augmentasi live + sintetis screen-recapture/print. Model final ONNX adalah model yang dilatih ulang pada seluruh 275 foto setelah pemilihan arsitektur/epoch.

Metrik runtime JS (ambang `valid<=0.50`, `fraud>=0.90`):

| Data | Valid | Manual Review | Fraud Suspected | Catatan |
|---|---|---|---|---|
| Holdout live (47 unseen) | 44 | 3 | **0** | False positive Fraud Suspected = **0/47 (0%)**; 3 foto masuk Manual Review (6.4%) |
| Holdout spoof (5 unseen) | **0** | 2 | 3 | Semua 5 spoof terdeteksi sebagai Fraud Suspected/Manual Review; tidak ada yang lolos Valid (FN=0 untuk flag non-valid; recall Fraud Suspected saja 60%) |
| Holdout AUROC | — | — | — | **0.9957** (Python eval; runtime JS sedikit beda karena decoder JPEG) |
| Semua 275 (data dikenal, model final) | 253 live | 9 live + 1 spoof (#272) | 12 spoof | Evaluasi data latih, bukan generalisasi independen |

Latency server i7-8700 (container offline, 16 foto): **avg 18.5 ms, p50 15 ms, p95 37 ms, max 37 ms, RSS 142 MB**. Estimasi 275 foto ~5-6 detik computation + upload/IO.

### False Positive / False Negative yang perlu diketahui

- Tidak ada live yang dilabeli Fraud Suspected pada holdout maupun data final; 3/47 live holdout dan 9/262 live final masuk **Manual Review** karena skor mendekati batas (contoh #305, #260).
- Model dilatih dengan hanya 13 contoh spoof asli + augmentasi sintetis. Generalisasi ke jenis manipulasi baru (mis. copy-move, splicing, AI-generated face, spoof dengan cahaya/pose sangat berbeda) **belum teruji**. Karena itu mode evaluasi dan zona Manual Review wajib dipertahankan sampai ada validasi lapangan.
- Hasil VLM belum reliabel sebagai classifier terstruktur (sering menjawab naratif, bukan JSON); gunakan sebagai teks pendukung tinjauan manual, bukan dasar keputusan otomatis.

## Integrasi Dashboard

- Halaman **Bukti Absensi** (`src/admin/pages/EvidencePage.jsx`) sekarang **sepenuhnya memakai kategori Local AI** (`Semua AI / Valid / Fraud Suspected / Manual Review`): filter, badge, penanda gambar, dan panel alasan dari machine fraud existing tidak lagi ditampilkan/dijalankan di halaman (backend, tabel `attendance_fraud_checks`, dan endpoint existing tetap utuh untuk audit/perbandingan; Local AI masih membaca sinyal existing sebagai second opinion).
- **Penanda pada gambar**: setiap foto (Valid hijau, Manual Review oranye, Fraud Suspected merah) mendapat lingkaran/kotak pada gambar + label + keterangan alasan; thumbnail dan preview juga menampilkan stempel confidence/skor kecurigaan.
- **Alasan jelas**: kartu foto menampilkan kotak "Alasan masuk Fraud Suspected / Manual Review"; preview menampilkan panel alasan lengkap, skor kecurigaan, model, latency, dan catatan mode evaluasi.
- Auto-scan dan tombol **Cek Ulang Local AI Hari Ini** hanya memproses foto absensi hari ini (WIB); foto pada rentang tanggal lama tidak ikut dipindai (hanya menampilkan hasil yang sudah tersimpan bila ada).
- API: `GET /api/admin/attendance/local-ai-checks`, `POST /api/admin/attendance/local-ai-check`, `POST /api/admin/attendance/local-ai-vlm-check` (izin `attendance.read`).

## Instalasi & Offline

- Model MobileNetV3-Small sudah disertakan di `server/models/local-ai/` (6.1 MB) dan dibundel ke image Docker; tidak butuh internet saat runtime.
- VLM opsional (belum diinstal ke produksi):
  ```bash
  node scripts/install-local-ai-vlm.mjs
  ```
  Script mengunduh model Q4 ke `data/models/local-ai/vlm/` dan runtime ke `data/models/local-ai/vlm-runtime/`. Setelah itu runtime memakai `allowRemoteModels=false`; tidak ada API berbayar/cloud. Untuk menonaktifkan: `LOCAL_AI_VLM_ENABLED=0`.
- Env opsional: `LOCAL_AI_THREADS` (default 2), `LOCAL_AI_VLM_ENABLED`, `LOCAL_AI_VLM_TIMEOUT_MS`, `LOCAL_AI_VLM_CACHE_DIR`, `LOCAL_AI_VLM_RUNTIME_DIR`.

## Status & Persetujuan

Perubahan masih di working tree lokal (belum commit/push/deploy/instal VLM ke server produksi). Database produksi belum disentuh; tabel baru akan dibuat otomatis oleh `CREATE TABLE IF NOT EXISTS` saat aplikasi baru dijalankan. Mohon persetujuan sebelum commit/push/deploy.
