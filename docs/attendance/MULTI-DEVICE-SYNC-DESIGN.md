# Multi-Device Offline-First Synchronization Design

Status: **DESIGN — belum diimplementasikan.** Tanggal: 2026-12-18.

Konteks: sistem adalah **shared biometric attendance terminal** untuk banyak perangkat Android. Tidak ada perangkat tunggal "kiosk wajib". Device A, B, C yang berizin semuanya dapat mengenali karyawan yang sama secara offline. Backend adalah sumber kebenaran (source of truth).

## 1. Prinsip

1. **Semua perangkat berizin memegang salinan template seluruh karyawan aktif.** Tidak ada konsep "template milik Device A saja".
2. **Attendance diproses lokal** saat offline, diberi UUID global unik, disimpan provisional, dan masuk antrean sinkronisasi.
3. **Server otoritatif saat online** untuk validasi shift, penerimaan event, dan resolusi konflik. Klien hanya melakukan validasi lokal untuk UX dan antrean.
4. **Tidak ada login karyawan.** Karyawan cukup berdiri di depan kamera; identitas hasil 1:N.
5. **Tidak menyinkronkan foto mentah enrollment** secara default. Hanya embedding dan metadata yang diperlukan untuk identifikasi.
6. **Kiosk opsional.** Perangkat perusahaan boleh diberi Lock Task mode; perangkat pribadi berjalan normal dengan mode admin/maintenance terautentikasi terpisah.

## 2. Entitas dan Identitas

### 2.1 Perangkat

Setiap instalasi memiliki:
- `device_id` (UUID acak, dibuat saat instalasi).
- Pasangan kunci **ECDSA P-256** di Android Keystore (private key non-exportable; StrongBox bila tersedia, fallback TEE/software).
- `device_public_key` yang didaftarkan ke server.
- Status server: `pending_approval` → `approved` → `revoked`.
- Metadata: nama perangkat, tipe (`company` / `personal`), pemilik/penanggung jawab, `app_version`, `model_bundle_version`, terakhir terlihat.

### 2.2 Karyawan dan template

- `employee_id` stabil di server (UUID/internal ID).
- Metadata: nama, kode karyawan, departemen, status aktif.
- Template biometrik: `template_id`, `employee_id`, `model_id`, `embedding` (float32/format terdefinisi), `dimension`, `template_version`, `created_at`, `revoked_at`.
- Satu karyawan dapat memiliki beberapa embedding (hasil beberapa sesi enrollment) — jumlah maksimum ditentukan kebijakan dan diuji benchmark.
- **Model compatibility:** setiap template menyimpan `model_id` + `preprocessor_version`. Perangkat hanya memakai template dengan model yang didukung. Pergantian model = regenerasi template (re-enrollment) dan tidak mengonversi embedding lama.

## 3. Device Lifecycle

1. Instal → aplikasi membuat keypair Keystore + `device_id`; belum ada akses data biometrik.
2. Aplikasi menampilkan kode pendaftaran sekali pakai atau meminta admin menyetujui berdasarkan nama perangkat.
3. Perangkat mengirim `POST /device/register` berisi `device_id`, public key, informasi perangkat, kode/sesi pendaftaran.
4. Admin melihat daftar `pending_approval` di dashboard dan menyetujui (atau menolak). **Tidak ada persetujuan otomatis.**
5. Server menyimpan public key dan mengeluarkan konfigurasi perangkat (`device_config_version`, `offline_ttl_hours`, `kiosk_required`, batas template) serta izin mengunduh template package.
6. Perangkat mengunduh template package terverifikasi untuk pertama kali.
7. Sinkronisasi berkala: manifest → delta package → upload attendance queue → ack.
8. Admin dapat mencabut (revoke). Setelah itu server menolak permintaan sinkronisasi dan unduhan data perangkat tersebut.

**Batasan yang tidak bisa dihilangkan:** perangkat yang sedang offline tidak dapat menerima pencabutan seketika. Perilaku yang dipilih: `offline_ttl_hours` (konfigurasi server) — umur maksimum perangkat boleh memproses attendance sejak verifikasi server terakhir. Setelah TTL habis, perangkat masuk `LOCKED`: menolak attendance baru dan menghapus template/employee data lokal (lihat §7).

## 4. Distribusi Template Biometrik

### 4.1 Bentuk paket

- **Snapshot penuh** untuk registrasi pertama atau saat perangkat tertinggal terlalu jauh (`full_snapshot_required`).
- **Delta inkremental** berdasarkan `since_package_version`:
  - tambah/ubah employee + template baru,
  - nonaktifkan karyawan,
  - tombol hapus (`tombstone`) untuk template yang dicabut,
  - metadata versi dan kompatibilitas model.
