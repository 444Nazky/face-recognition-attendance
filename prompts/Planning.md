# Planning: Absensi Face Recognition

> Status: **PLANNING** - belum ada kode. Revisi dulu sebelum eksekusi.
> Sumber desain: `design/absensi-mockup.html` (pengguna, 12 layar),
> `design/absensi-petugas.html` (petugas, 8 layar), `design/admin-dashboard.html`
> (admin, 6 halaman). Ketiganya sudah siap import Figma (tanpa `zoom`, grid tetap,
> gambar inline).

## 1. Scope Final

| Bagian | Isi |
|---|---|
| Mobile | React + Ionic + Capacitor (Android) - 13 layar pengguna, 9 layar petugas |
| Admin | CodeIgniter + MySQL - 6 halaman (Ringkasan, Kehadiran, Karyawan, Shift & Lokasi, Rekap & Ekspor, Pengaturan) |
| API | REST API mobile (auth + device binding, bootstrap/sync petugas, absensi, riwayat, master shift & geofence) |
| Update APK | Self-hosted dari server intranet (tanpa Play Store), lihat bagian 8 |

Sudah **dihapus total** dari scope: Izin/Cuti, Mode WFA/Dinas Luar, Persetujuan (Approval),
termasuk tab & kolom terkait di admin.

## 2. Keputusan Terkunci

- Dua jenis akun: **Personal** dan **Petugas Absen**.
- Mode Petugas: 1 akun bisa mengabsenkan banyak orang (masuk & pulang); nama orang yang diabsen dikenali otomatis via scan wajah (tampil di layar sukses), tanpa ganti akun.
- Aturan tombol absen: tiap ganti hari reset ke **Absen Jam Masuk**; setelah absen masuk 1x di hari itu tombol jadi **Absen Pulang**; klik Absen Pulang **tidak** mengembalikan ke Absen Masuk (reset hanya saat beda hari).
- Guest: semua halaman bisa dilihat, aksi diblokir toast `"Masuk dulu untuk <aksi>."`; tombol absen digembok abu-abu; **hanya halaman Server** yang aktif (ubah URL, Simpan & Terapkan, Sinkronisasi).
- Alur manual: HOME -> Server -> Sinkronisasi (tarik username, password, face ID, pattern dari server) -> Profil -> logout Guest -> Login utama (username + password).
- Akun demo preview: `personal/111111`, `petugas/11111`.
- Istilah baku UI: **Absen Masuk**, **Absen Pulang**, **Guest**.

## 3. Infrastruktur Server Intranet

Hasil pengecekan langsung (SSH, 16 Des 2026):

| Item | Hasil |
|---|---|
| Akses | `ssh nazky@192.168.1.123` (key auth). `root` ditolak (publickey/password). |
| OS / Host | Ubuntu 26.04.1 LTS, x86_64, hostname `ubuntu` |
| RAM / Disk | 14 GiB / 468G (384G kosong) |
| Terpasang | Node v22.22.1, npm 9.2.0, Docker 29.1.3, git 2.53.0 |
| Belum terpasang | PHP, MySQL/MariaDB, nginx/apache, composer |
| Layanan aktif | Stack Trip-Angkutan via Docker Compose |

Stack Trip-Angkutan yang sedang jalan di server:

| Container | Isi | Port |
|---|---|---|
| `trip-web` | Web statis | `:8000` |
| `trip-api` | Intranet API | `:3000` |
| `trip-db` | PostgreSQL 16 | internal |
| `trip-rest` | PostgREST | internal |
| `trip-db-backup` | Backup harian DB | - |

Implikasi untuk G-trip:
- **Port 3000 dan 8000 sudah dipakai.** Admin/API baru harus pakai port lain (usul: admin `8080`, API `8081`, MySQL internal di jaringan Docker).
- Pola deploy yang sudah terbukti: **Docker Compose + volume + container backup** (sama seperti Trip-Angkutan).
- PHP/MySQL belum ada di host; opsi paling konsisten: jalankan **PHP (CodeIgniter) dan MySQL sebagai container** dalam satu `docker-compose.yml` baru, database menyimpan volume di Ubuntu.
- **Database berjalan di Ubuntu**, bukan di BlackArch (mesin dev hanya untuk menulis kode).

## 4. Struktur Proyek Usulan (mengikuti Trip-Angkutan)

```
G-trip/
  src/                    # app Ionic React (mobile) - pola Trip-Angkutan
  server/
    admin/                # CodeIgniter (dashboard web + auth session)
    api/                  # REST API mobile (token auth) - bisa satu app CI
    db/                   # schema.sql + migrations
  design/                 # mockup HTML (absensi-mockup, absensi-petugas, admin-dashboard)
  docs/                   # API-CONTRACT.md, planning
  docker-compose.yml      # web/admin/api/mysql/db-backup
```

## 5. Rencana Deployment Intranet

