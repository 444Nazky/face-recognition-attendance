# Enrollment Consent, Privacy, Retention, and Template Governance Policy

Status: **PROPOSED POLICY — wajib disetujui sebelum data biometrik karyawan nyata digunakan.** Tanggal: 2026-12-18.
Dokumen ini adalah kebijakan teknis/operasional, bukan nasihat hukum. Perusahaan wajib menyesuaikannya dengan UU PDP / regulasi ketenagakerjaan dan meninjaunya bersama penasihat hukum.

## 1. Tujuan

Menetapkan sebelum enrollment nyata:
1. Alur **consent** dan hak subjek data (karyawan).
2. Kebijakan **retensi dan penghapusan** data biometrik dan data terkait.
3. Siapa yang boleh **mengakses, mengekspor, dan mencabut** template (RBAC).
4. Perilaku **offline expiration dan revocation** perangkat.
5. Bukti audit yang harus dicatat.

Prinsip: minimalisasi data, consent yang jelas dan terdokumentasi, akses berdasarkan least privilege, penghapusan terverifikasi, dan tidak menyimpan citra wajah mentah tanpa kebutuhan yang disetujui.

## 2. Data yang Diproses

| Data | Wajib? | Penyimpanan | Catatan |
|---|---|---|---|
| Template embedding wajah | Ya untuk absensi biometrik | SQLCipher di perangkat; MySQL terenkripsi di server | Bukan foto; tetap data biometrik sensitif |
| Metadata karyawan (nama, NIP, departemen) | Ya | Server DB + salinan perangkat terenkripsi | Diperlukan untuk identifikasi & tampilan terminal |
| Riwayat absensi (timestamp, tipe, device_id, confidence/PAD score) | Ya | SQLite perangkat (provisional) + MySQL | Foto mentah tidak disimpan |
| Citra wajah mentah saat enrollment | Sebaiknya tidak | Memori sementara saja | Jika audit visual diperlukan: butuh persetujuan terpisah + retensi terbatas terenkripsi |
| Citra `attendance.photo` legacy | Warisan sistem lama | Server SQLite lama | Tidak ditulis oleh sistem baru; pembersihan butuh approval Anda |
| Consent record (versi, waktu, bukti persetujuan) | Ya | Server DB + audit | Disimpan terpisah dari template |
| Audit log akses/perubahan | Ya | Server DB append-only | Tanpa embedding/foto |

## 3. Enrollment Consent & Privacy Workflow

Enrollment tetap **workflow administrator terkontrol di web dashboard** (bukan self-enrollment mobile).

### 3.1 Prasyarat
- Kebijakan privasi tertulis yang menyebut biometrik, tujuan absensi, dasar hukum/persetujuan, retensi, hak karyawan, kontak DPO/HR, dan risiko.
- Form consent versi resmi (versioned, mis. `consent_v1`) yang mencakup:
  - identitas pengendali data dan kontak;
  - tujuan tunggal (absensi kehadiran) dan pengguna layanan (terminal multi-perangkat);
  - data yang dikumpulkan: multi-pose enrollment, template embedding, metadata absensi;
  - bahwa passive PAD berjalan tanpa challenge aktif;
  - bahwa template dapat tersimpan di perangkat Android berizin (termasuk perangkat pribadi bila disetujui);
  - retensi, prosedur penghapusan, dan konsekuensi pencabutan consent;
  - hak: bertanya, mengakses status, menarik consent, meminta penghapusan, dan jalur alternatif absensi non-biometrik;
  - bahwa consent bersifat sukarela dan tidak boleh dijadikan syarat mutlak jika jalur alternatif tersedia.
- Persetujuan tertulis/digital yang tersimpan; tolak enrollment jika consent tidak tercatat.

