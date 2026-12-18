# Phase 2 Architecture — Android Terminal Foundation & Admin Dashboard

Status: **IMPLEMENTED (Phase 2 foundation)** — belum production-ready; menunggu approval Phase 3.
Tanggal: 2026-12-18. Konteks: Phase 0/1 audit + benchmark plan; arah yang disetujui: React 19 + Vite + Capacitor dipertahankan, TypeScript incremental, Kotlin + CameraX, ONNX Runtime Android (XNNPACK baseline), SQLite + SQLCipher + Android Keystore, WorkManager, CodeIgniter 4 + MySQL paralel dengan Express.

## 1. Komponen

```
┌──────────────────────── Web Admin Dashboard (React 19, existing) ───────────────────────┐
│ AdminApp.jsx (auth gate + RBAC menu)                                                     │
│  AdminLogin · EmployeeModal · EnrollmentModal (supervised camera) · HistoryModal        │
│  DevicesPage · AuditPage · existing Overview/Attendance/Employees/Sites/Recap/Settings │
│  src/lib/ts/adminApi.ts (typed fetch, credentials include, X-CSRF-Token on mutations)   │
│  src/lib/ts/enrollmentPipeline.ts (adapter interface; browser face-api experimental)    │
│  src/lib/ts/enrollmentState.ts (pure pose/status state helpers, vitest)                 │
└───────────────────────────────┬─────────────────────────────────────────────────────────┘
                                │ HTTP(S) same-origin /api/admin (cookie HttpOnly SameSite=Strict + CSRF)
┌───────────────────────────────▼───────────────────────────┐   ┌──────────────────────────┐
│ Existing Express backend (kept operational, not replaced) │   │ CodeIgniter 4 + MySQL 8  │
│ server/phase2/adminRoutes.js  /api/admin/*                │   │ backend-ci4/ (parallel)  │
│ server/phase2/deviceRoutes.js /api/device/*               │   │ app/Controllers/Api/*    │
│ server/phase2/auth.js scrypt sessions + CSRF + RBAC       │   │ app/Libraries/Rbac.php   │
│ server/phase2/packageService.js Ed25519 signed packages   │   │ PackageService.php Ed25519│
│ SQLite data/absensi.db (existing tables preserved)        │   │ Migrations MySQL schema  │
└───────────────────────────────┬───────────────────────────┘   └──────────────────────────┘
                                │ signed requests: ECDSA P-256 device key
┌───────────────────────────────▼─────────────────────────────────────────────────────────┐
│ Android app (existing com.karyamas.absensi) + Phase 2 native plugin                      │
│ BiometricTerminalPlugin (Capacitor): getStatus/startCamera/stopCamera/config/syncNow...  │
│  CameraX ImageAnalysis (RGBA frame, KEEP_ONLY_LATEST) → TerminalCameraService            │
│  TerminalRuntime + ModelRegistry (model_registry.json, safe default flags OFF)           │
│  YunetDetector (ONNX) / ArcFaceOnnxEmbedder (registry modelFile) / MiniFasNetPad         │
│  FaceMatcher1toN (top-2 + margin ambiguity) · PassivePadAggregator (multi-frame)         │
│  AttendanceStateMachine (shift, overnight, grace, duplicate, unknown)                    │
│  TerminalDatabase (SQLCipher) + SecureKeyManager (Android Keystore AES-GCM wrapper)      │
│  TerminalAttendanceService (TTL block/new-event policy) + TerminalSyncManager            │
│  SyncWorker + TerminalSyncScheduler (WorkManager, backoff/retry)                         │
└─────────────────────────────────────────────────────────────────────────────────────────┘
```

## 2. Batas Perubahan Phase 2

- `src/`: modul TS baru + AdminApp/Employees/Settings/office diintegrasikan; UI mobile existing tidak diubah.
- `server/`: hanya penambahan `server/phase2/*`, perluasan skema non-destruktif di `server/db.js`, mounting route, dan proteksi admin pada endpoint admin legacy. `/api/sync`, `POST /api/attendance`, `/api/app-version`, `/api/health` tetap untuk kompatibilitas aplikasi mobile lama.
- `android/`: plugin native baru + dependency CameraX/ORT/SQLCipher/WorkManager/SQLite; MainActivity mendaftarkan plugin. Scan mobile lama tidak diubah.
- `backend-ci4/`: service paralel baru; **tidak ada switching traffic produksi**.
- Tidak ada migrasi destruktif, tidak menghapus data lama, tidak menyimpan data biometrik nyata.

## 3. Keamanan & Kontrol Offline

- Admin: password scrypt (Express) / `password_hash` (CI4), sesi acak hashed di DB, cookie HttpOnly+SameSite=Strict (+Secure di produksi/env), expiry TTL, logout hapus sesi, CSRF header untuk mutasi, RBAC backend, audit log.
- Device: registrasi `pending_approval` + approval admin, request signature ECDSA P-256 + timestamp window + nonce anti-replay; revocation ditolak 403.
- Template package: Ed25519 signature, versi, tombstone; tidak berisi raw image.
- Android lokal: SQLCipher dengan passphrase acak 32-byte dibungkus AES-256-GCM key Android Keystore; tidak ada key plaintext di prefs.
- TTL: default usulan 72h, configurable server + registry; expiry memblokir event baru, mempertahankan pending events dan key/DB, mengizinkan safe sync/recovery, membutuhkan revalidasi server; revocation state terpisah.
- Feature flag: identifikasi/pipeline OFF default; embedding AuraFace experimental & PAD MiniFASNet legal hold tetap OFF untuk production flags; tidak ada fallback fake result.

## 4. Skema Database (Perubahan Non-Destruktif)

### 4.1 SQLite Express existing (`server/db.js`)
- Tabel baru: `admin_users`, `admin_sessions`, `audit_logs`, `departments`, `consent_records`, `enrollment_sessions`, `enrollment_captures`, `biometric_templates`, `devices`, `device_nonces`, `template_packages`, `attendance_batches`, `biometric_models`.
- Kolom baru via ALTER ADD: `users` (`employee_id`, `active`, `department_id`, `enrollment_status`, `current_template_version`); `attendance` (`event_uuid`, `device_id`, `client_event_at`, `batch_id`, `resolution_status`, `conflict_note`).
- Index unik: `idx_users_employee_id`, partial unique `idx_attendance_event_uuid`.
- Seed: `biometric_models` (semua production_enabled=0), setting `offline_ttl_hours=72`.

### 4.2 MySQL CI4 (`app/Database/Migrations/2026-12-18-000001_CreatePhase2Schema.php`)
- Tabel: `departments`, `admins`, `admin_sessions`, `audit_logs`, `biometric_models`, `employees`, `consent_records`, `enrollment_sessions`, `enrollment_captures`, `biometric_templates`, `devices`, `device_nonces`, `template_packages`, `attendance_batches`, `attendance_events`, `schedules`, `settings`.
- Tidak ada kolom raw image/photo. `attendance_events` hanya menyimpan event biometrik terverifikasi/sinkron (data legacy Express tetap di SQLite sampai migrasi Phase 3).

## 5. Utilitas Bersama

- `src/lib/ts/` adalah fondasi TypeScript pertama (API typed, state enrollment, pipeline adapter, wrapper plugin Capacitor).
- `server/phase2/rbac.js` dan `backend-ci4/app/Libraries/Rbac.php` memakai matriks permission identik.
- Snapshot/data test hanya sintetis; tidak ada nama/foto karyawan nyata di kode.
