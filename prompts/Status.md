# Status Implementasi (16 Desember 2026)

## 1. Capacitor Android

- Capacitor 9 terpasang (`@capacitor/core`, `@capacitor/android`, `@capacitor/cli`), project native di `android/`.
- Application ID `com.karyamas.absensi`, nama aplikasi **Absensi Karyamas**, `versionName 0.1.0` / `versionCode 1`.
- `capacitor.config.json`: `cleartext: true` + `allowMixedContent: true` agar WebView boleh memanggil API HTTP LAN; izin `INTERNET` + `CAMERA` ada di `AndroidManifest.xml`.
- Di dalam APK, endpoint default halaman Server otomatis `http://192.168.1.123:8081/api`; di browser memakai origin halaman.
- Kamera tetap `getUserMedia` di dalam aplikasi (bukan aplikasi kamera bawaan); WebView Capacitor memakai origin aman `https://localhost`.
- Safe-area status bar sudah dipakai di `src/styles.css`, UI tidak tertutup status bar Android.
- API server mengirim header CORS untuk origin WebView `https://localhost`.

## 2. Rilis di server 192.168.1.123

- Deploy **berbasis git** (bukan rsync): clone di `~/absensi-face-recognition`, container Docker Compose `absensi-face-app`, restart policy `unless-stopped`, volume data `data/absensi.db` dan folder `release/`.
- Script server: `~/absensi-face-recognition/rebuild.sh` (pull + strip komentar + build + restart + health check) dan `restart.sh` (restart tanpa build); strip komentar memakai `~/strip-absensi-comments.cjs`.
- Port aktif: `8081` untuk mobile + API (HTTP, dipakai APK), `8443` untuk HTTPS self-signed (dipakai browser admin agar kamera diizinkan).
- URL aktif:
  - Mobile web: `http://192.168.1.123:8081/`
  - Admin dashboard: `http://192.168.1.123:8081/admin` → dialihkan otomatis (302) ke `https://192.168.1.123:8443/admin`
  - Health API: `http://192.168.1.123:8081/api/health`
  - Unduh APK: `http://192.168.1.123:8081/release/absensi-karyamas-0.1.0.apk` (9.996.969 byte; SHA-256 `cb7575ebb038cada9d9b6d39d44959b77ca3453e8fca076adfd2727fccbde938`)
- Database server saat ini kosong (0 pengguna, 0 absensi) dan siap dipakai mulai dari admin.
- Commit server terakhir: `77dcfc1` (LOCAL == ORIGIN di Ubuntu).

## 3. Demo web tanpa HP

- `npm run demo` menjalankan Vite di `http://localhost:5173/`; UI mobile tampil dalam bingkai ponsel dan kamera laptop dipakai untuk scan wajah (localhost = secure context).
- Proxy `/api` diarahkan ke server Ubuntu `http://192.168.1.123:8081` (bisa diganti dengan `VITE_API_TARGET=http://IP:8081 npm run demo`).

## 4. Verifikasi yang sudah dijalankan

- `npm run build` lulus; image Docker berhasil dibangun ulang di Ubuntu dan container `absensi-face-app` Up.
- `curl /api/health` OK di `8081` dan `8443`; mobile 200, admin 302 → HTTPS 200.
- APK debug terunduh 200 dan SHA-256 unduhan sama dengan file lokal; isi APK memuat permission `INTERNET` + `CAMERA`, label **Absensi Karyamas**, bundle web + model face-api.
- APK diuji di emulator Android 14 (API 34) via WebView DevTools: UI + safe-area benar, endpoint default native benar, sinkronisasi ke server LAN berhasil, login berhasil, tombol Absen Jam Masuk membuka kamera in-app (stream kamera depan aktif, model face-api termuat, loop deteksi berjalan tanpa error kamera).

## 5. Catatan / belum selesai

- Login admin dashboard **belum diimplementasikan**: `/admin` masih terbuka tanpa autentikasi. Kredensial acuan: `qnazky@proton.me` / `cupangkeju`.
- APK masih **debug-signed** untuk pengujian internal (bukan release-signed); belum ada cek/update APK otomatis di aplikasi, distribusi masih manual ke folder `release/`.
- Versi aplikasi masih `0.1.0` (`versionCode 1`); belum ada rilis APK baru setelah revisi.
- Pengujian baru di emulator; belum di HP inventaris fisik (kamera virtual emulator gelap saat headless, tetapi track kamera live).
- Kamera mobile lewat browser LAN (`http://192.168.1.123:8081`) tetap diblokir browser; gunakan APK, demo `localhost:5173`, atau tunnel SSH `ssh -L 8081:localhost:8081 nazky@192.168.1.123`.
- Sertifikat HTTPS `8443` self-signed, browser akan menampilkan peringatan sekali (terima lalu lanjut).
