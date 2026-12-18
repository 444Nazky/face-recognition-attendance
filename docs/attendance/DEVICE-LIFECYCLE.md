# Device Lifecycle & Multi-Device Synchronization (Phase 2 Foundation)

Implementasi: backend Express `/api/device/*` (`server/phase2/deviceRoutes.js`), CI4 `app/Controllers/Api/DeviceController.php`, Android `DeviceIdentity`, `TerminalDatabase`, `TerminalSyncManager`, `SyncWorker`, `BiometricTerminalPlugin`, admin `DevicesPage`.

## 1. Lifecycle
1. **Install**: app membuat `deviceId` (`device-<uuid>`) dan keypair ECDSA P-256 non-exportable di Android Keystore (`DeviceIdentity`).
2. **Register**: `POST /api/device/register` `{deviceId, name, ownerType: company|personal, ownerLabel?, publicKey (base64 X.509 DER atau PEM), platformInfo, appVersion}` → status `pending_approval`. Registrasi ulang dengan key sama idempoten; key berbeda untuk deviceId sama ditolak `409`.
3. **Approval admin**: `POST /api/admin/devices/:id/approve` (permission `devices.manage`) → `approved`. Tanpa approval, request signed ditolak `403 device_pending_approval`.
4. **Signed request**: setiap request `/api/device/config`, `/api/device/template-package`, `/api/device/attendance/batch` membawa `X-Device-Id`, `X-Device-Timestamp`, `X-Device-Nonce`, `X-Device-Signature` (ECDSA SHA-256 canonical; lihat API-CONTRACTS). Nonce disimpan unik (replay ditolak), timestamp window ±5 menit.
5. **Config & template snapshot**: perangkat approved menarik `/api/device/config` (offline TTL, model registry, packageVersion, `kioskModeRequired:false`) dan `/api/device/template-package?since=n`. Respons berisi signed manifest Ed25519 (`manifestJson`, `signature`, `signAlgorithm`, `publicKeyPem`). Untuk `since=0` → full snapshot; `since=latest` → `upToDate`; `since` lama → delta (perubahan employee/template + tombstones) atau full bila package lama hilang.
6. **Incremental apply**: `TerminalDatabase.applyTemplateSnapshot(..., fullSnapshot, revokedTemplateIds)` menerapkan atomik dalam transaksi; device harus memverifikasi signature sebelum apply (interface `TemplatePackageSyncClient`; implementasi verifier penuh di Phase 3).
7. **Attendance batch**: `POST /api/device/attendance/batch` dengan `clientBatchId` (UUID) dan `events[].eventUuid`. Server transaksi: simpan batch; per event validasi employee/active/type/eventAt; duplicate `eventUuid` → `duplicate`; event kedua untuk employee/date/type sama → disimpan `conflict_pending_review` + `conflict_note` (tidak dibuang); valid → `accepted`; response ack per event + `serverTime`; replay batch → `200` ack sama + `idempotentReplay:true`.
8. **Revocation**: `POST /api/admin/devices/:id/revoke {reason}` → status `revoked`, audit. Semua request signed perangkat langsung `403 {error:'device_revoked'}`.

## 2. Shared Multi-Device
- Semua perangkat approved menerima seluruh karyawan aktif + template approved (tidak ada kepemilikan template per device).
- Device A/B/C dapat merekam event untuk karyawan yang sama saat offline; server menyimpan semua event dan menandai konflik untuk review admin (`AttendancePage`/API attendance menampilkan `resolutionStatus`, `conflictNote`).
- Karyawan tidak punya akun/login; perangkat personal diperlakukan normal (tidak ada forced kiosk); `kioskModeRequired=false` di config; kiosk hanya opsi deployment untuk perangkat perusahaan di fase berikutnya.
- `SyncWorker`: WorkManager periodic unique 15 menit + immediate, network constraint, exponential retry; `DeviceIdentity.endpoint` menentukan target API; belum terkonfigurasi → hasil sukses `endpoint_not_configured` (tidak ada fake sync).

## 3. TTL vs Revocation (dikoreksi Phase 2)
- `offline_ttl_hours` dari server (default 72, configurable 1–720 via settings/admin & registry).
- **TTL habis** (`EXPIRED_LOCKED`): blokir identifikasi/attendance baru; **pertahankan** semua pending events & sync_queue; **jangan** hapus key/DB; izinkan safe sync/recovery; setelah server revalidasi (authenticated sync/ack) kembali `ACTIVE`.
- **Revocation** (`REVOKED_LOCKED`, hanya setelah respons server `device_revoked` terverifikasi): tolak sync/upload; hapus `face_templates` + `employees` lokal; **pertahankan** pending events, sync_queue, database, dan kunci enkripsi untuk prosedur recovery; tidak ada destructive wipe otomatis.
- Batasan tak terhindarkan: perangkat offline tidak bisa menerima revocation hingga online. Revocation tidak bisa menarik template yang sudah diekstrak dari perangkat compromised.

## 4. Keamanan & Batasan
- Tidak ada mTLS/attestation wajib di Phase 2; signed request + TLS produksi adalah baseline; attestation (Play Integrity/Key Attestation) dapat ditambahkan Phase 3.
- Revocation/approval belum punya UI kiosk provisioning; perangkat personal tidak dipaksa kiosk.
- Model/template verifier client Android belum diimplementasikan penuh di Phase 2 (interface tersedia; signed package diverifikasi di test backend/smoke CI4 dengan Node crypto Ed25519).
