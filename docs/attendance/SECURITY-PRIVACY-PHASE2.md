# Security & Privacy Update — Phase 2 Foundation

Melengkapi [SECURITY-PRIVACY-REVIEW.md](./SECURITY-PRIVACY-REVIEW.md) dan [CONSENT-PRIVACY-AND-RETENTION.md](./CONSENT-PRIVACY-AND-RETENTION.md). Phase 2 belum production-ready; tidak ada klaim jaminan absolut.

## 1. Admin Authentication & Session (Express + CI4)
- Password admin di-hash: Express `scryptSync` per-user salt (format `scrypt$salt$hash`), CI4 `password_hash(PASSWORD_DEFAULT)`; verifikasi constant-time (`timingSafeEqual` / `password_verify`). Tidak ada plaintext di kode/DB; seed admin dijalankan lewat CLI env.
- Session token acak 32 byte; disimpan sebagai SHA-256 hash di `admin_sessions`/`admin_sessions` MySQL; cookie `absensi_admin_session` `HttpOnly`, `SameSite=Strict`, `Path=/api/admin`, `Secure` bila `ADMIN_COOKIE_SECURE=true` atau production.
- Expiry default 3600s (`ADMIN_SESSION_TTL_SECONDS`), divalidasi server setiap request; sesi kedaluwarsa/tidak aktif dihapus. Logout menghapus sesi DB + cookie.
- Rate limit login Express 5 percobaan/10 menit per IP+email (in-memory); CI4 belum rate limit — TODO Phase 3 (catat known gap).
- CSRF: semua mutasi `/api/admin/*` wajib `X-CSRF-Token` cocok dengan token sesi (constant-time); login tidak butuh sesi; cookie tidak dikirim lintas path admin.
- Proteksi frontend bukan satu-satunya kontrol: semua route admin memanggil `guard()`/`requireAdmin` + permission di backend. Endpoint admin legacy Express (`/api/users`, `/api/stats`, GET `/api/attendance`, `/api/locations`, `/api/settings`) kini membutuhkan admin cookie; endpoint mobile legacy `/api/sync` dan `POST /api/attendance` tetap terbuka untuk APK lama dan wajib dipindah ke device auth Phase 3.

## 2. RBAC (server-side, Express `server/phase2/rbac.js`, CI4 `app/Libraries/Rbac.php`)
- `super_admin`: employees, enrollment, devices, attendance, audit, settings, templates.revoke, template_packages.read, admins.manage.
- `operator`: employees, enrollment (read/write/approve).
- `auditor`: read-only employees/enrollment/devices/attendance/audit/template_packages.
- Semua penolakan permission dicatat audit (`admin.permission.denied`), 403.
- Tidak ada permission ekspor embedding/template. Endpoint daftar template hanya metadata (versi/model/dimensi/status/waktu); embedding tidak dikembalikan ke browser/API admin. Embedding hanya ada di package terenkripsi transport untuk device approved (belum ada endpoint ekspor).

## 3. Device Authentication & Replay Protection
- Device key ECDSA P-256 non-exportable di Android Keystore; public key dikirim saat registrasi (diterima PEM/base64 DER), server memverifikasi curve `prime256v1` dan menyimpan PEM.
- Request signed canonical: method, path+query, timestamp, nonce, SHA-256 raw body; verifikasi signature SHA256withECDSA (Express `crypto.verify`, CI4 `openssl_verify`). Window timestamp ±300s; nonce unik per device/request di tabel `device_nonces`; replay → 401.
- Status lifecycle: pending approval tidak boleh mengambil data; revoked ditolak 403 untuk semua endpoint device (termasuk batch upload). Revocation tercatat audit.
- Belum ada mTLS/attestation hardware wajib; TLS + pinned public key package perlu deployment produksi. Production TLS belum dipasang di Phase 2.

## 4. Biometric Local Storage & Key Management
- SQLCipher `net.zetetic:sqlcipher-android:4.22.0`; passphrase acak 32 byte; dibungkus AES-256-GCM dengan key Android Keystore (StrongBox diminta, fallback TEE/software); hanya wrapper ciphertext tersimpan; raw key tidak pernah di disk.
- Instrumented test emulator membuktikan header SQLite plaintext tidak ada, passphrase salah gagal membuka, pending events bertahan pada TTL/revocation, key tetap dapat di-unwrap setelah TTL.
- Batasan tetap: perangkat rooted/compromised dapat membaca plaintext saat runtime (aplikasi harus mendekripsi untuk inferensi); Keystore/SQLCipher menaikkan biaya, bukan mencegah total. Tidak ada klaim sebaliknya.
- Template package server ditandatangani Ed25519 (Express `crypto` & CI4 `openssl`); verifikasi sisi Android belum diimplementasikan penuh (interface `TemplatePackageSyncClient`), jadi pull package produksi belum boleh diaktifkan.

## 5. Data Minimization & Privacy
- Enrollment baru: hanya descriptor hasil model terdaftar yang dikirim/diproses; raw frame tetap di memori klien lalu dibuang; backend menolak/mengabaikan field gambar. `enrollment_captures.descriptor` dikosongkan setelah approve/reject/cancel.
- Attendance device batch tidak menerima/menyimpan foto; kolom `photo` legacy tidak ditulis pada alur baru.
- Tidak ada data biometrik karyawan nyata dipakai di Phase 2; seluruh test memakai vektor sintetis/employee smoke.
- Consent record versioned wajib granted sebelum sesi enrollment; withdrawal endpoint tersedia dan diaudit.
- Admin dashboard sekarang memaksa login sebelum memuat data; menu difilter permission, tetapi backend tetap penentu.

## 6. Offline TTL Correction (berlaku)
- TTL (`offline_ttl_hours`, default 72, configurable 1–720) bukan hardcode final; disimpan di settings server & registry/config perangkat.
- Saat expired: blokir identifikasi/attendance baru; **tidak** menghapus pending events, sync_queue, database, atau kunci enkripsi; izinkan signed safe sync/recovery; wajib revalidasi server sebelum normal kembali.
- Tidak ada automatic destructive wipe. Revocation adalah state terpisah dan hanya menghapus template/employee lokal setelah respons `device_revoked` terverifikasi; pending events & key/DB dipertahankan untuk recovery.
- Batasan offline revocation tetap ada (tidak dapat menerima revocation saat offline sampai online atau TTL habis).

## 7. Risiko Tersisa / Known Gaps Phase 2
1. Model biometrik/PAD belum production-enabled; AuraFace/PAD belum tervalidasi fisik; MiniFASNet legal hold.
2. Legacy Express `/api/sync` + `POST /api/attendance` masih unauthenticated untuk APK lama; belum boleh dianggap target keamanan final.
3. CI4 rate limiting login & mTLS/attestation belum ada; TLS termination produksi perlu konfigurasi deployment.
4. Android package signature verification penuh & `TemplatePackageSyncClient` implementation belum ada.
5. Kiosk/Lock Task provisioning belum ada (opsional, tidak dipaksa ke perangkat pribadi).
6. CI4 belum menerima traffic; belum ada uji beban/perangkat fisik.