- **Tanda tangan:** server menandatangani manifest + paket (Ed25519, signing key server; public key pinned di aplikasi). Perangkat memverifikasi signature dan SHA-256 setiap bagian sebelum menerapkan.
- **Anti-downgrade / rollback:** perangkat menolak `package_version` yang lebih kecil dari versi lokal kecuali paket full resmi dengan alasan dan signature valid. Server mengembalikan `410`/`full_sync_required` bila delta tidak bisa direkonsiliasi.
- **Versi kompatibilitas:** paket menyebut `min_client_version`, `supported_model_ids`, `schema_version`. Bila tidak cocok, perangkat tidak mengapply paket dan melapor error; admin mendapat peringatan.

### 4.2 Aturan penerapan atomik

1. Verifikasi signature & checksum.
2. Validasi skema dan model compatibility.
3. Terapkan ke tabel staging dalam satu transaksi SQLite (atau DB swap): employee upsert, tombstone delete, template replace berdasarkan `template_id`, update `package_version`.
4. Baru setelah commit, perangkat melapor `applied_package_version`.
5. Jika gagal di tengah: rollback transaksi, versi lokal tidak berubah, data lama tetap bisa dipakai sampai `offline_ttl`.

### 4.3 Privasi data

- Default: tidak mengirim foto wajah mentah ke perangkat maupun dari perangkat.
- Enrollment dilakukan di admin/dashboard dengan gambar diproses server-side; yang disinkronkan hanya embedding + metadata minimum.
- Karyawan nonaktif tetap memiliki tombstone agar perangkat menghapus template-nya.

## 5. Sinkronisasi Saat Online

Urutan per siklus (dipicu WorkManager + tombol manual di mode admin/maintenance):

1. **Device auth handshake**: kirim `device_id`, nonce, timestamp; server memverifikasi status approved dan menandatangani challenge atau meminta request bertanda tangan.
2. **Request bertanda tangan** untuk setiap panggilan: canonical method + path + SHA-256(body) + timestamp + nonce + `device_id` ditandatangani dengan private key ECDSA perangkat. Server cek status, signature, window timestamp, dan nonce belum pernah dipakai (anti-replay).
3. **Pull manifest**: `GET /sync/manifest?since=<package_version>&model_id=<...>` → `package_version` terbaru, info delta/full.
4. **Unduh & terapkan paket** (jika ada perubahan) sesuai §4.2.
5. **Upload attendance batch**: batch diberi `client_batch_id` UUID; event membawa `event_uuid`, `device_id`, `employee_id`, `type`, `event_at`, `time_source`, `clock_offset_ms`, `score`, `margin`, `pad_score`, `synthetic_provisional=1`.
6. **Server idempotency**: `(event_uuid)` unique; `(client_batch_id)` unique. Duplikat batch/event mengembalikan ack yang sama tanpa membuat data ganda.
7. **Server validation**: validasi jadwal/shift, kebijakan grace, konflik, dan tandai status event.
8. **Ack eksplisit** berisi hasil per `event_uuid` (`accepted`, `accepted_amended`, `duplicate`, `conflict_pending_review`, `rejected`). Perangkat menghapus dari antrean hanya setelah ack diterima.
9. Simpan `last_successful_server_time` dan `offline_ttl` dari respons.

### 5.1 Idempotensi & retry

- Antrean durable di SQLite: `sync_queue(id, event_uuid, payload, attempts, next_retry_at, last_error, status)`.
- Retry dengan exponential backoff + jitter; WorkManager constraint network connected; minimum backoff mengikuti batas WorkManager (10 detik) dan backoff dapat bertambah hingga batas yang disepakati. Tidak menghapus event sampai ack.
- Batch dapat gagal sebagian; server mengembalikan hasil per event; event yang gagal validasi tidak di-retry membabi buta melainkan ditandai untuk review.
- API tidak boleh mengembalikan 200 untuk kegagalan internal; ack harus eksplisit.

## 6. Attendance State Machine (lokal, deterministik)

