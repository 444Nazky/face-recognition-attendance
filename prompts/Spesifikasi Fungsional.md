# Spesifikasi Fungsional: Aplikasi Absensi Face Recognition & Dashboard HR

Dokumen ini merangkum daftar fungsi inti (_core features_) yang dibutuhkan untuk membangun ekosistem aplikasi **Absensi Face Recognition** berbasis mobile (Ionic) yang terintegrasi dengan web dashboard untuk rekapitulasi kehadiran dan ekspor laporan.

## 1. Aplikasi Mobile (Ionic + Capacitor)

### A. Autentikasi & Registrasi Biometrik (Face Enrollment)

- **Login Karyawan:** Masuk menggunakan NIP/Email dan password yang terdaftar di sistem HR perusahaan.
    
- **Device Binding (Penguncian Perangkat):** Mengikat akun karyawan ke satu ID perangkat (_Device ID_) tertentu untuk mencegah praktik titip absen lewat perangkat lain.
    
- **Pendaftaran Wajah Awal (**_**Face Enrollment**_**):**
    
    - Pemindaian wajah dari beberapa sudut (depan, serong kiri, serong kanan) saat pertama kali mendaftar untuk membentuk _face embedding_ yang akurat.
        
    - Validasi kualitas foto (memastikan pencahayaan cukup dan wajah tidak tertutup masker/kacamata hitam).
        

### B. Validasi Lokasi & Waktu (Geofencing & Anti-Spoofing)

- **Geofencing (Radius Lokasi):**
    
    - Mengecek koordinat GPS pengguna secara _real-time_ untuk memastikan karyawan berada di dalam radius kantor atau titik lokasi proyek yang diizinkan.
        
    - Mode **WFA / Dinas Luar** (opsional): Mengizinkan absensi di luar radius kantor dengan wajib menyertakan alasan dan persetujuan atasan.
        
- **Deteksi Fake GPS (**_**Mock Location Detection**_**):** Memblokir proses absensi jika sistem mendeteksi penggunaan aplikasi pengubah lokasi (_Fake GPS_) atau mode _developer_ yang memanipulasi koordinat.
    
- **Server Time Sync:** Menggunakan waktu dari server (bukan jam lokal perangkat) untuk mencegah manipulasi jam masuk/pulang.
    

### C. Pemindaian Wajah & Liveness Detection

- **Smart Face Overlay:**
    
    - Panduan bingkai oval di tengah layar dengan indikator visual (misal: bingkai berubah dari merah/putih menjadi hijau saat posisi wajah pas).
        
    - Instruksi panduan otomatis di layar (contoh: _"Dekatkan wajah ke kamera"_, _"Cahaya terlalu redup"_).
        
- **Active / Passive Liveness Detection:**
    
    - Memastikan yang dipindai adalah wajah manusia hidup secara langsung, bukan foto dari layar HP lain atau cetakan kertas (misal: instruksi berkedip, tersenyum, atau menoleh sekilas).
        
- **Pencocokan Wajah (**_**Face Verification**_**):** Membandingkan wajah yang dipindai dengan data _face embedding_ karyawan yang tersimpan (menggunakan ambang batas _similarity score_ tertentu).
    

### D. Alur Absensi & Izin

- **Check-In & Check-Out:** Tombol absen masuk dan pulang yang otomatis mencatat stempel waktu (_timestamp_), titik koordinat GPS, alamat lokasi, serta foto _selfie_ bukti kehadiran.
    
- **Absensi Istirahat / Lembur (Opsional):** Pencatatan waktu mulai dan selesai lembur (_overtime_).
    
- **Pengajuan Izin, Sakit, & Cuti:** Formulir pengajuan ketidakhadiran langsung dari aplikasi lengkap dengan fitur unggah bukti (misal: surat dokter dalam format foto/PDF).
    
- **Riwayat Kehadiran & Rekap Bulanan:** Kalender atau daftar log absensi pribadi karyawan beserta statusnya (_Tepat Waktu_, _Terlambat_, _Izin_, _Alpha_).
    

## 2. Web Dashboard (Manajemen Kehadiran & HR)

### A. Manajemen Data Karyawan & Pengaturan Shift

- **Master Data Karyawan:** Mengelola profil karyawan, departemen, jabatan, serta fitur reset _Device ID_ atau reset data wajah (_re-enrollment_) jika karyawan ganti HP.
    
- **Pengaturan Lokasi Kantor (**_**Geofence Management**_**):** Menentukan titik koordinat peta dan mengatur radius toleransi jarak absensi (misal: maksimal $50\text{ meter}$ dari titik kantor) untuk setiap cabang.
    
- **Manajemen Jadwal & Shift Kerja:** Mengatur jam masuk, jam pulang, toleransi keterlambatan, dan pembagian _shift_ (reguler maupun _shift_ bergilir).
    

### B. Monitoring & Verifikasi Kehadiran

- **Live Attendance Monitor:** Pantauan waktu nyata (_real-time_) siapa saja karyawan yang sudah _check-in_, terlambat, atau belum hadir hari ini.
    
- **Audit Log & Bukti Foto:** Tampilan detail setiap catatan absensi yang menampilkan foto _selfie_ saat absen, titik lokasi di peta mini, serta skor kemiripan wajah (_confidence score_).
    
- **Approval Cuti, Izin, & WFA:** Panel persetujuan bagi HR atau manajer untuk menyetujui (_Approve_) atau menolak (_Reject_) pengajuan izin maupun absensi di luar radius kantor.
    

### C. Rekapitulasi & Ekspor Laporan (`.xlsx`)

- **Filter Laporan:** Menyaring data kehadiran berdasarkan periode tanggal, departemen/divisi, cabang kantor, atau nama karyawan.
    
- **Kalkulasi Otomatis:** Menghitung total hari hadir, total menit keterlambatan, total jam kerja efektif, jam lembur, serta jumlah cuti/izin.
    
- **Ekspor ke Excel (`.xlsx`):** Mengunduh laporan absensi bulanan dalam format `.xlsx` yang siap digunakan untuk proses perhitungan gaji (_payroll_).
    

## 3. Ringkasan Alur Data (End-to-End Flow)

1. **Location Check:** Karyawan membuka menu Absen di aplikasi Ionic -> Sistem memvalidasi keaslian GPS dan mengecek radius _geofencing_.
    
2. **Liveness & Scan:** Kamera depan terbuka -> Sistem mendeteksi _liveness_ (kedipan/gerakan) dan mencocokkan wajah dengan profil karyawan.
    
3. **Submit:** Jika skor kemiripan wajah dan lokasi valid -> Aplikasi mengirim data (_timestamp_, koordinat, foto _selfie_) ke server.
    
4. **Record & Notify:** Server menyimpan log kehadiran dan memberikan notifikasi konfirmasi berhasil ke layar HP karyawan.
    
5. **Audit & Export (Dashboard):** Admin/HR memantau rekap harian di web dashboard -> Melakukan ekspor laporan bulanan ke `.xlsx`.