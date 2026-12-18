# Native Android Plugin & Terminal Foundation

Package: `com.karyamas.absensi.terminal` (android/app/src/main/java/...).
Capacitor plugin name: `BiometricTerminal` (didaftarkan di `MainActivity.java`).

## 1. Capacitor Methods

| Method | Input | Output / Event |
|---|---|---|
| `getStatus()` | — | Status JSON: `identificationEnabled`, `attendanceAllowed`, registrySource, detector/embedding/PAD model & flags, `modelsPresent`, `offlineTtlHours`, `gateMode`, `pendingAttendanceEvents`, `packageVersion`, `kioskModeRequired:false`, `databaseEncrypted:"sqlcipher"`, `keyStorage`, `cameraLifecycle`, `framesProcessed`, `xnnpackBaseline:true`. |
| `configureEndpoint({endpoint})` | URL basis API | Simpan endpoint lokal (`DeviceIdentity` prefs) untuk sync WorkManager. |
| `getDeviceIdentity()` | — | `{deviceId, publicKeyBase64Der, endpointConfigured}` — kunci ECDSA P-256 non-exportable di Android Keystore. |
| `startCamera()` | — | Minta izin CAMERA bila perlu (Capacitor `@Permission` alias `camera`), bind CameraX `ImageAnalysis` depan 640×480 RGBA `KEEP_ONLY_LATEST`, resolve `{cameraLifecycle}` dan emit event `cameraState` + `frameProcessed` (privacy-safe: tidak mengirim bitmap/embedding mentah ke JS). |
| `stopCamera()` | — | Unbind CameraX, hentikan executor, state STOPPED. |
| `syncNow()` | — | Jadwalkan periodic unique work + one-time WorkManager sync (`SyncWorker`). |

Plugin contract test JVM (`PluginContractTest`) memverifikasi anotasi `@CapacitorPlugin(name="BiometricTerminal")`, semua `@PluginMethod`, dan `cameraPermissionCallback`.

## 2. CameraX Lifecycle

`CameraLifecycleController` (pure Kotlin) state: `IDLE → PERMISSION_REQUIRED → PERMISSION_DENIED | STARTING → RUNNING → STOPPED | ERROR`.
`TerminalCameraService`:
- bind `ProcessCameraProvider` ke LifecycleOwner Activity (front camera), `ImageAnalysis` 640×480, `STRATEGY_KEEP_ONLY_LATEST`, output `RGBA_8888`.
- konversi ImageProxy → Bitmap in-memory, teruskan ke `TerminalRuntime.processFrame(bitmap, tsMs)`, bitmap di-recycle di `finally`; tidak ada penyimpanan frame/foto.
- error bind → state ERROR dengan pesan; stop melepas semua use case.

## 3. Model Registry (`model_registry.json`)

Dibaca dari `context.filesDir/model_registry.json`; bila tidak ada → `ModelRegistry.default()` dengan **feature flag OFF**:

```json
{
  "schema": 1,
  "featureFlags": { "biometricIdentificationEnabled": false, "allowExperimentalModels": false },
  "detector": { "modelId": "yunet-2023mar", "modelFile": "face_detection_yunet_2023mar.onnx", "inputSize": 640, "scoreThreshold": 0.6, "nmsThreshold": 0.3 },
  "embedding": { "modelId": "auraface-v1-glintr100", "modelFile": "glintr100.onnx", "dimension": 512, "inputSize": 112, "experimental": true, "productionEnabled": false },
  "pad": { "modelId": "minifasnet-v2", "modelFile": "2.7_80x80_MiniFASNetV2.onnx", "inputSize": 80, "threshold": 0.5, "experimental": true, "internalBenchmarkOnly": true, "productionEnabled": false, "allowInAttendance": false },
  "matcher": { "matchThreshold": 0.6, "ambiguityMargin": 0.1 },
  "offlineTtlHours": 72
}
```

Aturan:
- Model embedding tidak di-hardcode AuraFace sebagai permanen: `modelId`, `modelFile`, `dimension`, `inputSize` berasal registry.
- `attendanceAllowed()` mensyaratkan feature flag identifikasi ON **dan** embedding production-enabled/non-experimental **dan** PAD production-enabled, non-experimental, non-internal-benchmark-only, `allowInAttendance=true`.
- Bila tidak memenuhi: `TerminalPipeline` mengembalikan `DisabledByFeatureFlag`/`NotReady`, bukan hasil palsu.
- MiniFASNet tetap internal-benchmark-only secara default karena lisensi bobot komersial belum jelas.

