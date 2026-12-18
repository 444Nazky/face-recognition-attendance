# Phase 0 — Biometric Model & Hardware Benchmark Plan

- Status: **PLAN — belum ada pengukuran yang dijalankan. Semua hasil = `PENDING`.**
- Tanggal verifikasi sumber: 2026-12-18
- Basis audit: commit `fc6e779` (repo `Face Recognition (Absensi)`)
- Dokumen terkait: [ADR](./ARCHITECTURE-DECISION-RECORD.md) · [Sync Design](./MULTI-DEVICE-SYNC-DESIGN.md) · [Security Review](./SECURITY-PRIVACY-REVIEW.md)

> **Aturan integritas:** dokumen ini tidak memuat angka hasil benchmark. Angka yang ada hanyalah target usulan atau fakta dari sumber resmi yang dicantumkan. Jangan mengisi sel hasil dengan estimasi, data karangan, atau hasil dari model/device lain.

## 1. Tujuan dan Non-Goals

Tujuan Phase 0:
1. Memilih kandidat **deteksi wajah**, **embedding**, **passive PAD**, dan **runtime Android** yang seluruhnya dapat berjalan offline.
2. Memisahkan verifikasi **lisensi kode** dan **lisensi bobot (weights)** karena produk berpotensi komersial.
3. Menyusun protokol benchmark reproduktif di minimal tiga kelas hardware Android: latensi, RAM, termal, baterai, ukuran distribusi, akurasi 1:N (FAR/FRR), dan passive PAD (APCER/BPCER).
4. Menjadi dasar keputusan sebelum implementasi Fase 1.

Non-goals Phase 0: modifikasi kode aplikasi, migrasi database, perubahan backend, implementasi plugin native.

## 2. Baseline dari Audit

| Komponen | Kondisi sekarang | Konsekuensi |
|---|---|---|
| Deteksi | `tinyFaceDetector` TF.js (input 320) | Akurasi rendah; bukan kandidat produksi |
| Embedding | `faceRecognitionNet` 128-d | Tidak kompatibel dengan model baru; enrollment ulang wajib |
| PAD | Tidak ada (dihapus commit `500a850`) | Wajib dibangun; tidak boleh fake liveness |
| Runtime | TensorFlow.js di WebView | Tidak deterministik; diganti ONNX Runtime native |
| Ambang | cosine similarity ≥ 0.98 (hardcoded) | Tidak terkalibrasi; tidak boleh dipertahankan tanpa data |
| Matcher 1:N | Linear scan di JS, tanpa margin/ambiguity | Perlu top-2 margin check dan benchmark native |

## 3. Task 1 — Evaluasi Model dan Verifikasi Lisensi

### 3.1 Prinsip verifikasi

- Lisensi kode sumber yang permissif **tidak otomatis** mencakup bobot pretrained. Bobot harus dicek pada file/repo asal, termasuk asal data latih.
- Untuk rilis komersial: wajib ada bukti tertulis dari pemegang hak, nama artifact, versi, SHA-256, dan lisensi yang disertakan di distribusi.
- Kandidat tanpa kejelasan lisensi bobot ditandai **BLOCKED** dan tidak boleh dipakai di build rilis.

### 3.2 Face detection

| Kandidat | Lisensi kode | Lisensi bobot (hasil verifikasi) | Format | Status | Sumber |
|---|---|---|---|---|---|
| **YuNet** (`face_detection_yunet`, OpenCV Zoo) | Apache-2.0 (repo OpenCV Zoo); folder model menyatakan MIT | Folder `models/face_detection_yunet` menyatakan semua file di direktori berlisensi **MIT** | ONNX siap pakai (bbox + 5 landmark) | **Kandidat utama**; tetap verifikasi checksum artifact | github.com/opencv/opencv_zoo `models/face_detection_yunet/README.md` & `LICENSE` |
| **SCRFD** (InsightFace) | MIT (library) | **Non-commercial research only.** README InsightFace menyatakan pretrained models hanya untuk non-commercial, including auto-download; `server/LICENSING.md`: model packages non-commercial academic research, commercial perlu authorization | ONNX (perlu lisensi) | **Excluded untuk rilis komersial** kecuali ada lisensi tertulis dari InsightFace. Hanya boleh untuk eksperimen internal | github.com/deepinsight/insightface README, `server/LICENSING.md` |
| RetinaFace / BlazeFace (varian publik) | bervariasi | Belum terverifikasi per artifact; banyak turunan mewarisi data latih riset | ONNX/TFLite | Tidak masuk shortlist sampai lisensi artifact jelas | — |