Status event ditentukan jadwal karyawan (shift lokal yang tersinkron):
- `NOT_CHECKED_IN` → scan `in` valid → `CHECKED_IN` (event provisional).
- `CHECKED_IN` → scan `out` valid → `CHECKED_OUT`.
- Shift lintas tengah malam (crosses midnight) menggunakan `shift_id` + tanggal bisnis, bukan hanya tanggal kalender perangkat.
- Grace period masuk/pulang dari konfigurasi jadwal (`grace_in_min`, `grace_out_min`).
- Duplicate: scan jenis sama pada shift yang sama dalam batas dedupe ditolak sebagai `duplicate`/tidak membuat event baru; event sebelumnya tetap.
- Unknown face: tidak membuat event; tampilkan pesan dan kembali scanning.
- Ambiguitas: bila jarak kandidat terbaik vs kedua terlalu dekat (`margin` < threshold terkalibrasi), perlakukan sebagai unknown/needs retry; tidak memilih tebakan.

**Server-authoritative:** saat event diterima server, server dapat `accepted_amended` (mis. waktu dikoreksi karena clock manipulasi) atau `rejected` (di luar jadwal); perangkat menampilkan status final setelah sync. Event offline selalu `provisional` di perangkat sampai ack server.

### 6.1 Konflik multi-device (offline)

Contoh: Device A mencatat check-in waktu T1; Device B (offline) mencatat check-in untuk karyawan sama waktu T2. Aturan server:
- Semua event mentah **disimpan**, tidak pernah dibuang diam-diam.
- Server menetapkan event yang berlaku menurut aturan eksplisit (shift, waktu server-estimasi, urutan kedatangan) dan memberi status lain `conflict_pending_review`/`duplicate_superseded` dengan alasan tercatat di audit log.
- Event dengan `event_uuid` berbeda tetapi konflik membuat entri review di dashboard; admin dapat memutuskan. Tidak ada penghapusan senyap.
- Selisih jam perangkat dicatat; timestamp perangkat disimpan sebagai `client_event_at`, keputusan server memakai `server_received_at` + `clock_offset_at_sync` dan policy yang dapat diubah.

## 7. Offline Expiration dan Revocation

- `offline_ttl_hours` (default usulan `72`, **konfigurasi**, perlu persetujuan) dihitung dari `last_verified_at` yang ditetapkan server, disimpan dalam DB terenkripsi dan tidak dapat dimundurkan oleh clock perangkat (server time juga dicatat).
- Saat online lagi sebelum TTL habis: normal sync; TTL diperpanjang hanya setelah server memverifikasi device masih `approved`.
- Saat TTL habis atau server menjawab `revoked`:
  - Perangkat masuk `LOCKED`, menolak scan attendance baru.
  - Template biometrik + employee data lokal dihapus (SQLCipher key untuk tabel biometrik dihapus/di-rotate; file DB di-vacuum/remove).
  - Antrean attendance yang belum terkirim: kebijakan usulan — tetap dienkripsi dan dikirim **hanya** bila server masih mengizinkan upload `revoked`; tetapi spesifikasi menyatakan perangkat revoked tidak boleh sinkronisasi. Maka default: tidak dikirim otomatis, ditandai `orphaned`, dan hanya bisa diekstrak oleh admin dengan prosedur khusus/izin. **Perlu keputusan Anda.**
- Revocation juga menolak unduhan paket baru, ack upload baru, dan permintaan registrasi ulang (kecuali admin menyetujui re-enroll).
- Perangkat yang sudah di-root/compromised bisa saja telah mengekstrak template sebelum revoke — revocation tidak menghapus salinan yang sudah bocor.

## 8. Sequence Diagrams

### 8.1 Registrasi pertama (approval admin)

```mermaid
sequenceDiagram
  participant D as Device (app)
  participant K as Android Keystore
  participant S as Server/API
  participant A as Admin Dashboard
  D->>D: install, buat device_id (UUID)
  D->>K: generate ECDSA P-256 keypair (non-exportable)
  D->>S: POST /device/register (device_id, public_key, device_info, pairing_code/session)
  S->>S: simpan status pending_approval
  S-->>D: 202 pending (belum ada akses data)
  A->>S: lihat daftar pending, pilih perangkat, approve
  S->>S: status = approved, buat device_config_version
  D->>S: POST /device/handshake (challenge + signature)
  S-->>D: device_config (ttl, kiosk flag, batas)
  Note over D,S: perangkat belum punya template; lanjut 8.2
```

### 8.2 Unduhan awal database biometrik

```mermaid
sequenceDiagram
  participant D as Device
  participant S as Server/API
  D->>S: GET /sync/manifest?since=0&model_id=...
  S-->>D: package_version, full_snapshot_required=true, URL paket
  D->>S: GET paket + signature
  D->>D: verifikasi signature Ed25519 + checksum + model/schema compatibility
  D->>D: apply dalam satu transaksi SQLite (employees + templates + tombstones)
  D->>S: POST /sync/applied (package_version, device_id, signed)
  S-->>D: ack
  D->>D: siap attendance offline (provisional until sync)
```

