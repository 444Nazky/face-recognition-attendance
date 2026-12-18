package com.karyamas.absensi.terminal

import android.content.Context
import android.graphics.Bitmap
import com.karyamas.absensi.terminal.biometric.ArcFaceOnnxEmbedder
import com.karyamas.absensi.terminal.biometric.CustomAntiSpoofingPad
import com.karyamas.absensi.terminal.biometric.FaceFrame
import com.karyamas.absensi.terminal.biometric.ModelRegistry
import com.karyamas.absensi.terminal.biometric.ModelRegistryConfig
import com.karyamas.absensi.terminal.biometric.PassivePadAggregator
import com.karyamas.absensi.terminal.biometric.PipelineOutcome
import com.karyamas.absensi.terminal.biometric.TerminalPipeline
import com.karyamas.absensi.terminal.biometric.YunetDetector
import org.json.JSONObject
import java.io.File

/**
 * Runtime composition for terminal foundation. Feature flags and model registry
 * are read from app files; unverified models stay disabled by default.
 */
class TerminalRuntime(context: Context) {
    private val appContext = context.applicationContext
    private val registryFile = File(appContext.filesDir, "model_registry.json")
    private val modelDir = File(appContext.filesDir, "models")
    val registry: ModelRegistryConfig = runCatching { ModelRegistry.load(registryFile) }.getOrElse { ModelRegistry.default() }
    private val keyManager = SecureKeyManager(appContext)
    private var pipeline: TerminalPipeline? = null
    private var db: TerminalDatabase? = null
    private val padAggregator = PassivePadAggregator(threshold = registry.pad.threshold)

    @Synchronized
    fun database(): TerminalDatabase {
        db?.let { return it }
        val opened = TerminalDatabase(appContext, keyManager.getOrCreateDatabasePassphrase())
        db = opened
        return opened
    }

    private fun ensurePipeline(): TerminalPipeline {
        pipeline?.let { return it }
        val p = TerminalPipeline(
            registry = registry,
            detector = YunetDetector(registry.detector.modelId, File(modelDir, registry.detector.modelFile), registry.detector.inputSize, registry.detector.scoreThreshold, registry.detector.nmsThreshold),
            embedder = ArcFaceOnnxEmbedder(registry.embedding.modelId, File(modelDir, registry.embedding.modelFile), registry.embedding.dimension, registry.embedding.inputSize),
            pad = CustomAntiSpoofingPad(
                registry.pad.modelId,
                File(modelDir, registry.pad.modelFile),
                registry.pad.inputSize,
                allowedInAttendance = registry.pad.allowInAttendance,
            ),
        )
        pipeline = p
        return p
    }

    fun processFrame(bitmap: Bitmap, timestampMs: Long): PipelineOutcome {
        if (!registry.featureFlags.biometricIdentificationEnabled) return PipelineOutcome.DisabledByFeatureFlag
        if (!registry.attendanceAllowed()) {
            return PipelineOutcome.NotReady("Model embedding/PAD belum production-enabled di registry")
        }
        return try {
            val p = ensurePipeline()
            val templates = database().loadTemplates(registry.embedding.modelId)
            p.process(FaceFrame(bitmap, timestampMs), templates, padAggregator)
        } catch (err: Throwable) {
            PipelineOutcome.NotReady(err.message ?: "pipeline_init_failed")
        }
    }

    fun gateState(): TerminalGateState {
        val ttl = registry.offlineTtlHours
        val lastVerified = database().getConfig("last_server_verified_at_ms", "").toLongOrNull()
        val storedMode = runCatching { TerminalMode.valueOf(database().getConfig("gate_mode", TerminalMode.ACTIVE.name)) }.getOrDefault(TerminalMode.ACTIVE)
        if (storedMode == TerminalMode.REVOKED_LOCKED) return TerminalGateState(TerminalMode.REVOKED_LOCKED, lastVerified, ttl, "device_revoked")
        val eval = OfflineTtlPolicy(ttl).evaluate(lastVerified, ttl)
        if (eval.expired) return TerminalGateState(TerminalMode.EXPIRED_LOCKED, lastVerified, ttl, if (lastVerified == null) "not_server_verified" else "offline_ttl_expired")
        return TerminalGateState(TerminalMode.ACTIVE, lastVerified, ttl)
    }

    fun statusJson(): JSONObject {
        val modelsPresent = mapOf(
            "detector" to File(modelDir, registry.detector.modelFile).exists(),
            "embedding" to File(modelDir, registry.embedding.modelFile).exists(),
            "pad" to File(modelDir, registry.pad.modelFile).exists(),
        )
        val gate = runCatching { gateState() }.getOrElse { TerminalGateState(TerminalMode.EXPIRED_LOCKED, null, registry.offlineTtlHours, "db_unavailable") }
        val pending = runCatching { database().pendingCount() }.getOrElse { -1 }
        val pkgVersion = runCatching { database().getConfig("package_version", "0").toInt() }.getOrElse { 0 }
        return JSONObject().apply {
            put("identificationEnabled", registry.featureFlags.biometricIdentificationEnabled)
            put("attendanceAllowed", registry.attendanceAllowed())
            put("registrySource", if (registryFile.exists()) "file" else "default_feature_flags_disabled")
            put("detectorModel", registry.detector.modelId)
            put("embeddingModel", registry.embedding.modelId)
            put("embeddingExperimental", registry.embedding.experimental)
            put("embeddingProductionEnabled", registry.embedding.productionEnabled)
            put("padModel", registry.pad.modelId)
            put("padInternalBenchmarkOnly", registry.pad.internalBenchmarkOnly)
            put("padProductionEnabled", registry.pad.productionEnabled)
            put("padAllowInAttendance", registry.pad.allowInAttendance)
            put("modelsPresent", JSONObject(modelsPresent))
            put("offlineTtlHours", registry.offlineTtlHours)
            put("gateMode", gate.mode.name)
            put("lastServerVerifiedAtMs", gate.lastServerVerifiedAtMs ?: JSONObject.NULL)
            put("pendingAttendanceEvents", pending)
            put("packageVersion", pkgVersion)
            put("kioskModeRequired", false)
            put("databaseEncrypted", "sqlcipher")
            put("keyStorage", "AndroidKeystore AES-256-GCM wrapped passphrase")
        }
    }
}
