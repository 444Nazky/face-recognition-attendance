# Absensi Face Recognition (Prototype Hari Ini)

Implementasi awal sesuai `prompts/Planning.md` dan `prompts/README.md`:

- **Aplikasi Mobile (Pengguna Personal)** di `/` — mode Guest, sinkronisasi manual, login lokal, absen masuk/pulang dengan **scan wajah real-time kamera depan di dalam aplikasi**.
- **Admin Dashboard** di `/admin` — daftarkan pengguna baru sekaligus pendaftaran wajah (3 sampel: depan, kiri, kanan) dengan kamera dalam aplikasi.
- **Server API** Node.js + SQLite (`node:sqlite`, tanpa dependensi native) di port `8081`.

> Scope hari ini: mobile khusus pengguna personal (1 akun) untuk menguji sistem face recognition + admin dashboard untuk registrasi pengguna & wajah. Mode Petugas Absen multi-orang, geofence GPS, ekspor Excel, dan update APK belum diimplementasikan.

## Menjalankan

```bash
npm install
npm run build
npm start
```

- Mobile: `http://localhost:8081/` (tampilan mobile-first; di desktop tampil dalam bingkai ponsel)
- Admin: `http://localhost:8081/admin` (otomatis diarahkan ke `https://localhost:8443/admin` untuk kamera)
- API: `http://localhost:8081/api/health`
- HTTPS kamera: `https://localhost:8443` (sertifikat self-signed dibuat otomatis di `data/certs/`)
- Ganti port: `PORT=8081 HTTPS_PORT=8443 npm start`
- Database SQLite otomatis dibuat di `data/absensi.db`. Hapus file itu untuk reset semua data.

### Demo Web Tanpa HP (kamera laptop)

Versi mobile yang sama bisa dicoba langsung di browser laptop tanpa APK/HP:

```bash
npm run demo
```

Buka `http://localhost:5173/` — tampil dalam bingkai ponsel dan tombol scan wajah memakai kamera laptop (browser mengizinkan kamera di `localhost`). Request `/api` diteruskan ke server Ubuntu `http://192.168.1.123:8081`; ganti target dengan `VITE_API_TARGET=http://IP:8081 npm run demo` bila IP server berubah. Membuka lewat `http://192.168.x.x:5173` dari perangkat lain tidak bisa membuka kamera karena bukan HTTPS/localhost — untuk itu gunakan APK, atau tunnel SSH `ssh -L 8081:localhost:8081 nazky@192.168.1.123` lalu buka `http://localhost:8081`.

### Akses dari HP di Wi-Fi kantor

Jalankan server di Ubuntu `192.168.1.123` (port 8081, container/host Node 22+), lalu buka `http://192.168.1.123:8081/`. Endpoint default mobile otomatis `http://192.168.1.123:8081/api` dan tetap bisa diubah di halaman **Server**.

**Penting soal kamera:** browser HP hanya mengizinkan kamera (`getUserMedia`) pada **HTTPS** atau **localhost**. Untuk HP inventaris, gunakan aplikasi Android hasil bungkus **Capacitor** (lihat bagian di bawah): WebView-nya memakai origin aman `https://localhost`, jadi kamera dalam aplikasi tetap bisa dibuka meski server LAN memakai HTTP. Untuk dashboard admin di browser, akses `/admin` otomatis dialihkan ke HTTPS port `8443` (terima peringatan sertifikat self-signed sekali saja). Jika membuka halaman mobile lewat browser HP `http://192.168.1.123:8081` biasa, kamera akan diblokir browser (aplikasi menampilkan pesan error yang jelas).

## Aplikasi Android (Capacitor)

Project native ada di folder `android/` (Capacitor 9, applicationId `com.karyamas.absensi`, appName **Absensi Karyamas**, versi `0.1.0`). Konfigurasi di `capacitor.config.json`: `cleartext: true` dan `allowMixedContent: true` agar WebView boleh memanggil API HTTP LAN, serta izin `CAMERA` di `AndroidManifest.xml` untuk `getUserMedia` kamera depan in-app.

- Di dalam aplikasi Android, endpoint default halaman Server otomatis `http://192.168.1.123:8081/api` (masih bisa diubah manual).
- Semua aset (JS bundle, model face-api) dibundel di dalam APK, jadi aplikasi tidak butuh internet untuk memuat UI/model.
- Build ulang setelah mengubah kode web:

```bash
npm run cap:sync          # build web + copy ke android/
npm run android:debug     # hasil: android/app/build/outputs/apk/debug/app-debug.apk
```

- Install ke HP (aktifkan USB debugging / izin install unknown apps):

```bash
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

- Atau unduh dari server intranet: `http://192.168.1.123:8081/release/absensi-karyamas-0.1.0.apk`.
- APK ini ditandatangani debug key (untuk pengujian internal). Saat ini belum ada pemeriksaan update APK otomatis di dalam aplikasi.

## Rilis di Server Intranet (Docker)

Aplikasi sudah berjalan di `nazky@192.168.1.123` pada port `8081` sebagai container Docker Compose (`absensi-face-app`, image `absensi-face-recognition:latest`) dengan volume data persisten `data/absensi.db` dan folder rilis `release/`.