1. Repo G-trip di-pull di Ubuntu (`git clone` / `git pull`).
2. `docker compose up -d` (admin, api, mysql, backup).
3. Endpoint mobile default menunjuk ke IP intranet server, mis. `http://192.168.1.123:8081/api` (port final belum diputuskan).
4. Database MySQL di container dengan volume + backup harian.
5. Device Android terhubung ke Wi-Fi kantor untuk akses intranet.

## 6. Admin Dashboard (6 Halaman)

1. **Ringkasan** - kartu hadir/terlambat, grafik 7 hari, komposisi, aktivitas terbaru, panel perhatian.
2. **Kehadiran** - log masuk/pulang, filter status, drawer detail (selfie, match score, lokasi, perangkat).
3. **Karyawan** - master data, status perangkat & enrollment wajah, pencarian, tambah/edit.
4. **Shift & Lokasi** - daftar titik kantor, radius geofence (1 aktif per cabang), master shift.
5. **Rekap & Ekspor** - filter periode/departemen/cabang/karyawan, ringkasan, ekspor `.xlsx` siap payroll.
6. **Pengaturan** - endpoint server + tes koneksi, keamanan absensi, mode gelap/terang, kebijakan waktu (`Asia/Jakarta`).

## 7. Kontrak API (ringkas, detail di `docs/API-CONTRACT.md`)

- `POST /api/auth/login` + device binding
- `GET /api/officers/bootstrap` (tanpa auth, untuk sync awal dari Guest)
- `GET /api/server-time`
- `POST /api/attendance` (jenis: masuk/pulang, koordinat, selfie, match score)
- `GET /api/attendance/history`
- `GET /api/shifts`, `GET /api/geofences`
- Kode error: `400`, `401`, `403`, `422`

## 8. Fitur: Update APK Self-Hosted (tanpa Play Store)

> Prompt siap eksekusi. Placeholder diisi sesuai stack: aplikasi **Absensi Face Recognition**, client **Capacitor + Ionic React**, server **CodeIgniter (PHP 8.1+)**, database **MySQL**.

Buatkan sistem "Custom Self-Hosted APK Update System" untuk aplikasi Android **Absensi Face Recognition** berbasis **Capacitor + Ionic React**.

Tujuan: aplikasi bisa mengecek, mengunduh, memverifikasi, dan memasang APK baru langsung dari server intranet sendiri (192.168.1.123), tanpa Play Store.

### 8.1 Server API

Gunakan **CodeIgniter (PHP 8.1+)** dan database **MySQL**. Sediakan endpoint:

- `GET /api/app-version?current=<versi-terpasang>` →
  `{ "latestVersion": "1.2.3", "updateAvailable": true, "isForceUpdate": false, "downloadUrl": "/api/app-download/1.2.3", "releaseNotes": "...", "apkSize": 16438435, "apkHash": "<sha256-hex-64>", "minVersion": null, "releaseDate": "ISO-8601" }`
- `POST /api/publish-version`
  - Wajib header `X-Publish-Secret` **dan** Bearer token admin.
  - Terima APK (base64/multipart), `version`, `releaseNotes`, `isForceUpdate`, `minVersion`, `apkVersionName`, `apkVersionCode`.
  - Baca `versionName`/`versionCode` asli dari APK memakai **aapt2**.
  - Tolak jika `versionName` tidak sama dengan versi yang dikirim.
  - Tolak jika `versionCode` lebih kecil/sama dengan rilis sebelumnya.
  - Hitung SHA-256 dan ukuran file di server, simpan APK sebagai `app-<versi>.apk`, lalu simpan metadata ke tabel `app_releases`.
  - Jangan pernah menerbitkan ulang `versionCode` yang sama dengan isi berbeda.
- `GET /api/app-download/:version`
  - Kembalikan APK dengan `Content-Type: application/vnd.android.package-archive`.
  - `Content-Disposition: attachment; filename="app-<versi>.apk"`.
  - `Cache-Control: no-store`, dukung `HEAD`.
  - Versi tidak ada → 404 JSON, bukan HTML.
- `GET /api/release-notes/:version`
- `POST /api/report-version` (opsional, catat versi per device)

Tabel `app_releases` minimal: `id, version, version_code, apk_filename, apk_size, apk_hash, release_notes, is_force_update, min_version, published_at`.

### 8.2 Client Android

Alur:
1. Baca versi terpasang dari native `App.getInfo()`, bukan localStorage.
2. Panggil `/app-version?current=<versi-native>`.
3. `updateAvailable=false` → tampilkan "sudah versi terbaru".
4. Ada update → unduh ke `Directory.Data/updates/app-<versi>.apk`.
5. Hitung SHA-256 hasil unduhan dan bandingkan dengan `apkHash` server.
6. Hash cocok → buka installer Android. Tidak cocok → hapus file, tampilkan error, jangan tawarkan tombol Pasang.
7. Jangan menulis versi baru ke storage sebelum APK benar-benar terpasang. Setelah aplikasi aktif lagi, baca `App.getInfo()`; versi naik berarti update berhasil.

