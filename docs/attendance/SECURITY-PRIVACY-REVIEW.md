# Security and Privacy Review — Shared Biometric Attendance Terminal

Status: **REVIEW — belum ada perubahan kode.** Tanggal: 2026-12-18. Basis audit commit `fc6e779`.
Dokumen terkait: [Benchmark Plan](./PHASE-0-BENCHMARK-PLAN.md) · [Sync Design](./MULTI-DEVICE-SYNC-DESIGN.md) · [ADR](./ARCHITECTURE-DECISION-RECORD.md)

## 1. Ringkasan Eksekutif

Sistem ini memproses **data biometrik** (template wajah) dan memakai banyak perangkat Android, termasuk kemungkinan perangkat pribadi. Dua kesimpulan utama:

1. **Tidak ada jaminan absolut** bahwa template biometrik tidak bisa diekstrak dari perangkat yang sudah di-root/compromised. Enkripsi, Keystore, dan kiosk hanya menaikkan biaya serangan. Perangkat yang sah harus tetap dianggap bisa membuka data saat runtime karena aplikasi sendiri butuh plaintext untuk inferensi.
2. **Template biometrik adalah identifier permanen** — tidak bisa direset seperti password. Kebocoran template lebih berbahaya jangka panjang; perlakukan sebagai data sensitif dengan retensi minimal dan pemisahan akses.

## 2. Matriks Ancaman & Kontrol

Legenda: **G** = jaminan yang berusaha diberikan kontrol (masih bergantung platform); **M** = mitigasi yang hanya menaikkan kesulitan, bukan mencegah total.

| # | Ancaman / aset | Vektor | Kontrol yang diusulkan | Sifat |
|---|---|---|---|---|
| 1 | Template biometrik disalin dari storage | ADB/root, backup, akses file | SQLCipher dengan key di Android Keystore (StrongBox bila ada); backup Android dinonaktifkan (`allowBackup=false`, `dataExtractionRules`); tidak menyimpan foto mentah | M untuk rooted; G untuk akses file non-root/backup biasa |
| 2 | Ekstraksi kunci / DEK | Runtime hooking, root, eksploit | Key non-exportable Keystore; jangan pernah menulis raw DEK ke file/log; minimalkan waktu plaintext di memori; obfuscation tidak diandalkan | M |
| 3 | Template disadap saat inference | Root/emulator, debugger, memory dump | Deteksi root/emulator sebagai sinyal risiko (bukan blokir keras yang bisa di-bypass); integrity check APK; jangan klaim aman | M |
| 4 | Template diganti/di-poison (enrollment) | Admin/insider, sesi enrollment tidak tersupervisi | Enrollment hanya via admin terautentikasi, dual control untuk perubahan sensitif, validasi kualitas, audit log, template versioning + tanda tangan | G terhadap perubahan tanpa jejak; M terhadap insider berwenang |
| 5 | Template package dipalsukan | MITM, server palsu, file lokal dimodifikasi | Signature Ed25519 package + pinned public key; SHA-256 artifact; TLS; anti-downgrade; verifikasi sebelum apply atomik | G (dengan asumsi pinned key tidak berubah) |
| 6 | Replay request API | Rekam request valid | Timestamp + nonce + ECDSA request signature; server nonce cache & window; idempotency key tidak menggantikan auth | G dalam batas window; M terhadap compromised device |
| 7 | Perangkat tidak sah / sideload | APK modifikasi, device tak terdaftar | Registrasi device + approval admin; penolakan semua endpoint data untuk device pending/revoked; Play Integrity/attestation bila memungkinkan (opsional) | G untuk akses API; M terhadap APK modifikasi di perangkat rooted |
| 8 | Pencabutan perangkat | Perangkat offline lalu dipakai lagi | Offline TTL + lock/wipe lokal; revoke menolak sync; push revocation bila online | **Batasan:** perangkat offline tidak bisa dicabut seketika; M |
| 9 | Presentasi palsu (foto cetak, layar, video replay) | Serangan presentasi ke kamera | Passive PAD multi-frame + kualitas frame + threshold terkalibrasi; tidak ada klaim tahan semua | **M — bukan jaminan**; PAD pasif bisa ditembus serangan canggih |
| 10 | Manipulasi jam perangkat | Ubah tanggal/waktu untuk memalsukan absensi | Gunakan waktu server saat online; simpan clock offset; event attestation; server-authoritative validation + audit | G untuk validasi server; M untuk keputusan lokal |
| 11 | Modifikasi database lokal | Root, sqlite CLI, ADB | SQLCipher; integrity check hash/tanda tangan record tertentu; deteksi DB dimodifikasi → kunci/wipe | M |
| 12 | Rekam data biometrik saat runtime | Root, debugger | Minimalkan window; tidak menyimpan plaintext di disk; tidak ada log embedding | M — tidak bisa dijamin pada perangkat compromised |
| 13 | Akses admin dashboard | Browser LAN | Wajib login admin (saat ini **belum ada** — release blocker), session HTTPS, CSRF/CORS ketat, MFA bila tersedia, role-based access, audit log | G untuk akses tanpa kredensial; M untuk pencurian sesi |
| 14 | Sniffing LAN | Wi-Fi bersama | TLS wajib untuk API produksi; certificate pinning atau CA internal terpercaya; jangan HTTP cleartext untuk data biometrik | G terhadap pasif; M jika endpoint client compromised |
| 15 | Kebocoran lewat log/error | Log server/aplikasi | Redaksi embedding, kunci, token; log hanya event ID & status; error generik | G bila diterapkan dan diuji |
| 16 | Duplicate/conflict data | Multi-device offline | Idempotency event UUID, semua konflik disimpan + review admin (lihat sync design) | G untuk integritas data |
| 17 | Kehilangan perangkat | Pencurian, hilang | Enkripsi at rest, layar kunci perangkat, revoke + remote wipe key; TTL offline | M (perangkat bisa di-root sebelum revoke) |
| 18 | Penyalahgunaan data pribadi | Akses HR/admin berlebihan | Least privilege, audit akses, retensi terbatas, consent enrollment, kebijakan privasi | M — tergantung tata kelola |