- Mobile web: `http://192.168.1.123:8081/`
- Admin dashboard: `http://192.168.1.123:8081/admin` (otomatis diarahkan ke `https://192.168.1.123:8443/admin` agar kamera bisa dibuka)
- Health API: `http://192.168.1.123:8081/api/health`

- Unduh APK: `http://192.168.1.123:8081/release/absensi-karyamas-0.1.0.apk`

**Kamera admin lewat HTTPS self-signed:** saat pertama membuka `https://192.168.1.123:8443/admin`, Chrome menampilkan peringatan *Your connection is not private* / *Not secure*. Klik **Advanced** → **Proceed to 192.168.1.123 (unsafe)**, lalu izinkan kamera saat diminta. Peringatan ini hanya muncul sekali per browser. Sertifikat (SAN `192.168.1.123`, `localhost`, `ubuntu.local`, dan IP LAN lain) dibuat otomatis di `data/certs/` dan tidak ikut git. Port `8081` tetap HTTP untuk API mobile/APK dan unduhan APK; HTTPS hanya tambahan di port `8443`.

Server memakai clone git di `~/absensi-face-recognition` (bukan rsync). Update/deploy dari komputer dev:

```bash
git push origin main
ssh nazky@192.168.1.123 'cd ~/absensi-face-recognition && git checkout -- . && git pull --ff-only origin main && node ~/strip-absensi-comments.cjs && ./rebuild.sh'
```

- `~/absensi-face-recognition/rebuild.sh` — pull, strip komentar, build image, restart, cek health.
- `~/absensi-face-recognition/restart.sh` — restart container tanpa build.
- `~/strip-absensi-comments.cjs` — pembersih komentar source di server (wajib setelah pull).

Jika `192.168.1.123` menjawab "No route to host", ulangi perintah ssh dengan `nazky@ubuntu.local`. Data pengguna & absensi tersimpan di `~/absensi-face-recognition/data/absensi.db` di server (jangan dihapus saat deploy) dan folder `release/` dipakai untuk APK.

## Alur Mobile (sesuai permintaan)

1. Aplikasi mulai sebagai **Guest** (mode lihat-saja).
2. Buka tab **Server** → atur endpoint bila perlu → klik **Sinkronisasi**. Semua data ditarik manual dari server: username, password (hash + salt), face ID (128-d descriptor), pattern, profil, dan avatar. Tidak ada sinkronisasi otomatis.
3. Buka tab **Profil** → **Logout Mode Guest** → halaman **Login** utama → masukkan username & password (divalidasi dari data lokal hasil sinkronisasi).
4. Di **Beranda**, tombol awal tiap hari adalah **Absen Jam Masuk**. Klik → kamera depan dibuka di dalam aplikasi → wajah dideteksi real-time dan langsung dibaca otomatis (tanpa tombol jepret) → jika cocok, absen tercatat.
5. Setelah absen masuk 1x hari itu, tombol berubah menjadi **Absen Jam Pulang**. Klik → scan wajah → absen pulang tercatat.
6. Setelah absen pulang, tombol **tetap** "Absen Jam Pulang" (tidak kembali ke Absen Masuk). Reset ke **Absen Masuk** terjadi otomatis saat sistem mendeteksi tanggal sudah berganti (dicek berkala tiap 20 detik dan saat halaman dibuka).
7. Absensi disimpan lokal dan dikirim ke server; jika offline, ditandai tertunda dan ikut dikirim saat **Sinkronisasi** berikutnya.

## Alur Admin

1. Buka `/admin` → **Tambah Pengguna**.
2. Isi nama, username, password, jenis akun (Personal/Petugas), NIP, jabatan, departemen, pattern (opsional).
3. **Lanjut Daftarkan Wajah** → kamera depan terbuka di dalam aplikasi → tangkap otomatis 3 sampel (depan, kiri, kanan) → **Gunakan & Simpan Wajah**.
4. Pengguna + face descriptor tersimpan di server dan langsung bisa ditarik lewat Sinkronisasi di mobile.
5. Tombol **Perbarui Wajah** untuk enrollment ulang, **Edit** untuk ubah data, dan tab **Kehadiran** untuk melihat log masuk/pulang.

## API Singkat

| Method | Endpoint | Fungsi |
|---|---|---|
| GET | `/api/health` | Cek server |
| GET | `/api/sync` | Tarik semua data untuk sinkronisasi manual mobile |
| GET | `/api/users` | Daftar pengguna (tanpa hash password) |
| POST | `/api/users` | Buat pengguna + face descriptors |
| PUT | `/api/users/:id` | Ubah pengguna / perbarui wajah |
| DELETE | `/api/users/:id` | Hapus pengguna |
| GET | `/api/attendance?date=&username=&limit=` | Log kehadiran |
| POST | `/api/attendance` | Simpan absensi masuk/pulang |
| GET | `/api/stats` | Statistik ringkas |

Face recognition memakai `@vladmandic/face-api` (TinyFaceDetector + FaceLandmark68 + FaceRecognitionNet, model di `public/models/`). Matching memakai jarak Euclidean descriptor dengan ambang `0.55`.
