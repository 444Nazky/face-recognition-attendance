# Phase 1 Biometric Benchmark Harness

Isolasi penuh dari aplikasi produksi (`src/`, `server/`, `android/` tidak disentuh). Harness ini hanya untuk pengukuran model, preprocessing, dan kompatibilitas CameraX + ONNX Runtime sebelum implementasi Fase 2.

## Isi

- `models/manifest.json` — daftar artifact resmi, URL, pinned commit, ukuran, SHA-256, lisensi.
- `tools/fetch_models.mjs` — unduh artifact upstream + `.pth` MiniFASNet dan verifikasi SHA-256.
- `tools/convert_minifas.py` — konversi `.pth` -> ONNX (torch, opset 11) + cek ekuivalensi numerik terhadap ORT.
- `tools/host_compat.py` — cek struktur ONNX + latency sintetis di host x86_64 (BUKAN hasil hardware Android).
- `android-biometric/` — aplikasi benchmark Android Kotlin: CameraX ImageAnalysis + ONNX Runtime Android 1.32.0.
- `android-biometric/scripts/push_models.sh` — push model ke `files/models` milik app (memerlukan debug build terpasang).

## Alur menjalankan

```bash
# 1. Ambil artifact resmi dan verifikasi SHA-256
node benchmarks/tools/fetch_models.mjs

# 2. Konversi MiniFASNet .pth -> ONNX (butuh torch; max diff diverifikasi terhadap ORT)
python benchmarks/tools/convert_minifas.py

# 3. Cek kompatibilitas ONNX di host (opsional, hasil bukan hardware Android)
python benchmarks/tools/host_compat.py

# 4. Build harness Android
cd benchmarks/android-biometric
./gradlew :app:assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
./scripts/push_models.sh

# 5. Jalankan benchmark synthetic model + matcher (hasil JSON di files/results)
adb shell am start -n com.karyamas.benchmark/.MainActivity --ez autorun_models true

# 6. (Opsional, butuh izin kamera) uji CameraX + YuNet forward
adb shell pm grant com.karyamas.benchmark android.permission.CAMERA
adb shell am start -n com.karyamas.benchmark/.MainActivity --ez autorun_camera true
# tekan back / tutup activity agar snapshot kamera ditulis
adb shell input keyevent 4

# Ambil hasil
adb pull /sdcard/Android/data/com.karyamas.benchmark/files/results \
  benchmarks/results/$(adb shell getprop ro.product.model | tr -d '\r')
```

## Batasan yang disengaja

- Tidak ada data karyawan asli, tidak ada foto asli, tidak ada klaim akurasi.
- Benchmark sintetis hanya mengukur latency inference model dan operasi matcher 1.000×3×512 compute-only.
- Kode `rgbaToYunetInput` di harness adalah placeholder latency: resize nearest-neighbor + BGR NCHW; belum diturunkan/divalidasi terhadap preprocessing & decoding resmi YuNet.
- Decode output YuNet (12 tensor) dan face alignment belum diimplementasikan di harness ini.
- Hasil emulator ditandai terpisah dan TIDAK BOLEH diklaim sebagai hasil hardware.