## 3. Tinjauan per Area

### 3.1 Enkripsi data biometrik
- SQLCipher Community Edition berlisensi BSD-style (dari Zetetic); Android wrapper `sqlcipher-android` juga BSD-3-Clause-style menurut sumber Zetetic/GitHub. AES-256 untuk database.
- Kunci database (DEK) dibuat acak per instalasi, dibungkus oleh key Android Keystore (AES-GCM). Keystore key non-exportable (lihat Android Keystore documentation); StrongBox tersedia API 28+ pada perangkat yang mendukung, dengan fallback TEE/software.
- Backup otomatis Android harus dimatikan untuk data biometrik; exclude DB dan preferensi sensitif dari cloud backup.
- **Batas:** saat aplikasi berjalan dan melakukan match, embedding harus didekripsi/dibaca di memori proses. Proses yang dikompromikan dapat menyalinnya. Enkripsi melindungi data at-rest dari akses file/backup biasa dan menaikkan biaya serangan rooted.

### 3.2 Manajemen kunci perangkat
- Keypair device ECDSA P-256 di Keystore; private key tidak pernah keluar perangkat; server hanya menyimpan public key.
- Kunci session/TLS mengikuti platform; tidak ada secret bersama statis dalam APK.
- Rotasi: bila key rusak, perangkat harus re-register dan disetujui ulang admin; template tidak otomatis berpindah.
- Attestation: key attestation/Play Integrity dapat dipakai untuk menaikkan keyakinan, tetapi tidak semua perangkat mendukung dan tidak boleh jadi syarat tunggal yang memblokir perangkat lama.

### 3.3 Rooted-device threat model
- Asumsi: pada perangkat rooted dengan akses aplikasi, penyerang dapat membaca memori, memanggil fungsi app, mengekstrak model, dan menyalin template selama aplikasi memprosesnya.
- Mitigasi yang mungkin: deteksi root/emulator, integrity check, pembatasan debugging (`android:debuggable=false`), Play Integrity, kiosk untuk perangkat perusahaan. Semua **hanya mitigasi**; bukan jaminan.
- Karena itu: jangan menaruh data biometrik lebih banyak dari yang diperlukan; tidak menyimpan foto mentah; rotasi/cabut template bila ada indikasi kebocoran.

### 3.4 Risiko ekstraksi template dari perangkat
- Skenario: perangkat pribadi di-root → database diekstrak → template embedding dicuri.
- Embedding sulit direkonstruksi menjadi wajah secara langsung, tetapi tetap merupakan identifier biometrik yang dapat dikorelasikan/abuse. Perlakukan sebagai sensitif.
- Kontrol: enkripsi at-rest, minimisasi jumlah template lokal, revoke cepat, TTL offline, penghapusan saat revoke/logout, audit akses.

### 3.5 Autentikasi API & replay
- API saat ini **tanpa autentikasi** (CORS `*`, endpoint admin terbuka). Itu blocker rilis.
- Usul: semua endpoint device memerlukan request signature ECDSA + `device_id` approved + timestamp + nonce; endpoint admin memerlukan session login + CSRF protection; TLS wajib untuk produksi.
- Replay: nonce disimpan dalam cache ber-TTL > window timestamp; permintaan dengan nonce berulang ditolak; idempotency untuk batch attendance adalah lapisan terpisah (retry sengaja diizinkan, tetapi payload sama).
- Admin login: kredensial admin awal yang diberikan pengguna harus diganti, disimpan sebagai hash bcrypt/argon2 (bukan plaintext), dan tidak boleh pernah dikirim balik atau ditulis ke log/dokumen. Catatan: audit sebelumnya mencatat dashboard admin belum punya login; implementasinya menunggu keputusan Anda.

