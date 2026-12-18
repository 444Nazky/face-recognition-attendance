# Phase 2 Report — Mobile & Admin Dashboard Foundation

Status: **Phase 2 selesai; berhenti dan menunggu approval sebelum Phase 3 / production readiness.**
Tanggal: 2026-12-18. Tidak ada deploy produksi, tidak ada migrasi data destruktif, tidak ada data biometrik karyawan nyata yang dipakai, traffic produksi tetap Express + aplikasi existing.

Dokumen pendukung: [Arsitektur Phase 2](./PHASE-2-ARCHITECTURE.md) · [API Contracts](./API-CONTRACTS.md) · [Native Plugin](./NATIVE-PLUGIN.md) · [Enrollment Workflow](./ENROLLMENT-WORKFLOW.md) · [Device Lifecycle](./DEVICE-LIFECYCLE.md) · [Security & Privacy](./SECURITY-PRIVACY-PHASE2.md) · [Dev Setup](./DEV-SETUP.md) · [Consent/Privacy/Retention](./CONSENT-PRIVACY-AND-RETENTION.md).

## 1. Implementasi Android (Mobile Terminal Foundation)

Lokasi: `android/app/src/main/java/com/karyamas/absensi/terminal/` (+ `MainActivity.java` mendaftarkan plugin), wrapper TS `src/lib/ts/biometricTerminal.ts`.

- **Capacitor native plugin** `BiometricTerminal` (`BiometricTerminalPlugin.kt`): `getStatus`, `configureEndpoint`, `getDeviceIdentity`, `startCamera` + permission alias `camera`, `stopCamera`, `syncNow`; event `cameraState`, `frameProcessed` (tanpa bitmap/embedding mentah ke JS). Terdaftar di MainActivity.
- **CameraX**: `TerminalCameraService` + `CameraLifecycleController`; ImageAnalysis 640×480 RGBA `KEEP_ONLY_LATEST`, front camera, bind lifecycle, frame → Bitmap memori → pipeline → recycle; state transisi teruji unit test.
- **Model adapter interfaces**: `FaceDetectorAdapter`, `EmbeddingAdapter`, `PassivePadAdapter`; `YunetDetector`, `ArcFaceOnnxEmbedder`, `MiniFasNetPad`, `PassivePadAggregator` (multi-frame); ONNX Runtime Android 1.32.0 dengan `addXnnpack` (fallback CPU).
- **Model registry** `model_registry.json` / `ModelRegistry`: model embedding & PAD tidak hardcoded permanen (AuraFace eksperimental, MiniFASNet internal-benchmark-only, production flag default false). `TerminalPipeline` menolak bekerja bila flag/model/PAD belum memenuhi syarat — tidak ada fake result.
- **Matcher 1:N** `FaceMatcher1toN`: cosine similarity, multiple embeddings per template, top-2 + margin; hasil `Matched`, `Ambiguous`, `Unknown` (unit test).
- **State machine absensi** `AttendanceStateMachine`: shift harian & lintas malam, grace-in/out, check-in sebelum check-out, duplicate/dedupe window, shift selesai, unknown/inactive; teruji.
- **SQLite + SQLCipher + Keystore**: `TerminalDatabase` (skema employees/templates/schedules/attendance_events/sync_queue/device_config/model_registry), `SecureKeyManager` (passphrase 32 byte dibungkus AES-256-GCM key Android Keystore/StrongBox), snapshot/delta apply atomik, tidak ada kolom raw image.
- **Attendance service & TTL**: `TerminalAttendanceService` record event UUID + batch UUID; `OfflineTtlPolicy` default 72h configurable; expired → blokir event baru, **tidak menghapus key/DB/pending**, mengizinkan safe sync/recovery, butuh revalidasi server; revocation state terpisah (`applyVerifiedDeviceRevocation` hapus template/employees, pending events/key/DB tetap).
- **Sync foundation**: `TerminalSyncManager` grouping batch idempotent, retry mempertahankan pending, ack marks synced, revalidasi server; `HttpTerminalSyncTransport` request signed ECDSA; `SyncWorker` + `TerminalSyncScheduler` WorkManager unique periodic 15 menit + immediate, network constraint, retry; `TemplatePackageSyncClient` interface tersedia untuk verifikasi/apply package (implementasi penuh Phase 3).
- **Unit tests**: 30 JVM tests lulus (matcher, state machine, TTL/service, sync manager, pipeline/registry/feature flags/PAD aggregator, camera lifecycle, plugin contract).
- **Instrumented test**: `TerminalDatabaseInstrumentedTest` lulus di emulator API 34 (`OK (1 test)`) untuk SQLCipher/Keystore/TTL/revocation/wrong-key.
- Debug APK build sukses (171 MB; semua ABI ORT/SQLCipher; ABI split belum diputuskan).