### 8.3 Enrollment karyawan & update template

```mermaid
sequenceDiagram
  participant A as Admin Dashboard
  participant S as Server/API (source of truth)
  participant DB as MySQL
  participant D as Semua Device approved
  A->>S: enrollment supervised multi-pose + data karyawan
  S->>S: validasi kualitas, liveness enrollment, buat embedding + template_version
  S->>DB: simpan template (model_id, version), audit log
  S->>S: naikkan package_version; buat delta package bertanda tangan
  S-->>A: enrollment tersimpan
  D->>S: GET /sync/manifest (periodic/manual)
  S-->>D: ada delta (template baru/ubah/tombstone)
  D->>S: GET delta package
  D->>D: verifikasi signature, apply atomik, lapor applied
  S-->>D: ack
```

### 8.4 Check-in/check-out offline

```mermaid
sequenceDiagram
  participant E as Karyawan
  participant D as Device (CameraX + native pipeline)
  participant DB as SQLite lokal
  E->>D: berdiri di depan kamera
  D->>D: frame sequence -> detect -> align -> passive PAD -> embed -> 1:N match
  alt spoof / ambiguitas / unknown
    D-->>E: tampilkan hasil gagal/unknown, kembali scanning
  else wajah valid + PAD lolos + identitas yakin
    D->>D: state machine lokal (shift, grace, duplicate, check-in/out)
    D->>DB: INSERT attendance (event_uuid, provisional=1) + sync_queue
    D-->>E: tampilkan nama & hasil (provisional/offline)
    Note over D: tidak ada upload sampai sinkronisasi online
  end
```

### 8.5 Reconnection & sinkronisasi

```mermaid
sequenceDiagram
  participant D as Device
  participant S as Server/API
  D->>S: signed request + device_id (handshake)
  S->>S: verifikasi status approved, signature, nonce, timestamp
  D->>S: GET /sync/manifest?since=vN
  S-->>D: delta/full package (bila ada)
  D->>D: verifikasi + apply atomik
  D->>S: POST /sync/attendance (client_batch_id, events[])
  S->>S: idempotency check, validasi jadwal, deteksi konflik
  S-->>D: ack per event + server_time + offline_ttl
  D->>S: POST /sync/applied (package_version)
  D->>D: update status provisional -> accepted/amended/rejected, hapus antrean yang di-ack
```

### 8.6 Revocation perangkat

```mermaid
sequenceDiagram
  participant A as Admin
  participant S as Server/API
  participant D as Device
  A->>S: revoke device_id (alasan, audit log)
  S->>S: status = revoked; tolak handshake/sync/unduhan
  S-->>A: revoked
  alt perangkat online saat/berikutnya bicara
    D->>S: sync request
    S-->>D: 403 device_revoked
    D->>D: hapus template & employee lokal (kunci DB biometrik dihapus)
  else perangkat offline
    Note over D: tetap memakai data lama sampai offline_ttl habis (batasan tak terhindarkan)
    D->>D: TTL habis -> LOCKED, hapus template lokal
  end
```

## 9. Error & Conflict Matrix

| Situasi | Perilaku perangkat | Perilaku server |
|---|---|---|
| Network putus saat sync | tetap offline, retry backoff | — |
| Batch timeout setelah server simpan | retry batch yang sama | idempotent: `client_batch_id`/`event_uuid` mengembalikan ack sama |
| Template version lebih lama | apply delta jika compatible | kirim delta atau full |
| Signature package tidak valid | tolak, simpan versi lama, laporkan | log security event |
| Model tidak didukung | tolak package | arahkan admin update app/re-enroll |
| Karyawan dinonaktifkan | remove template, tolak scan baru | kirim tombstone |
| Revoke saat perangkat offline | berhenti di TTL lalu lock/wipe | tolak sync saat online |
| Device clock mundur | gunakan server offset, tandai tainted | validasi server time, tolak anomali ekstrem |
| Dua device event duplikat | semua terkirim | simpan semua mentah, pilih authoritative, tandai review |

## 10. Yang Perlu Keputusan Anda

1. Nilai `offline_ttl_hours` default dan apakah perangkat TTL-expired boleh upload antrean attendance lama atau tidak.
2. Perilaku setelah `revoked` terhadap antrean attendance yang belum terkirim.
3. Apakah skema signing request memakai mTLS juga atau cukup TLS + request signature Ed25519/ECDSA.
4. Apakah perangkat personal perlu enrollment perangkat oleh karyawan sendiri sebagai pengaju (`pending_approval`) atau hanya admin yang menambahkan.
