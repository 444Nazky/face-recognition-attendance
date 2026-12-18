# Phase 2 Backend API Contracts

Implementasi paralel:
- **Express** (existing, tetap operasional): `http://<host>:8081/api` — penambahan modul `/api/admin/*` dan `/api/device/*`.
- **CodeIgniter 4** (baru, belum menerima traffic produksi): `backend-ci4`, basis yang sama `/api/admin/*` dan `/api/device/*`.

Kontrak respons JSON sama di kedua backend. Perbedaan yang diketahui: Express memakai SQLite; CI4 memakai MySQL 8/MariaDB; signing key template package terpisah per instalasi backend (Ed25519 di keduanya). Field `signAlgorithm` disertakan agar verifier tidak hardcode backend.

## 1. Admin Auth & RBAC

| Method & Path | Permission | Request | Response |
|---|---|---|---|
| POST `/api/admin/login` | publik | `{email,password}` | `{admin:{id,email,role,permissions[]}, csrfToken, expiresAt}` + `Set-Cookie: absensi_admin_session=...; Path=/api/admin; HttpOnly; SameSite=Strict; [Secure di produksi]` |
| GET `/api/admin/session` | admin auth | cookie | `{admin, csrfToken, expiresAt}` |
| POST `/api/admin/logout` | admin auth + CSRF | cookie, `X-CSRF-Token` | `{ok:true}`; cookie dihapus, sesi DB dihapus |

Aturan:
- Semua mutasi `/api/admin/*` wajib header `X-CSRF-Token` yang cocok dengan `csrfToken` sesi; tanpa itu `403`.
- Cookie sesi dengan `Secure` aktif jika `ADMIN_COOKIE_SECURE=true` atau production (`NODE_ENV=production` / CI4 `ENVIRONMENT=production`). Deployment HTTPS wajib (reverse proxy/TLS) agar cookie tidak lewat HTTP.
- Expiry default 3600 detik (`ADMIN_SESSION_TTL_SECONDS`), dapat dikonfigurasi; sesi kedaluwarsa → `401`.
- Role & permission:
  - `super_admin`: semua permission termasuk `devices.manage`, `settings.manage`, `templates.revoke`, `audit.read`, `template_packages.read`, `admins.manage`.
  - `operator`: `employees.read/write`, `enrollment.read/write/approve`.
  - `auditor`: read-only `employees.read`, `enrollment.read`, `devices.read`, `attendance.read`, `audit.read`, `template_packages.read`.
- Tidak ada permission `templates.export`; dashboard/endpoint tidak pernah mengembalikan embedding/template mentah.

## 2. Employees, Departments, Consent

| Method & Path | Permission | Body / Query | Response |
|---|---|---|---|
| GET `/api/admin/employees?search=` | `employees.read` | — | `{employees:[Employee]}` (tanpa embedding/password) |
| POST `/api/admin/employees` | `employees.write` | `{name, employeeId, nip?, department?, departmentId?, position?, active?}` | `201 {employee}` |
| GET `/api/admin/employees/:id` | `employees.read` | — | `{employee}` |
| PUT `/api/admin/employees/:id` | `employees.write` | partial fields termasuk `active` | `{employee}` |
| GET `/api/admin/employees/:id/history` | `enrollment.read` | — | `{consentRecords[], enrollmentSessions[], templates[]}` (metadata saja) |
| GET/POST `/api/admin/departments` | read/write employee | `{name}` | `{departments[]}` / `201 {department}` |
| POST `/api/admin/employees/:id/consent` | `enrollment.write` | `{consentVersion, notes?, status:'granted'}` | `201 {consentRecord}` |
| POST `/api/admin/consents/:id/withdraw` | `enrollment.write` | — | `{consentRecord:{id,status:'withdrawn',withdrawnAt}}` |

`Employee = {id, employeeId, name, nip, department, departmentId, active, enrollmentStatus, currentTemplateVersion, hasFace, templateVersion, timestamps}` (CI4 tidak memiliki `username` legacy; mobile legacy compaction map documented).

## 3. Supervised Enrollment