## 4. Adapter & Pipeline

- `FaceDetectorAdapter.detect(FaceFrame) -> FaceDetection?` — default `YunetDetector` (ONNX Runtime Android 1.32.0; XNNPACK dipanggil via `addXnnpack` fallback CPU); decode 12 output tensor; eksperimental, belum tervalidasi akurasi.
- `EmbeddingAdapter.embed(FaceFrame, FaceDetection) -> FloatArray?` — `ArcFaceOnnxEmbedder` memakai preprocessing IMAGENET_1275_BGR dan L2-normalisasi; dimensi dicek terhadap registry; eksperimental.
- `PassivePadAdapter.check(FaceFrame, FaceDetection) -> PadResult` — `MiniFasNetPad`; mengembalikan `available=false` bila `allowInAttendance=false`; `PassivePadAggregator` mengumpulkan multi-frame dan menolak bila bukti kurang.
- `TerminalPipeline.process(frames, templates, padAggregator)` → `Identified | AmbiguousEmployee | UnknownEmployee | SpoofRejected | NoFace | EmbeddingFailed | NotReady | DisabledByFeatureFlag`.
- `FaceMatcher1toN` menghitung cosine similarity terhadap semua template/embedding; hasil `Matched` hanya jika top1 ≥ threshold dan margin top1−top2 ≥ `ambiguityMargin`; jika top-2 dekat → `Ambiguous`, bukan memilih tebakan.

## 5. Local Database & Keystore

- `SecureKeyManager`: pasangan passphrase SQLCipher acak 32 byte; dibungkus AES-256-GCM oleh key Android Keystore (StrongBox diminta bila tersedia, fallback TEE/software); hanya wrapped ciphertext + IV disimpan di SharedPreferences; raw key tidak pernah persist.
- `TerminalDatabase` (`SQLCipher` `net.zetetic:sqlcipher-android:4.22.0`): tabel `employees`, `face_templates` (embeddings JSON, versi, revoked), `schedules`, `attendance_events` (event_uuid unik, batch_uuid, sync_status, provisional), `sync_queue`, `device_config`, `model_registry`.
- `applyTemplateSnapshot(employees, templates, packageVersion, fullSnapshot=true, revokedTemplateIds=[])`: full snapshot me-revoke template yang hilang; delta hanya me-revoke tombstone yang diberikan dan tetap mempertahankan template lain; satu transaksi.
- Tidak ada kolom foto/citra mentah.

## 6. Attendance, TTL, Revocation, Sync

- `AttendanceStateMachine`: shift harian & overnight, grace in/out, check-in sebelum check-out, duplicate scan dalam dedupe window, shift selesai, unknown/inactive; output deterministik.
- `TerminalAttendanceService.recordScan`: gate aktif → state machine → UUID event + batch UUID → insert pending; TTL expired/revoked/not_verified → `Blocked`, tidak membuat event.
- `OfflineTtlPolicy`: default 72h (configurable dari server/config), expiry tidak pernah menghapus key/DB/pending; revalidasi server mengembalikan ACTIVE; revocation state terpisah.
- `TerminalDatabase.markOfflineTtlExpired` hanya set status, tidak DELETE; `applyVerifiedDeviceRevocation` (hanya setelah response `device_revoked` terverifikasi) menghapus `face_templates`+`employees` sambil mempertahankan pending events/sync_queue/key/DB.
- `TerminalSyncManager` mengelompokkan pending per `batchUuid`, upload via `AttendanceSyncTransport` (implementasi HTTP signed `HttpTerminalSyncTransport`), menandai ack idempotent, mempertahankan event jika gagal, dan mengaplikasikan revalidasi serverTime/ttl setelah ack sukses; mode REVOKED_LOCKED menolak sync.
- `SyncWorker` + `TerminalSyncScheduler`: WorkManager periodic 15 menit unique + immediate work; network constraint; retry backoff; tanpa endpoint → sukses no-op dengan status `endpoint_not_configured` (tidak fake sync).

## 7. Integrasi UI Mobile

Phase 2 hanya menyiapkan wrapper TypeScript `src/lib/ts/biometricTerminal.ts` (`BiometricTerminal` registered plugin + typed status). Layar scan mobile existing belum diganti; integrasi UI native penuh dan attendance otomatis adalah Phase 3 setelah physical-device validation dan approval.