## 2. Implementasi Admin Dashboard

Lokasi: `src/admin/*`, `src/lib/ts/*`, `src/lib/office.js`, `src/lib/face.d.ts`, `tsconfig.json`.

- **Autentikasi admin**: `AdminLogin.jsx`, `AdminApp.jsx` auth gate; `adminApi.ts` typed client (`credentials:include`, CSRF header otomatis untuk mutasi, handler 401). Sesi persist via cookie HttpOnly SameSite=Strict; logout; expiry; menu difilter permission; backend tetap enforcement.
- **Manajemen karyawan**: `EmployeeModal.jsx` (name, Employee ID, NIP, departemen, aktif/nonaktif), `EmployeesPage.jsx` menampilkan Employee ID, status aktif, `enrollmentStatus`, versi template; edit/aktif-nonaktif; history modal.
- **Riwayat**: `HistoryModal.jsx` menampilkan consent records, enrollment sessions, template metadata; withdraw consent; revoke template untuk super_admin; **tidak ada ekspor/embedding**.
- **Supervised enrollment**: `EnrollmentModal.jsx` + `enrollmentPipeline.ts` + `enrollmentState.ts`; verifikasi identitas (checkbox), consent versioned, kamera in-app getUserMedia, auto-capture pose front/left/right saat kualitas & pose stabil, hanya descriptor dikirim, review hasil, approve/reject, cancel; pipeline adapter modular (model dapat diganti); feature flag server.
- **Perangkat**: `DevicesPage.jsx` daftar device status, approve/revoke, form offline TTL configurable.
- **Audit**: `AuditPage.jsx`; **SettingsPage** menampilkan sesi admin; **SitesPage/office.js** diarahkan ke endpoint admin ber-CSRF agar tetap berfungsi dengan cookie path `/api/admin`.
- Build Vite sukses; typecheck TS sukses; vitest 8 tests lulus (enrollmentState + adminApi session/CSRF/401).

## 3. Implementasi Backend

### 3.1 Express existing (`server/`) — tetap operasional
- `server/db.js`: tabel & kolom Phase 2 non-destruktif (lihat §4).
- `server/phase2/auth.js`: scrypt, session token hash, cookie HttpOnly/SameSite=Strict/Secure conditional, expiry, CSRF, permission middleware, rate limit login, audit.
- `server/phase2/rbac.js`: matriks 3 role.
- `server/phase2/adminRoutes.js`: lihat §3.3.
- `server/phase2/deviceRoutes.js`: register, config, template-package, signed attendance batch, nonce replay, idempotency, conflict preservation.
- `server/phase2/packageService.js`: Ed25519 key generate/sign/verify, snapshot/delta manifest, `template_packages`.
- `server/index.js`: mount `/api/admin`, `/api/device`; proteksi endpoint admin legacy; export `app/start` untuk test.
- `scripts/create-admin.mjs`.
- Smoke/regression: 7 node tests lulus; `npm run build`/typecheck lulus.

### 3.2 CodeIgniter 4 + MySQL 8 paralel (`backend-ci4/`)
- appstarter CI4 4.7 vendor lokal (ignored), `.env.example`, migration `2026-12-18-000001_CreatePhase2Schema.php`, command `admin:create`.
- `app/Libraries/Rbac.php`, `PackageService.php` (Ed25519 via PHP OpenSSL), `app/Controllers/Api/BaseApiController.php` (guard auth/CSRF/RBAC, device signature nonce/timestamp, audit).
- Controllers: `AdminAuthController`, `AdminEmployeeController`, `AdminEnrollmentController`, `AdminDeviceController`, `AdminSystemController`, `DeviceController`.
- Endpoint parity dengan Express (lihat API-CONTRACTS §1–5).
- Smoke test end-to-end `tests/phase2/ci4-smoke.mjs` **lulus**: login admin, create employee, consent, enrollment 3 captures → approve v1, register device pending → approve → signed config → template package Ed25519 verify → signed attendance batch accepted → replay idempotent → revoke → revoked 403.
- Catatan mesin dev: PHP intl extension ada di `/usr/lib/php/modules/intl.so` tetapi belum enabled di php.ini; dijalankan dengan `php -d extension=intl.so` (Dokumentasikan DEV-SETUP). MySQL lokal diuji pada MariaDB 13.1 port 3307 terpisah; skema dirancang untuk MySQL 8.