### 3.6 Pencabutan perangkat
- Efek server: status `revoked` → tolak handshake, manifest, package, upload. Audit log mencatat siapa/kapan/alasan.
- Efek perangkat saat online: terima 403 → hapus template + employee + kunci DB biometrik.
- Perangkat offline: tidak tahu dicabut sampai online atau `offline_ttl_hours` habis (lihat sync design). Ini batasan tak terhindarkan, bukan bug.
- Perangkat revoked yang ingin diaktifkan lagi harus melalui approval admin eksplisit (bukan otomatis melonggarkan status).

### 3.7 Penghapusan data lokal
- Hapus = hapus file SQLite/WAL/SHM + hapus/dekripsi key Keystore (rotate key) + clear cache + tidak ada salinan model output di memori persisten.
- Pada flash Android, secure erase fisik tidak dapat dijamin (wear leveling); enkripsi kunci membuat sisa blok tidak terbaca setelah key dihapus (crypto-shredding), dengan asumsi key benar-benar tidak tersalin ke luar perangkat.
- Revocation/wipe tidak dapat menarik template yang sudah lebih dulu diekstrak.

### 3.8 Retensi citra mentah
- Rekomendasi: **tidak menyimpan citra wajah mentah** di server maupun perangkat setelah enrollment.
- Saat ini server menyimpan `attendance.photo` base64 — harus dihentikan/dihapus pada migrasi (dengan persetujuan; jangan hapus data produksi tanpa persetujuan Anda).
- Enrollment supervised boleh memproses frame di memori untuk menghasilkan embedding; bila audit visual diperlukan, simpan versi terenkripsi dengan retensi terbatas dan persetujuan eksplisit.

### 3.9 Hak akses administrator
- Saat ini dashboard `/admin` terbuka tanpa login. Wajib ditambah autentikasi sebelum rilis (meskipun fitur lain ditunda sesuai permintaan Anda sebelumnya).
- Pisahkan peran minimal: super admin (kelola perangkat/admin), operator enrollment, auditor (baca log). Least privilege, password hashing kuat (bcrypt/argon2), rate limit login, session expiry, HTTPS.
- Semua aksi sensitif (enrollment, perubahan template, approve/revoke device, hapus karyawan) masuk audit log append-only (hash chain atau penyimpanan terpisah dengan proteksi write-once).

### 3.10 Audit log
- Catat: `actor`, `action`, `target_type/id`, `device_id`, `timestamp_server`, `result`, `reason`, `ip` (minimal).
- Jangan pernah mencatat embedding, foto, token, atau password.
- Lindungi dari modifikasi: append-only, pemeriksaan integritas berkala.

## 4. Jaminan vs Mitigasi (ringkas untuk komunikasi risiko)

| Klaim | Jenis |
|---|---|
| "Tanpa login admin, data tidak bisa diakses lewat dashboard" | Tidak benar saat ini; harus ditambahkan autentikasi |
| "Template terenkripsi tidak bisa dibaca tanpa kunci Keystore" | Sebagian — berlaku untuk akses file/at-rest; bukan jaminan saat aplikasi berjalan di perangkat rooted |
| "Passive PAD mencegah semua spoofing" | **Tidak benar**; hanya menaikkan biaya serangan |
| "Revocation langsung berlaku di semua perangkat" | Tidak benar untuk perangkat offline; dibatasi TTL |
| "Kiosk menjamin aplikasi tidak bisa keluar" | Hanya bila perangkat diprovision sebagai Device Owner/Lock Task dan tidak di-root |
| "Server-authoritative mencegah manipulasi lokal" | Berlaku setelah sync; kejadian offline tetap provisional dan dapat direview |

## 5. Kebijakan yang Perlu Keputusan Anda

1. Kredensial admin awal dan mekanisme login admin (wajib sebelum rilis).
2. Retensi citra/embedding: lama penyimpanan, kebijakan consent, dan apakah `attendance.photo` lama dihapus.
3. Default `offline_ttl_hours` dan perilaku antrean pada perangkat revoked.
4. Apakah perangkat pribadi memerlukan persetujuan tambahan (mis. kebijakan BYOD) atau admin cukup approve di dashboard.
5. Kebijakan audit log dan siapa saja yang boleh mengaksesnya.