| Method & Path | Permission | Body | Response |
|---|---|---|---|
| GET `/api/admin/enrollment/config` | `enrollment.read` | — | `{enabled, model:{id,role,displayName,dimension,licenseStatus,productionEnabled}, poses:['front','left','right'], rawPhotosStored:false, notice}` |
| GET `/api/admin/enrollment/sessions?employeeId=&status=` | `enrollment.read` | — | `{sessions:[Session]}` |
| POST `/api/admin/enrollment/sessions` | `enrollment.write` | `{employeeId, consentRecordId, modelId?}` | `201 {session}` status `capturing` |
| GET `/api/admin/enrollment/sessions/:id` | `enrollment.read` | — | `{session}` dengan metadata capture (`hasDescriptor`, tanpa descriptor) |
| POST `/api/admin/enrollment/sessions/:id/captures` | `enrollment.write` | `{pose:'front'|'left'|'right', qualityScore:0..100, passed:boolean, failureReason?, descriptor?:number[dimension]}` | `201 {session}`; descriptor hanya disimpan bila `passed`; gambar/base64 ditolak/diabaikan, tidak pernah disimpan |
| POST `/api/admin/enrollment/sessions/:id/submit` | `enrollment.write` | — | `{session}` atau `422` jika ketiga pose belum lolos |
| POST `/api/admin/enrollment/sessions/:id/review` | `enrollment.approve` | `{decision:'approve'|'reject', notes?, reason?}` | `{session, template?, packageVersion?}` |
| POST `/api/admin/enrollment/sessions/:id/cancel` | `enrollment.write` | — | `{session}`; descriptor draft dihapus |
| GET `/api/admin/employees/:id/templates` | `enrollment.read` | — | metadata template saja (tanpa embedding) |
| POST `/api/admin/templates/:id/revoke` | `templates.revoke` | `{reason?}` | `{template:{id,status:'revoked'}}` |
| GET `/api/admin/models` | `enrollment.read` | — | registry model + license/production flags |

Aturan:
- Enrollment feature flag: `BIOMETRIC_ENROLLMENT_ENABLED` (default OFF di production; dev default ON kecuali diset false). Model default dev: `experimental-browser-faceapi-128` (128-d); production belum diaktifkan.
- Hanya descriptor hasil model terdaftar yang disimpan; tidak ada raw photo. Approve membuat template version = max+1, me-revoke versi approved sebelumnya, mengosongkan descriptor draft, dan membangun signed package baru.

## 4. Device Management & Signed Template Package

| Method & Path | Auth | Request | Response |
|---|---|---|---|
| GET `/api/admin/devices` | `devices.read` | — | `{devices[]}` |
| POST `/api/admin/devices/:deviceId/approve` | `devices.manage` | — | `{device:{id,status:'approved',approvedAt}}` |
| POST `/api/admin/devices/:deviceId/revoke` | `devices.manage` | `{reason?}` | `{device:{id,status:'revoked',revokedAt}}` |
| GET `/api/admin/template-packages/latest` | `template_packages.read` | — | metadata versi, signature, jumlah |
| POST `/api/admin/template-packages/build` | `template_packages.read` | — | `201 {{packageVersion,signature,signAlgorithm}}` |

Device endpoints (auth perangkat, bukan admin):

| Method & Path | Auth | Request/Response |
|---|---|---|
| POST `/api/device/register` | publik (key belum approved) | `{deviceId, name, ownerType:'company'|'personal', ownerLabel?, publicKey (PEM/base64 DER ECDSA P-256), platformInfo?, appVersion?}` → `201 {device:{id,status:'pending_approval',...}}` |
| GET `/api/device/package-public-key` | publik | `{signAlgorithm:'ed25519', publicKeyPem}` |
| GET `/api/device/config` | device signed + approved | `{serverTime, device:{...,offlineTtlHours}, compliance:{offlineTtlHours,offlineExpiryBehavior,kioskModeRequired:false}, packageVersion, modelRegistry[]}` |
| GET `/api/device/template-package?since=0` | device signed + approved | `{upToDate:true, packageVersion}` atau `{packageVersion, baseVersion?, fullSnapshot, manifest, manifestJson, signature, signAlgorithm, publicKeyPem}` |
| POST `/api/device/attendance/batch` | device signed + approved | `{clientBatchId, events:[{eventUuid, employeeId, type:'in'|'out', eventAt ISO, matchScore?, margin?, padScore?}]}` → `201 {clientBatchId, deviceId, serverTime, results:[{eventUuid,status,attendanceId?,resolutionStatus?,conflictWith?}]}` |