Catatan: exposure keuntungan YuNet adalah lisensi yang jelas dan format ONNX; akurasi di kondisi 30–80 cm, sudut ±30°, dan low-light **harus diukur**, bukan diasumsikan setara SCRFD.

### 3.3 Face embedding

| Kandidat | Lisensi kode/artifact | Lisensi bobot | Dimensi / input | Status | Catatan |
|---|---|---|---|---|---|
| **AuraFace-v1** (`glintr100.onnx`, fal.ai) | Apache-2.0 (repo Hugging Face `fal/AuraFace-v1`) | Model card menyatakan Apache-2.0 dan dilatih pada data yang commercially and publicly available untuk penggunaan komersial | 512-d, ArcFace-style (preprocessing wajib diverifikasi dari model card) | **Kandidat utama bersyarat** | Ada diskusi komunitas yang meminta konfirmasi tertulis; sebelum rilis minta konfirmasi lisensi + simpan salinan LICENSE + SHA-256 artifact |
| **SFace 2021dec** (OpenCV Zoo) | Folder menyatakan Apache-2.0 | Apache-2.0 dideklarasikan, **tetapi** isu publik #313/#318 mempertanyakan provenance dataset latih dan otorisasi upstream; belum terjawab | 128-d, input 112×112; file fp32 ~38,7 MB (menurut isu #313) | **Kandidat sekunder — legal hold** | Jangan rilis sebelum klarifikasi tertulis dari pemelihara OpenCV Zoo/SFace authors |
| **MobileFaceNet** | Kode training umumnya MIT | **Tidak ada pretrained weights dengan lisensi komersial yang jelas**; bobot publik banyak dilatih pada CASIA-WebFace/WebFace4M/MS1MV2 yang berbatasan riset/non-komersial | 128–512-d (tergantung implementasi) | **Excluded** kecuali dilatih sendiri pada data berizin/berconsent | Bukan kandidat drop-in |
| **EdgeFace** (Idiap) | Kode riset | **CC BY-NC-SA 4.0 — non-commercial** | — | **Excluded** | Model card Hugging Face `Idiap/EdgeFace-*` |

Peringatan penamaan: `glintr100.onnx` di `fal/AuraFace-v1` mirip nama dengan model InsightFace (`glintr100` pada pack antelopev2). Jangan mengasumsikan bobot sama. Verifikasi SHA-256 dan asal artifact secara eksplisit.

### 3.4 Passive Presentation Attack Detection (PAD)

| Kandidat | Lisensi | Status | Catatan |
|---|---|---|---|
| **MiniFASNet** (`Silent-Face-Anti-Spoofing`, Minivision) | Repo Apache-2.0; bobot `2.7_80x80_MiniFASNetV2`/`4_0_0_80x80_MiniFASNetV1SE` | **Kandidat utama bersyarat — legal check** | Isu publik #146 dan #150 meminta izin bobot/training data untuk penggunaan komersial; belum ada jawaban yang terverifikasi. Minta klarifikasi tertulis sebelum rilis. Hanya PAD pasif, agregasi multi-frame wajib |
| DeepPixBiS / CDCN / varian riset lain | Bervariasi, kode publik | Tidak masuk shortlist | Bobot & data latih umumnya tidak punya lisensi komersial jelas |
| PAD komersial bersertifikat (mis. iBeta ISO/IEC 30107-3) | Kontrak berbayar | **Fallback** bila PAD open-source gagal gate APCER/BPCER | Perlu keputusan anggaran/procurement |

Batasan yang harus dinyatakan ke pemangku kepentingan: passive PAD berbasis RGB **tidak terbukti tahan semua serangan** (terutama video replay berkualitas tinggi, layar dengan refresh tinggi, atau masker cetak tertentu). Tidak ada klaim "spoof-proof". Selama attendance, **tidak ada** challenge aktif (kedip, toleh, buka mulut, gestur). Enrollment boleh memakai capture multi-pose tersupervisi.

### 3.5 Runtime inferensi

| Opsi | Lisensi | Kelebihan | Keterbatasan | Keputusan awal |
|---|---|---|---|---|
| **ONNX Runtime Android** | MIT | Mendukung model ONNX yang sudah tersedia; execution provider XNNPACK (CPU) dan NNAPI | NNAPI dideprekasi di Android 15 menurut dokumentasi Android; ukuran AAR perlu diukur | **Pilihan utama**: XNNPACK sebagai default; NNAPI hanya opsional per perangkat bila benchmark menunjukkan keuntungan |
| TFLite / LiteRT | Apache-2.0 | Ekosistem mobile matang | Perlu konversi model dan pengelolaan berbeda | Evaluasi fallback bila ORT gagal gate ukuran/latensi |
| TensorFlow.js WebView | Apache-2.0 | Sudah ada | Tidak deterministik, tidak cocok untuk 1:N 1.000 orang dan PAD | Ditinggalkan untuk inferensi biometrik terminal |

