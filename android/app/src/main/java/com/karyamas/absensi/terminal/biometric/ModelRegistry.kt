package com.karyamas.absensi.terminal.biometric

import org.json.JSONObject
import java.io.File

data class FeatureFlags(
    val biometricIdentificationEnabled: Boolean = false,
    val allowExperimentalModels: Boolean = false,
)

data class DetectorConfig(
    val modelId: String,
    val modelFile: String,
    val inputSize: Int = 640,
    val scoreThreshold: Float = 0.6f,
    val nmsThreshold: Float = 0.3f,
)

data class EmbeddingConfig(
    val modelId: String,
    val modelFile: String,
    val dimension: Int,
    val inputSize: Int = 112,
    val experimental: Boolean = true,
    val productionEnabled: Boolean = false,
)

data class PadConfig(
    val modelId: String,
    val modelFile: String,
    val inputSize: Int = 80,
    val threshold: Float = 0.5f,
    val experimental: Boolean = true,
    val internalBenchmarkOnly: Boolean = true,
    val productionEnabled: Boolean = false,
    val allowInAttendance: Boolean = false,
)

data class ModelRegistryConfig(
    val schema: Int = 1,
    val featureFlags: FeatureFlags = FeatureFlags(),
    val detector: DetectorConfig,
    val embedding: EmbeddingConfig,
    val pad: PadConfig,
    val matcher: MatcherOptions = MatcherOptions(),
    val offlineTtlHours: Double = 72.0,
) {
    /**
     * A model may only participate in attendance when it is explicitly marked
     * production-enabled by a reviewed registry. Experimental/license-held models
     * stay disabled and return NotReady instead of fake results.
     */
    fun attendanceAllowed(): Boolean {
        if (!featureFlags.biometricIdentificationEnabled) return false
        if (embedding.experimental || !embedding.productionEnabled) return false
        if (pad.internalBenchmarkOnly || !pad.productionEnabled || !pad.allowInAttendance) return false
        if (pad.experimental) return false
        return true
    }
}

object ModelRegistry {
    fun default(): ModelRegistryConfig = ModelRegistryConfig(
        detector = DetectorConfig("yunet-2023mar", "face_detection_yunet_2023mar.onnx"),
        embedding = EmbeddingConfig(
            modelId = "auraface-v1-glintr100",
            modelFile = "glintr100.onnx",
            dimension = 512,
            experimental = true,
            productionEnabled = false,
        ),
        pad = PadConfig(
            modelId = "antispoofing-bin-1.5-128",
            modelFile = "AntiSpoofing_bin_1.5_128.onnx",
            inputSize = 128,
            threshold = 0.5f,
            experimental = true,
            internalBenchmarkOnly = true,
            productionEnabled = false,
            allowInAttendance = false,
        ),
        featureFlags = FeatureFlags(biometricIdentificationEnabled = false, allowExperimentalModels = false),
        offlineTtlHours = 72.0,
    )

    fun parse(json: String): ModelRegistryConfig {
        val root = JSONObject(json)
        val defaults = default()
        val flags = root.optJSONObject("featureFlags")
        val det = root.optJSONObject("detector")
        val emb = root.optJSONObject("embedding")
        val pad = root.optJSONObject("pad")
        val matcher = root.optJSONObject("matcher")
        val config = ModelRegistryConfig(
            schema = root.optInt("schema", 1),
            featureFlags = FeatureFlags(
                biometricIdentificationEnabled = flags?.optBoolean("biometricIdentificationEnabled", false) ?: false,
                allowExperimentalModels = flags?.optBoolean("allowExperimentalModels", false) ?: false,
            ),
            detector = DetectorConfig(
                modelId = det?.optString("modelId", defaults.detector.modelId) ?: defaults.detector.modelId,
                modelFile = det?.optString("modelFile", defaults.detector.modelFile) ?: defaults.detector.modelFile,
                inputSize = det?.optInt("inputSize", defaults.detector.inputSize) ?: defaults.detector.inputSize,
                scoreThreshold = det?.optDouble("scoreThreshold", defaults.detector.scoreThreshold.toDouble())?.toFloat() ?: defaults.detector.scoreThreshold,
                nmsThreshold = det?.optDouble("nmsThreshold", defaults.detector.nmsThreshold.toDouble())?.toFloat() ?: defaults.detector.nmsThreshold,
            ),
            embedding = EmbeddingConfig(
                modelId = emb?.optString("modelId", defaults.embedding.modelId) ?: defaults.embedding.modelId,
                modelFile = emb?.optString("modelFile", defaults.embedding.modelFile) ?: defaults.embedding.modelFile,
                dimension = emb?.optInt("dimension", defaults.embedding.dimension) ?: defaults.embedding.dimension,
                inputSize = emb?.optInt("inputSize", defaults.embedding.inputSize) ?: defaults.embedding.inputSize,
                experimental = emb?.optBoolean("experimental", true) ?: true,
                productionEnabled = emb?.optBoolean("productionEnabled", false) ?: false,
            ),
            pad = PadConfig(
                modelId = pad?.optString("modelId", defaults.pad.modelId) ?: defaults.pad.modelId,
                modelFile = pad?.optString("modelFile", defaults.pad.modelFile) ?: defaults.pad.modelFile,
                inputSize = pad?.optInt("inputSize", defaults.pad.inputSize) ?: defaults.pad.inputSize,
                threshold = pad?.optDouble("threshold", defaults.pad.threshold.toDouble())?.toFloat() ?: defaults.pad.threshold,
                experimental = pad?.optBoolean("experimental", true) ?: true,
                internalBenchmarkOnly = pad?.optBoolean("internalBenchmarkOnly", true) ?: true,
                productionEnabled = pad?.optBoolean("productionEnabled", false) ?: false,
                allowInAttendance = pad?.optBoolean("allowInAttendance", false) ?: false,
            ),
            matcher = MatcherOptions(
                matchThreshold = matcher?.optDouble("matchThreshold", defaults.matcher.matchThreshold.toDouble())?.toFloat() ?: defaults.matcher.matchThreshold,
                ambiguityMargin = matcher?.optDouble("ambiguityMargin", defaults.matcher.ambiguityMargin.toDouble())?.toFloat() ?: defaults.matcher.ambiguityMargin,
            ),
            offlineTtlHours = root.optDouble("offlineTtlHours", defaults.offlineTtlHours),
        )
        require(config.detector.inputSize > 0) { "detector.inputSize tidak valid" }
        require(config.embedding.dimension > 0) { "embedding.dimension tidak valid" }
        require(config.offlineTtlHours in 1.0..720.0) { "offlineTtlHours harus 1-720" }
        return config
    }

    fun load(file: File): ModelRegistryConfig = if (file.exists()) parse(file.readText()) else default()
}