### 3.3 Daftar Endpoint
Admin: `POST /login`, `GET /session`, `POST /logout`; `GET/POST /departments`; `GET/POST /employees`, `GET/PUT /employees/:id`, `GET /employees/:id/history`, `GET /employees/:id/templates`, `POST /employees/:id/consent`, `POST /consents/:id/withdraw`; `GET /enrollment/config`, `GET/POST /enrollment/sessions`, `GET /enrollment/sessions/:id`, `POST /enrollment/sessions/:id/{captures,submit,review,cancel}`, `POST /templates/:id/revoke`, `GET /models`; `GET /devices`, `POST /devices/:id/{approve,revoke}`, `GET /template-packages/latest`, `POST /template-packages/build`; `GET /stats`, `GET /attendance`, `GET /audit-logs`, `GET/PUT /settings`, `GET/PUT /schedules` (CI4), `GET/PUT /locations`, `GET/PUT /geofence` (Express compatibility).
Device: `POST /register`, `GET /package-public-key`, `GET /config`, `GET /template-package?since=`, `POST /attendance/batch`.

## 4. Perubahan Skema Database

- **SQLite Express** (`server/db.js`, non-destruktif): tabel baru `admin_users, admin_sessions, audit_logs, departments, consent_records, enrollment_sessions, enrollment_captures, biometric_templates, devices, device_nonces, template_packages, attendance_batches, biometric_models`; kolom baru `users(employee_id, active, department_id, enrollment_status, current_template_version)` dan `attendance(event_uuid, device_id, client_event_at, batch_id, resolution_status, conflict_note)`; index unik employee_id & event_uuid; seed model flags production=0 dan `offline_ttl_hours=72`.
- **MySQL CI4** (`backend-ci4/app/Database/Migrations/2026-12-18-000001_CreatePhase2Schema.php`): tabel `departments, admins, admin_sessions, audit_logs, biometric_models, employees, consent_records, enrollment_sessions, enrollment_captures, biometric_templates, devices, device_nonces, template_packages, attendance_batches, attendance_events, schedules, settings`; tanpa raw image/photo.
- Tidak ada migrasi data dari SQLite ke MySQL; tidak ada DROP/penghapusan data legacy.

## 5. Hasil Test (Phase 2)

| Suite | Perintah | Hasil |
|---|---|---|
| TS typecheck | `npm run typecheck` | lulus |
| Frontend unit (vitest) | `npm run test:unit` | 2 file, 8 test lulus |
| Express API/backend (node:test) | `npm run test:server` | 7 test lulus (auth/CSRF/session, RBAC, enrollment+consent+versioning, device signed/approval/revoke/replay, batch idempotent+duplikat+conflict, TTL setting, audit) |
| Web build | `npm run build` | sukses |
| Android JVM | `cd android && ./gradlew :app:testDebugUnitTest --no-daemon` | 30 test lulus (termasuk 1 existing) |
| Android compile/build | `:app:assembleDebug :app:assembleDebugAndroidTest` | sukses; APK debug 171 MB |
| Android instrumentation | `TerminalDatabaseInstrumentedTest` di emulator API 34 | `OK (1 test)`, 2.156s |
| CI4 migration | `php -d extension=intl.so spark migrate --all` | sukses di MariaDB 13.1 |
| CI4 smoke E2E | `node tests/phase2/ci4-smoke.mjs` | lulus (`ok:true`, Ed25519 verifiedSignature:true) |

Detail evidence Android: [evidence/phase2-android-test-results.md](./evidence/phase2-android-test-results.md).
Catatan: emulator bukan perangkat fisik; angka latency/akurasi biometrik tetap belum diukur.

## 6. Known Limitations (Phase 2)