### 3.2 Langkah enrollment
1. **Verifikasi identitas** karyawan oleh operator (HR/admin) sesuai dokumen resmi.
2. **Briefing & consent**: jelaskan tujuan, retensi, hak, dan jalur alternatif; simpan consent record (versi, waktu, operator, kanal).
3. **Supervised capture** di dashboard (kamera dalam aplikasi/browser aman HTTPS):
   - pastikan karyawan hadir langsung dan disupervisi operator;
   - capture multi-pose (depan, kiri, kanan) sesuai pedoman kualitas; enrollment boleh memakai tantangan/pemeriksaan kehadiran tersupervisi, berbeda dengan attendance;
   - validasi kualitas (blur, pencahayaan, ukuran wajah) dan tolak sampel buruk;
   - **jangan** menyimpan frame mentah secara default; frame diproses menjadi embedding lalu dibuang.
4. **Review & approval**: operator memverifikasi hasil, lalu simpan template `template_version` + metadata. Perubahan template lama dicatat sebagai revisi/revocation.
5. **Audit**: catat `actor`, waktu, `employee_id`, `consent_version`, `template_id`, `template_version`.
6. **Distribusi**: server membuat delta package bertanda tangan; perangkat berizin menarik dan apply atomik.

### 3.3 Penarikan consent (withdrawal)
- Karyawan dapat menarik consent kapan pun melalui HR/DPO.
- Tindakan: nonaktifkan biometrik karyawan, tombstone template ke semua perangkat pada sinkronisasi berikutnya, hapus template dari server (setelah masa transisi sesuai kebijakan/legal hold), sediakan jalur alternatif absensi sesuai kebijakan HR.
- Pencabutan consent tidak menghapus riwayat absensi yang secara hukum wajib disimpan, tetapi data tersebut tidak boleh dipakai untuk pemrosesan biometrik baru.

## 4. Kebijakan Retensi dan Penghapusan

Nilai retensi berikut **usulan**; angka final harus ditetapkan perusahaan berdasarkan kewajiban hukum/HR. Jangan menganggap angka ini final tanpa persetujuan.

| Data | Usulan retensi | Tindakan saat berakhir |
|---|---|---|
| Template embedding aktif | Selama hubungan kerja aktif | Revoke + tombstone; hard-delete setelah masa tenggang persetujuan (usulan 30 hari untuk rollback/kesalahan administratif, **perlu approval**) |
| Template embedding mantan karyawan | Tidak ada setelah offboarding + masa tenggang | Hard-delete dari server; perangkat menghapus saat sync/TTL/revoke |
| Consent record | Dipelihara minimal selama diperlukan sebagai bukti hukum (usulan 5 tahun setelah berakhir, **perlu approval**) | Hapus/anonimkan sesuai kebijakan retensi |
| Riwayat absensi | Sesuai kebijakan HR/payroll (usulan 5 tahun, **perlu approval**) | Arsipkan/hapus sesuai kebijakan |
| Audit log | Usulan minimal 1 tahun; lebih lama untuk investigasi/legal hold (**perlu approval**) | Rotasi/arsip |
| Foto mentah enrollment | Tidak disimpan; jika ada persetujuan khusus, usulan maksimal 30 hari | Hapus otomatis |
| `attendance.photo` legacy | Tidak ada retensi target; usulan purge setelah migrasi dan approval | Backup terverifikasi sebelum hapus |

### 4.1 Prosedur penghapusan teknis
1. **Server**: revoke template (`revoked_at`), buat tombstone di package delta, naikkan `package_version`; setelah masa tenggang, hard-delete baris template + embedding; audit log mencatat alasan dan aktor.
2. **Perangkat**: pada sync delta, hapus template yang di-tombstone; hapus foto mentah (jika pernah ada); aplikasi tidak menyimpan embedding di log/share.
3. **Penghapusan menyeluruh perangkat**: hapus/rotate kunci SQLCipher di Android Keystore (crypto-shredding) + hapus file DB/WAL/SHM; nonaktifkan backup.
4. **Backup**: data biometrik baru tidak masuk backup otomatis; backup server dienkripsi dan tunduk retensi backup (usulan maksimal 30 hari setelah penghapusan utama, perlu approval).
5. **Verifikasi**: jalankan laporan verifikasi penghapusan (jumlah template sebelum/sesudah, tombstone terkirim, perangkat mengonfirmasi applied) dan simpan sebagai bukti non-biometrik.