### Device request signature (wajib untuk `/api/device/config`, `/api/device/template-package`, `/api/device/attendance/batch`)
Header:
- `X-Device-Id`: ID perangkat terdaftar
- `X-Device-Timestamp`: epoch ms; toleransi ±300000 ms (`DEVICE_TIMESTAMP_WINDOW_MS` / `TIMESTAMP_WINDOW_MS`)
- `X-Device-Nonce`: acak 8..128 char; unik per request (replay → `401`)
- `X-Device-Signature`: base64 ECDSA DER (`SHA256withECDSA`) atas canonical string:

```
METHOD_UPPERCASE \n ORIGINAL_PATH_WITH_QUERY \n TIMESTAMP \n NONCE \n SHA256_HEX(rawBody)
```
`rawBody` kosong untuk GET. Implementasi: Express `crypto.verify('sha256', ...)`; CI4 `openssl_verify(..., OPENSSL_ALGO_SHA256)`; Android `Signature("SHA256withECDSA")` dengan key Android Keystore.

Status error perangkat: `401` key/timestamp/nonce/signature invalid, `403 {error:'device_pending_approval'}` atau `{error:'device_revoked'}`.

### Idempotency & konflik
- `attendance_batches.batch_uuid` unik; replay `clientBatchId` mengembalikan ack tersimpan + `idempotentReplay:true` (tidak membuat baris baru).
- `attendance_events.event_uuid` unik; event UUID sama dibalas `duplicate`.
- Bila event baru untuk employee/date/type sama sudah ada, event tetap disimpan dengan `resolution_status='conflict_pending_review'` dan `conflict_note`; tidak ada `DELETE`/discard silent. Event valid menjadi `accepted`.
- Batch diproses dalam transaksi; error DB → rollback + `422`.

## 5. System / Settings / Schedules / Audit

| Method & Path | Permission | Response |
|---|---|---|
| GET `/api/admin/stats` | `attendance.read` | `{users,withFace,todayAttendance,totalAttendance}` dihitung dari DB (active employees, approved templates, attendance_events/legacy) |
| GET `/api/admin/attendance?limit=200` | `attendance.read` | `{attendance[]}` termasuk `eventUuid, deviceId, resolutionStatus, conflictNote`, `photo:''` |
| GET `/api/admin/audit-logs?limit=200` | `audit.read` | `{logs[]}` (tanpa embedding/password) |
| GET `/api/admin/settings` | admin auth | `{offlineTtlHours, configuredOfflineTtlHours, biometricEnrollmentEnabled, biometricEnrollmentModel}` |
| PUT `/api/admin/settings` | `settings.manage` | body `{offlineTtlHours: 1..720}` → `{offlineTtlHours}` |
| GET `/api/admin/schedules` | admin auth | `{schedules[]}` (CI4; Express pakai registry/attendance state machine lokal) |
| PUT `/api/admin/schedules` | `settings.manage` | body `{schedules:[...]}` → `{ok:true,count}` (CI4) |
| GET/PUT `/api/admin/locations`, GET/PUT `/api/admin/geofence` | admin auth + CSRF (Express compatibility for existing SitesPage) | `{locations[]}` / `{geofenceEnabled}` |

## 6. Migration Compatibility Notes
- Express SQLite legacy: `users` ↔ CI4 `employees` (mapping `employee_id`, `name`, `nip`, `department`, `active`, `enrollment_status`, `current_template_version`; password legacy tidak dipakai untuk login admin/device).
- Legacy `attendance` (Express) ↔ `attendance_events` (CI4); kolom `photo` legacy tidak ditulis oleh alur baru; migrasi data produksi tidak dilakukan Phase 2.
- `/api/sync`, `POST /api/attendance`, `/api/app-version`, `/api/health` Express tetap dipertahankan untuk aplikasi mobile lama; jangan arahkan traffic produksi ke CI4/device API sebelum Phase 3 approval.