Sumber: onnxruntime.ai/docs (build Android, NNAPI EP, XNNPACK EP); developer.android.com/ndk/guides/neuralnetworks (NNAPI deprecated di Android 15). Dukungan minSdk ORT terhadap minSdk 26 aplikasi saat ini harus diverifikasi saat spike Fase 1.

## 4. Task 2 — Hardware Benchmark Plan

### 4.1 Perangkat uji (minimal 3 kelas, fisik)

| Kelas | Kriteria contoh | Status ketersediaan |
|---|---|---|
| Low-end | RAM 2–3 GB, SoC entry, Android 8–10 (API 26–29) | `PENDING` — belum ditetapkan |
| Midrange | RAM 4–6 GB, SoC menengah, Android 11–13 | `PENDING` |
| High-end / perangkat inventaris target | RAM 6–12 GB, SoC kelas atas, Android 14+ | `PENDING` |

Aturan:
- Jangan menyimpulkan performa low-end dari high-end. Semua model dan threshold diuji per kelas.
- Sertakan perangkat yang benar-benar akan dipakai perusahaan (minimal satu).
- Catat: merek, model, SoC, RAM, versi Android/API, resolusi kamera depan, dukungan NNAPI/GPU (informasi saja, bukan asumsi akselerasi).

### 4.2 Dataset dan skenario

Tujuan: 500–1.000 karyawan nyata sesuai skala operasional, dengan persetujuan (consent) dan prosedur penyimpanan data yang sah. Minimal yang perlu disepakati sebelum pengujian:
- Identitas uji: karyawan peserta nyata (bukan wajah sintetis untuk klaim akurasi operasional).
- Sesi per peserta: minimal 3 sesi berbeda hari/pencahayaan agar variasi intra-identitas terukur.
- Variasi: pencahayaan rendah/campuran/berlebih, jarak 30–80 cm, sudut wajah ±30°, kacamata, masker (jika relevan kebijakan), kualitas kamera berbeda.
- Serangan presentasi: foto cetak A4/glossy, foto di layar ponsel, video replay di layar ponsel/monitor, variasi kecerahan layar dan jarak. Minimal beberapa spesies serangan (mis. print, screen-photo, screen-video); jumlah sampel ditetapkan di protokol final.
- Data latih/lisensi: dataset uji tidak boleh dipakai untuk melatih ulang model tanpa izin dan tidak dicampur dengan data latih model.

Simpan hanya embedding, skor, dan metadata pada hasil benchmark; citra mentah tidak disimpan permanen tanpa persetujuan terpisah.

### 4.3 Metrik yang diukur

| Kategori | Metrik | Satuan |
|---|---|---|
| Latensi | Inisialisasi model (cold start), deteksi, alignment, PAD, embedding, matching 1:N, total pipeline | ms (p50, p95, p99) |
| Throughput | Frame analyzable per detik | fps |
| Memori | Peak PSS/Java heap/native saat idle & scanning; ukuran bola model di memori | MB |
| Ukuran | Ukuran APK + model + native lib; total download | MB |
| Termal/baterai | Suhu pasca 5/15 menit scanning; % baterai per jam; thermal throttling | °C / %/jam |
| Akurasi 1:N | FAR, FRR, ROC/DET, top-1/top-5, taraf ambang kandidat; perilaku top-2 margin | rasio |
| PAD | APCER per spesies serangan, BPCER, ACER, pada titik operasi BPCER tertentu (mis. BPCER 1%/5%) sesuai ISO/IEC 30107-3 | rasio |
| Robustness | Akurasi per kondisi low-light/jarak/sudut | rasio per bin |

Sumber definisi metrik: ISO/IEC 30107-3 untuk APCER/BPCER/ACER (ringkasan publik NIST / benchmark metadata; angka PAD tetap `PENDING`).

### 4.4 Prosedur pengukuran (reproduktif)