### 4.2 Hak subjek data
- Permintaan akses: karyawan dapat meminta daftar metadata pemrosesan dan status template (tidak mengekspor embedding mentah secara default).
- Koreksi: perbaikan metadata via HR.
- Penghapusan: melalui prosedur offboarding/withdrawal; pencatatan permintaan.
- Keluhan: saluran ke DPO/HR.

## 5. RBAC — Akses, Ekspor, dan Pencabutan Template

| Peran | Lihat metadata & status | Lihat embedding/template mentah | Ekspor template | Revoke/delete template | Approve/revoke device | Ubah jadwal/kebijakan | Lihat audit log |
|---|---|---|---|---|---|---|---|
| Karyawan (subjek) | Hanya status miliknya | Tidak | Tidak | Tidak (mengajukan via HR) | Tidak | Tidak | Tidak |
| Operator Enrollment (HR) | Ya (terbatas) | Tidak | Tidak | Tidak | Tidak | Tidak | Tidak |
| Admin Kehadiran | Ya | Tidak | Tidak | Tidak | Tidak | Ya (jadwal), bukan kebijakan keamanan | Terbatas |
| Super Admin / Device Manager | Ya | Tidak (by default) | Tidak | Ya (revoke) dengan audit | Ya | Ya | Ya |
| Auditor / DPO | Ya (ringkas) | Tidak | Tidak | Tidak | Tidak | Tidak | Ya (read-only) |
| Break-glass Recovery (2 orang) | Terbatas | Hanya bila disetujui tertulis & terkunci | Hanya untuk migrasi resmi dengan enkripsi + dual approval | Ya saat insiden | Ya saat insiden | Terbatas | Ya |

Aturan tambahan:
- **Ekspor embedding**: dinonaktifkan default; jika mutlak perlu (migrasi vendor/exit), harus dual-control (dua approver), archive terenkripsi, password terpisah, dicatat di audit log, dan dihapus setelah migrasi.
- **Tidak ada endpoint/UI yang mengembalikan embedding ke browser secara rutin**; dashboard hanya menampilkan status (punya template/versi/kualitas), bukan isi vektor.
- **Revoke template** boleh dilakukan Super Admin/HR sesuai kebijakan; revoke perangkat wajib Super Admin + audit.
- Semua login admin wajib autentikasi kuat; audit log tidak dapat diedit oleh admin biasa.
- Pemisahan tugas: operator yang mendaftarkan wajah tidak boleh menjadi satu-satunya approver penghapusan/ekspor.

## 6. Offline Expiration dan Revocation Behavior

### 6.1 Parameter
- `offline_ttl_hours` dikonfigurasi server per device/kebijakan; **usulan default 72 jam**, perlu approval.
- `last_verified_at` ditetapkan server saat handshake/sync sukses, disimpan dalam DB terenkripsi; perangkat tidak boleh memundurkannya (gunakan server time + elapsedRealtime untuk menghitung sisa TTL).
- Perangkat menampilkan peringatan sebelum TTL habis (mis. sisa < 24 jam dan < 2 jam) di mode admin/maintenance, bukan mengganggu tampilan attendance.

