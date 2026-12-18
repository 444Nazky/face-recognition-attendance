# Supervised Face Enrollment Workflow (Admin Dashboard)

Implementasi Phase 2: `src/admin/EnrollmentModal.jsx`, `src/lib/ts/enrollmentPipeline.ts`, `src/lib/ts/enrollmentState.ts`, backend `/api/admin/enrollment/*`, tabel `enrollment_sessions`, `enrollment_captures`, `consent_records`, `biometric_templates`.

## 1. Aktor & Permission
- Operator enrollment (`operator` atau `super_admin` dengan `enrollment.write`) membuka **Karyawan & Biometrik** → tombol **Enrollment**.
- Approval membutuhkan `enrollment.approve`; revoke template membutuhkan `templates.revoke` (super_admin).
- Semua aksi tercatat di `audit_logs` (aktor admin, aksi, target, metadata; tanpa embedding/foto).

## 2. Langkah UI yang Diimplementasikan
1. **Pilih karyawan** dari tabel (nama, Employee ID, departemen, status/biometric version).
2. **Verifikasi identitas**: operator wajib mencentang konfirmasi verifikasi identitas sesuai prosedur HR sebelum lanjut. Backend menolak sesi tanpa consent granted yang valid.
3. **Catat consent**: versi consent (default `consent_v1`) + catatan opsional disimpan ke `consent_records` dengan waktu/aktor.
4. **Buat sesi enrollment**: `POST /api/admin/enrollment/sessions {employeeId, consentRecordId, modelId}` → status `capturing`; model harus sesuai konfigurasi server (`BIOMETRIC_ENROLLMENT_MODEL`) dan model terdaftar role embedding.
5. **Kamera dalam aplikasi** (`getUserMedia` di modal dashboard, bukan aplikasi kamera HP):
   - Pipeline modular `EnrollmentPipelineAdapter.analyze(videoEl, pose)` memakai model provider terkonfigurasi (Phase 2: `experimental-browser-faceapi-128`, face-api browser).
   - Deteksi real-time; auto-capture tanpa tombol jepret saat pose benar + kualitas lolos selama 2 frame stabil.
   - Urutan pose: **front** (`Hadap lurus`) → **left** (`Toleh sedikit ke kiri`) → **right** (`Toleh sedikit ke kanan`). Tidak ada challenge liveness aktif di attendance; enrollment bersifat tersupervisi operator.
   - Hanya descriptor yang dikirim ke backend (`POST .../captures {pose, qualityScore, passed:true, descriptor: number[dimension]}`); tidak ada gambar/base64 yang dikirim/disimpan. Descriptor tersimpan sementara di `enrollment_captures` sampai review.
   - Quality validation: kecerahan/ketajaman dari `checkFrameQuality`, ukuran wajah, pose; gagal → status `quality_failed` / not stored if `passed:false`; descriptor draft tidak boleh dipakai review sampai semua pose passed.
6. **Review operator**: setelah ketiga pose lolos, status `ready_for_review`. Modal menampilkan ringkasan pose/kualitas (tanpa raw image). Operator mengisi catatan; memilih **Approve & Publikasikan Template** atau **Tolak** (wajib alasan).
7. **Approve** (`POST .../review {decision:'approve', notes}`):
   - Validasi consent masih `granted` dan semua pose passed.
   - Temukan `template_version = max + 1` per karyawan; revoke template approved sebelumnya (`status='revoked', reason='superseded by template vN'`);
   - Simpan template baru: `model_id`, `dimension`, `embedding` JSON array berisi descriptor ketiga pose (multi-embedding per template), `quality_score` rata-rata, `consent_record_id`, audit;
   - Set employees `enrollment_status='approved'`, `current_template_version=N`;
   - Kosongkan descriptor draft di `enrollment_captures`; status sesi `approved`;
   - Bangun `template_packages` baru bertanda tangan Ed25519 (siap ditarik device berizin).
8. **Reject**: sesi `rejected`, alasan disimpan, descriptor draft dihapus; template approved sebelumnya (bila ada) tidak berubah.
9. **Cancel/Batal**: sesi dibatalkan dan descriptor draft dihapus.

## 3. State Machine Sesi
`capturing → (semua pose passed) ready_for_review → approved | rejected`; `quality_failed` saat ada pose gagal dan dapat di-capture ulang; `cancelled` dari status non-final. Validasi server menolak transisi tidak sah (409/422).

## 4. Feature Flags & Model Registry
- `GET /api/admin/enrollment/config` mengembalikan `enabled` (default ON di development, OFF di production kecuali `BIOMETRIC_ENROLLMENT_ENABLED=true`), model aktif, pose, `rawPhotosStored:false`, notice eksperimental.
- Model registry server (`biometric_models`) berisi:
  - `experimental-browser-faceapi-128` (dev, 128-d, `experimental-unvalidated`, production_enabled=0)
  - `yunet-2023mar` (detector, MIT verified, production_enabled=0)
  - `auraface-v1-glintr100` (embedding, 512-d, Apache-2.0 conditional, production_enabled=0)
  - `minifasnet-v2` (PAD, legal-hold, production_enabled=0)
- Mengganti model embedding cukup mengubah adapter/pipeline + registry/konfigurasi; alur UI & backend tidak perlu ditulis ulang (kontrak descriptor: `dimension` dari model).

## 5. Batasan & Hal yang Belum Ditutup
- Model browser face-api 128-d adalah **eksperimental**; tidak boleh disebut production-ready; belum ada validasi akurasi pada data karyawan nyata.
- Enrollment memakai 3 pose descriptor; belum ada pengujian kualitas/metrik biometrik nyata tanpa dataset ber-consent.
- Foto mentah tidak pernah dikirim/disimpan; tidak ada fitur ekspor embedding/template (dilarang untuk permission biasa).
- Raw image attendance legacy (`attendance.photo`) tidak dihapus Phase 2.