1. **Persiapan artifact**: catat nama model, versi, sumber URL, SHA-256, lisensi, preprocessing (warna BGR/RGB, ukuran input, normalisasi), runtime dan EP. Tolak artifact tanpa checksum.
2. **Warm-up**: inisialisasi session ONNX, lakukan N pemanasan, catat cold-start dari process start sampai session siap (p50/p95 dari 20 ulangan).
3. **Latensi**: jalankan minimal 100 iterasi valid per model per class setelah warm-up; gunakan timestamp monotonic; ukur tiap tahap terpisah dan total pipeline. Catat kondisi termal sebelum/sesudah.
4. **Inferensi kotak hitam**: CPU default; ukur XNNPACK dulu. Uji NNAPI/GPU hanya di perangkat yang menurut log ORT benar-benar mengaktifkan EP tersebut; jangan campur hasil antar EP.
5. **Akurasi 1:N**: bangun gallery dari embedding enrollment (mengikuti protokol enrollment supervised), probe dari seluruh sesi uji; hitung FAR/FRR sebagai fungsi threshold; laporkan kurva. Ambang tidak boleh diimplementasikan dari angka lama (98).
6. **PAD**: jalankan pipeline dengan agregasi multi-frame yang ditetapkan; hitung APCER per serangan dan BPCER pada bona-fide; laporkan confidence interval atau jumlah sampel.
7. **Endurance**: scanning 15–30 menit pada suhu ruang dan catat suhu/baterai/throttling.
8. **Offline & storage**: ukur ukuran DB SQLite terenkripsi untuk 1.000 employee × jumlah template per employee yang ditetapkan (mis. 2–3); ukur waktu full download dan incremental update.
9. **Ulangi** di ketiga kelas perangkat dan tiga ulangan untuk variasi.

### 4.5 Kriteria lulus (usulan — perlu persetujuan Anda)

Angka berikut adalah **usulan target**, bukan hasil:

| Gate | Usulan target awal | Catatan |
|---|---|---|
| Inisialisasi model | ≤ 2.000 ms cold start | Perlu kesepakatan UX |
| Latensi total pipeline per frame | p95 ≤ 150 ms pada midrange; ≤ 300 ms pada low-end | Tune setelah hasil nyata; target lama 60 ms belum terbukti di Android |
| Matcher 1:N 1.000 × 3 template 512-d | ≤ 10 ms p95 | Pengukuran native |
| Peak memori tambahan | ≤ 200 MB | Termasuk model & buffer |
| APCER pada BPCER 5% | ≤ 5% per spesies serangan (target) | Passive PAD tidak dijamin; keputusan gate setelah hasil |
| FAR 1:N | Ditetapkan setelah ROC dataset nyata | Jangan hardcode sebelum data |
| Stabilitas sync/offline | Lolos matriks kegagalan jaringan di dokumen sync | Fase 5 |

Kriteria dapat direvisi setelah hasil aktual; revisi dicatat di ADR.

### 4.6 Harness yang akan dibuat (Fase 1, belum sekarang)

- Aplikasi benchmark Android terpisah dari aplikasi produksi; Kotlin + CameraX + ONNX Runtime; tidak mengubah kode aplikasi yang ada.
- Input: model artifact + daftar berkas uji/embedding; output CSV berisi per-frame timestamp tiap tahap, skor, durasi, memori.
- Log device info + EP + SHA-256 model pada setiap run.
- Benchmark 1:N menggunakan vektor acak deterministik dan embedding nyata; hasil dilaporkan terpisah.

### 4.7 Status hasil (jangan diisi sebelum diukur)

| Metrik | Low-end | Midrange | High-end |
|---|---|---|---|
| Inisialisasi model | `PENDING` | `PENDING` | `PENDING` |
| Deteksi p95 | `PENDING` | `PENDING` | `PENDING` |
| Embedding p95 | `PENDING` | `PENDING` | `PENDING` |
| PAD p95 | `PENDING` | `PENDING` | `PENDING` |
| Total pipeline p95 | `PENDING` | `PENDING` | `PENDING` |
| Peak memori | `PENDING` | `PENDING` | `PENDING` |
| Ukuran APK+model | `PENDING` | `PENDING` | `PENDING` |
| APCER/BPCER | `PENDING` | `PENDING` | `PENDING` |
| FAR/FRR 1:N | `PENDING` | `PENDING` | `PENDING` |

## 5. Exit Criteria Phase 0

1. Dokumen ini, sync design, security review, dan ADR disetujui.
2. Lisensi artifact terpilih terverifikasi tertulis; tidak ada kandidat berstatus BLOCKED masuk rilis.
3. Benchmark plan disetujui; perangkat uji dan dataset ditetapkan.
4. Fase 1 baru dimulai setelah persetujuan eksplisit.