### 6.2 Saat TTL habis (perangkat offline terlalu lama) — dikoreksi Phase 2
1. Perangkat masuk status **LOCKED/EXPIRED_LOCKED**: **menolak identifikasi biometrik baru dan event attendance baru**.
2. **Semua event attendance pending dan antrean sinkronisasi dipertahankan**; tidak ada antrean yang dihapus.
3. **Kunci enkripsi (Keystore-wrapped passphrase SQLCipher) dan database TIDAK dihapus otomatis**, karena bisa berisi attendance yang belum tersinkron. Tidak ada destructive wipe tanpa prosedur recovery terverifikasi.
4. Perangkat tetap boleh melakukan **sinkronisasi aman dan recovery** (handshake device bertanda tangan, upload antrean pending, ambil konfigurasi) untuk memperoleh revalidasi server.
5. Setelah server memverifikasi perangkat masih `approved`, server mengembalikan waktu terverifikasi/TTL; perangkat kembali normal setelah revalidasi. Sampai itu terjadi, attendance baru tetap diblokir.
6. Template lokal tetap terenkripsi dan tidak dipakai untuk identifikasi selama LOCKED; pembersihan template (bila diperlukan) adalah keputusan terpisah, bukan efek otomatis TTL.

### 6.3 Saat perangkat dicabut (revoked) — dipisahkan dari TTL
1. Admin menetapkan status `revoked` di server; audit log mencatat aktor, waktu, alasan.
2. Server langsung menolak handshake, unduhan manifest/package, dan upload attendance dari perangkat tersebut.
3. Saat perangkat online dan menerima `403 device_revoked`: perangkat masuk `REVOKED_LOCKED`, menghapus template biometrik dan metadata karyawan lokal, tetapi **tetap mempertahankan event attendance pending, antrean, database, dan kunci enkripsi** untuk prosedur recovery (tidak ada destructive wipe tanpa verifikasi).
4. Antrean attendance yang belum terkirim **tidak dikirim otomatis** karena sinkronisasi perangkat revoked ditolak; tetap terenkripsi dan hanya dapat dipulihkan melalui prosedur admin terotorisasi/break-glass dengan approval dan audit, atau dihapus setelah keputusan operator.
5. Aktivasi ulang memerlukan pendaftaran/approval admin eksplisit; template harus diunduh ulang.

### 6.4 Batasan yang harus dikomunikasikan
- Perangkat yang sedang offline **tidak dapat menerima pencabutan seketika**; ia dapat terus memakai data sampai `offline_ttl_hours` habis. Ini batasan inheren arsitektur offline.
- Pada perangkat yang sudah di-root/compromised, template yang telah diekstrak sebelum pencabutan tidak dapat ditarik kembali oleh revocation.
- Karena itu TTL adalah kontrol pembatas waktu, bukan jaminan penghapusan instan.

## 7. Audit & Kepatuhan Operasional

Wajib dicatat tanpa menyimpan embedding/foto:
- Consent granted/withdrawn (versi, waktu, aktor, kanal).
- Enrollment created/updated/revoked (employee_id, template_version, kualitas ringkas, aktor).
- Perubahan role/akses admin dan login admin (berhasil/gagal).
- Device register/approve/revoke/handshake gagal.
- Template package generated/applied (versi, signature status, jumlah tombstone).
- Ekspor (jika ada) dengan approval IDs dan hash archive.
- Offline TTL expired, lock, wipe, recovery event.

Laporan berkala (usulan bulanan) ke pemilik sistem: jumlah template aktif, perangkat approved/revoked, event attendance provisional, anomali PAD/konflik, penghapusan yang jatuh tempo.

## 8. Keputusan yang Perlu Persetujuan Anda

1. Masa retensi final dan dasar hukum (template, consent, attendance, audit).
2. Masa tenggang sebelum hard-delete template (usulan 30 hari).
3. Kebijakan penyimpanan citra enrollment (usulan: tidak disimpan).
4. Kebijakan penggunaan perangkat pribadi (BYOD) dan consent khusus.
5. Format/jalur alternatif absensi bagi karyawan yang menolak biometrik.
6. Apakah antrean `orphaned` perangkat revoked boleh dipulihkan lewat prosedur khusus atau dihapus.
7. Penetapan DPO/penanggung jawab privasi dan kontak karyawan.