Ketentuan teknis:
- Verifikasi hash per potongan 512 KB memakai `Filesystem.readFileInChunks`, bukan `Filesystem.readFile` untuk file 16 MB.
- Jika plugin lama belum punya `readFileInChunks`: fallback `readFile` hanya untuk file kecil + pesan error jelas.
- `DownloadFile` bisa mengembalikan URI absolut. Simpan & baca APK dengan path relatif yang sama; jangan campur URI dengan `Directory.Data`.
- Gunakan FileProvider + Intent `ACTION_VIEW`: MIME `application/vnd.android.package-archive`, `FLAG_GRANT_READ_URI_PERMISSION`.
- Tangani izin "Install unknown apps" dan `REQUEST_INSTALL_PACKAGES`.
- State: `idle, checking, downloading, ready, installing, up-to-date, error`.
- Retry unduhan maksimal 3 kali dengan backoff.
- Pesan spesifik: jaringan, hash mismatch, storage penuh, installer gagal, versi belum berubah setelah instalasi.

### 8.3 Keamanan

- Produksi wajib HTTPS.
- Publish hanya dengan secret server + sesi admin.
- Jangan aktifkan bypass admin di produksi.
- Hash SHA-256 hanya untuk integritas; keaslian APK tetap dari signature Android dan HTTPS.
- Batasi ukuran upload, rate limit publish, validasi semver.
- Jangan percaya `versionName` dari nama file; baca dari isi APK.

### 8.4 Aturan Rilis

- Setiap rilis wajib menaikkan `versionName` dan `versionCode`.
- Perbaikan bug updater wajib menaikkan `versionCode` (memperbaiki file dengan `versionCode` lama tidak menjangkau perangkat yang sudah memasang build lama).
- Aplikasi lama dengan bug verifikasi tidak bisa memperbaiki dirinya sendiri; siapkan jalur install manual satu kali.
- Uji rilis dari versi sebelumnya, bukan hanya dari build baru.

### 8.5 Acceptance Test

- Publish `1.0.0`, lalu `1.0.1`.
- Client `1.0.0` mendeteksi update, mengunduh, hash cocok, dan memasang.
- Setelah dibuka ulang, client membaca `1.0.1` dan `updateAvailable=false`.
- APK dengan hash salah ditolak dan file dihapus.
- Publish dengan `versionName`/`versionCode` tidak cocok ditolak server.
- Publish ulang `versionCode` yang sama ditolak.
- Force update memaksa client tidak bisa melewati update.

### 8.6 UI di Aplikasi

Halaman **Pengaturan** (mockup: `design/absensi-mockup.html`, layar 12):
- Kartu "Pembaruan Aplikasi": versi terpasang, versi tersedia, ukuran APK, release notes, progress bar, status verifikasi, tombol Unduh & Pasang → Pasang APK → Sudah versi terbaru.
- State yang ditampilkan: update tersedia, mengunduh, terverifikasi, terpasang, error.

## 9. Definition of Done

- [ ] 13 layar pengguna + 9 layar petugas + 6 halaman admin berjalan.
- [ ] Guest mode & guard aksi sesuai aturan.
- [ ] Mode Petugas multi-absen dengan nama auto-dikenali.
- [ ] Tombol absen harian reset sesuai aturan.
- [ ] Tidak ada fitur Izin/Cuti/WFA/Persetujuan di kode mana pun.
- [ ] Update APK self-hosted: cek versi, unduh, verifikasi SHA-256, pasang, dan state UI lengkap.
- [ ] Ekspor `.xlsx` berfungsi.
- [ ] Deploy intranet di Ubuntu jalan via Docker Compose.

## 10. Pertanyaan Terbuka

1. Nama project: "G-trip" sama dengan app Trip-Angkutan yang sudah ada - ganti nama atau tetap?
2. CodeIgniter versi berapa (4 terbaru, atau mengikuti CI 2.2.4 seperti admin Trip lama)?
3. Port final untuk admin & API mobile?
4. MySQL versi berapa (8.0 / 8.4)?
5. Mobile dan admin dalam satu repo `G-trip` atau dua repo?
6. `aapt2` (Android build-tools) belum ada di server Ubuntu - install di host atau dalam container publish?
7. Produksi wajib HTTPS: pakai sertifikat self-signed intranet atau HTTP + signature APK saja?

## 11. Riwayat

| Tanggal | Catatan |
|---|---|
| 2026-12-15 | Planning awal: stack, scope, 2 jenis akun, aturan tombol harian. |
| 2026-12-16 | Cek server intranet 192.168.1.123: Ubuntu 26.04.1, Docker, Node 22; Trip-Angkutan jalan di port 3000/8000. Planning deployment intranet + struktur proyek G-trip ditambahkan. |
| 2026-12-16 | Tambah fitur Update APK self-hosted (Capacitor + Ionic React, CodeIgniter, MySQL) + layar Pengaturan di mockup pengguna (13 layar) dan petugas (9 layar). |
