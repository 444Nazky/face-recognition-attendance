# Evaluasi Lapangan PAD & Konsistensi Embedding

## Kontrak embedding

Model, preprocessing, alignment, dan dimensi embedding admin dan mobile harus sama:

| Komponen | Nilai |
| --- | --- |
| Model | `experimental-browser-faceapi-128` (`@vladmandic/face-api` FaceRecognitionNet) |
| Dimensi | 128 |
| Preprocessing | `face-api:tiny-face-detector-320+landmark68+face-recognition-net-v1` |
| Alignment | `face-api-descriptor-128` |

- `/api/sync` mengirim metadata `embedding`; aplikasi mobile menolak sinkronisasi jika metadata atau panjang descriptor tidak cocok.
- Admin tidak bisa membuat sesi enrollment dengan model/dimensi di luar kontrak.
- PAD (`AntiSpoofing_bin_1.5_128.onnx`) hanya klasifikasi bona fide vs spoof, tidak dipakai untuk enrollment atau menghasilkan embedding.
- Stack terminal `auraface-v1-glintr100` (512-d) terpisah; jangan mencampur template 128-d admin ke model tersebut tanpa enrollment ulang.

## Evaluasi PAD dari kamera Android asli

Gunakan kamera perangkat yang dipakai di lapangan (Xiaomi/OPPO), bukan hanya dataset publik.

1. Kumpulkan klip/frame:
   - `samples/genuine/`: wajah asli dari beberapa jarak, sudut, pencahayaan, memakai/tanpa kacamata, bergerak wajar.
   - `samples/spoof/`: foto cetak, foto di layar HP, video replay di layar HP, dari beberapa jarak dan sudut.
   - Satu video = satu klip; folder berisi frame berurutan = satu klip.
2. Jalankan evaluasi dengan preprocessing + kebijakan yang sama dengan APK:

```bash
python3 scripts/evaluate-camera-frames.py \
  --genuine samples/genuine \
  --spoof samples/spoof \
  --fps 8 \
  --json /tmp/hasil-evaluasi-lapangan.json
```

Target awal: FRR wajah asli <= 2%, FAR spoof <= 5%. Jika belum memenuhi, perbaiki data/preprocessing/ambang PAD secara terpisah — jangan mengubah model face recognition atau mencampur data PAD ke training embedding.