1. Belum production-ready secara biometrik: model/PAD belum tervalidasi pada data nyata/perangkat fisik; feature flag & registry production default OFF; tidak ada klaim akurasi/anti-spoofing.
2. AuraFace/ArcFace ONNX embedder & YuNet detector decode di Kotlin masih eksperimental; preprocessing/alignment belum diverifikasi terhadap data uji resmi; MiniFASNet legal hold dan default `allowInAttendance=false`.
3. Verifikasi signature package Android (`TemplatePackageSyncClient`) baru interface; belum ada pull/apply package dari perangkat nyata.
4. Plugin CameraX baru foundation (`startCamera`/`stopCamera` + frame event), belum menggantikan UI scan mobile existing; attendance otomatis mobile end-to-end belum diaktifkan.
5. Kiosk mode belum diimplementasikan; `kioskModeRequired=false` dan perangkat pribadi tidak dipaksa.
6. CI4: belum menerima traffic produksi, belum ada rate limit login / mTLS / attestation; PHP intl harus diaktifkan di deployment; key package CI4 terpisah dari Express.
7. Legacy Express `/api/sync` dan `POST /api/attendance` masih terbuka untuk APK lama; target device auth Phase 3. Legacy `attendance.photo` tidak dihapus (menunggu approval).
8. Release APK belum ABI split; debug 171 MB karena semua ABI ORT/SQLCipher. AuraFace 249 MB tetap tidak dibundel default.
9. Rate limit login hanya in-memory Express; multi-instance belum.
10. Belum ada test UI browser end-to-end (Playwright) untuk modal kamera; pengujian UI dilakukan build/typecheck + unit logika; kamera in-app perlu pengujian browser aman/HTTPS/perangkat nyata.

## 7. Remaining Licensing Issues

- **MiniFASNet** (PAD): repo Apache-2.0 tetapi klarifikasi komersial bobot/training data (upstream issue #146/#150) belum terjawab → tetap legal hold/internal benchmark only; PAD produksi harus menunggu clearance atau ganti model/komersial.
- **AuraFace-v1**: Apache-2.0 dideklarasikan + model card menyatakan data komersial; konfirmasi tertulis pemegang hak tetap disarankan sebelum rilis komersial.
- **YuNet**: MIT terverifikasi; pertahankan license notice & checksum artifact.
- **SFace** (tidak dipakai): issue #313/#318 belum selesai.
- **InsightFace/SCRFD** dan **EdgeFace**: non-commercial/research-only — dilarang untuk produk komersial.

## 8. Fitur yang Masih Memerlukan Validasi Perangkat Fisik

- Kalibrasi threshold matcher (`matchThreshold`, `ambiguityMargin`) dan FAR/FRR/ROC/DET 1:N untuk 500–1.000 karyawan.
- Akurasi & latency YuNet/ArcFace ONNX di minimal 3 kelas hardware, low-light, jarak/sudut, kamera berbeda; uji memori AuraFace 249 MB (risiko OOM low-end).
- PAD passive: APCER/BPCER/ACER dengan serangan cetak/layar/video setelah lisensi clear.
- Keystore StrongBox/TEE, SQLCipher di perangkat nyata (bukan emulator), kamera depan CameraX di semua perangkat, thermal/battery, retry jaringan nyata.
- Uji tangan UI enrollment kamera HTTPS di perangkat target (izin browser/kamera, pencahayaan).

## 9. Exact Next Implementation Phase

**Phase 3 — Production Biometric Validation & End-to-End Terminal Integration (menunggu approval eksplisit):**
1. Implementasi dan verifikasi penuh preprocessing/alignment/decode + package signature verifier di Android; koneksi UI mobile ke plugin native (attendance otomatis) dan migrasi `/api/sync` lama ke device signed API.
2. Integrasi dashboard dengan backend CI4 atau Express secara eksplisit (pilih jalur traffic; tetap belum switch produksi tanpa approval).
3. Jalankan benchmark/validasi perangkat fisik + dataset ber-consent; selesaikan lisensi PAD/embedding; kalibrasi threshold; perbaiki gap UI/test (rate limit CI4, mTLS/attestation, kiosk opsional, ABI split).
4. Rencana migrasi data & dekomisi `attendance.photo` dengan backup terverifikasi setelah approval Anda.

Tidak ada pekerjaan Phase 3 yang dimulai sebelum approval.
