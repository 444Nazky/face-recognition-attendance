package com.karyamas.absensi.terminal.biometric

sealed class PipelineOutcome {
    object DisabledByFeatureFlag : PipelineOutcome()
    data class NotReady(val reason: String) : PipelineOutcome()
    object NoFace : PipelineOutcome()
    data class EmbeddingFailed(val reason: String) : PipelineOutcome()
    data class SpoofRejected(val pad: PadResult) : PipelineOutcome()
    data class UnknownEmployee(val outcome: IdentifyOutcome.Unknown) : PipelineOutcome()
    data class AmbiguousEmployee(val outcome: IdentifyOutcome.Ambiguous) : PipelineOutcome()
    data class Identified(
        val employeeId: String,
        val match: IdentifyOutcome.Matched,
        val pad: PadResult,
        val detection: FaceDetection,
    ) : PipelineOutcome()
}

/**
 * Multi-frame passive PAD aggregator. Keeps the last N frame scores and requires
 * at least requiredPasses real frames; returns unavailable if any result is unavailable.
 */
class PassivePadAggregator(
    private val windowSize: Int = 3,
    private val requiredPasses: Int = 2,
    private val threshold: Float = 0.5f,
) {
    private val recent = ArrayDeque<PadResult>()
    fun reset() = recent.clear()
    fun add(result: PadResult): PadResult {
        if (!result.available) {
            reset()
            return result
        }
        recent.addLast(result)
        while (recent.size > windowSize) recent.removeFirst()
        if (recent.size < requiredPasses) return PadResult(false, result.realProbability, "pad_collecting_frames")
        val passes = recent.count { (it.realProbability ?: 0f) >= threshold }
        val avg = recent.mapNotNull { it.realProbability }.average().toFloat()
        return if (passes >= requiredPasses) PadResult(true, avg, "") else PadResult(true, avg, "pad_rejected")
    }
}

class TerminalPipeline(
    private val registry: ModelRegistryConfig,
    private val detector: FaceDetectorAdapter,
    private val embedder: EmbeddingAdapter,
    private val pad: PassivePadAdapter,
    private val matcher: FaceMatcher1toN = FaceMatcher1toN(),
) {
    private var loaded = false

    private fun ensureLoaded() {
        if (loaded) return
        detector.load()
        embedder.load()
        pad.load()
        loaded = true
    }

    fun status(): Map<String, Any?> = mapOf(
        "identificationEnabled" to registry.featureFlags.biometricIdentificationEnabled,
        "attendanceAllowed" to registry.attendanceAllowed(),
        "detectorModel" to registry.detector.modelId,
        "embeddingModel" to registry.embedding.modelId,
        "padModel" to registry.pad.modelId,
        "padAllowInAttendance" to registry.pad.allowInAttendance,
        "embeddingProductionEnabled" to registry.embedding.productionEnabled,
        "padProductionEnabled" to registry.pad.productionEnabled,
    )

    fun process(frame: FaceFrame, templates: List<EmployeeTemplate>, padAggregator: PassivePadAggregator? = null): PipelineOutcome {
        if (!registry.featureFlags.biometricIdentificationEnabled) return PipelineOutcome.DisabledByFeatureFlag
        if (!registry.attendanceAllowed()) {
            return PipelineOutcome.NotReady("Model embedding/PAD belum diaktifkan untuk attendance (experimental/legal hold)")
        }
        return try {
            ensureLoaded()
            val detection = detector.detect(frame) ?: return PipelineOutcome.NoFace
            val vector = embedder.embed(frame, detection) ?: return PipelineOutcome.EmbeddingFailed("Embedding gagal atau dimensi tidak cocok")
            if (vector.size != registry.embedding.dimension) {
                return PipelineOutcome.EmbeddingFailed("Dimensi embedding ${vector.size} != registry ${registry.embedding.dimension}")
            }
            val padRaw = pad.check(frame, detection)
            val padResult = padAggregator?.add(padRaw) ?: padRaw
            if (!padResult.available) return PipelineOutcome.NotReady("PAD tidak tersedia: ${padResult.reason}")
            val realProb = padResult.realProbability ?: 0f
            if (realProb < registry.pad.threshold || padResult.reason == "pad_rejected") {
                return PipelineOutcome.SpoofRejected(padResult)
            }
            return when (val outcome = matcher.identify(vector, templates, registry.matcher)) {
                is IdentifyOutcome.Matched -> PipelineOutcome.Identified(outcome.employeeId, outcome, padResult, detection)
                is IdentifyOutcome.Ambiguous -> PipelineOutcome.AmbiguousEmployee(outcome)
                is IdentifyOutcome.Unknown -> PipelineOutcome.UnknownEmployee(outcome)
            }
        } catch (err: Throwable) {
            PipelineOutcome.NotReady("Pipeline error: ${err.message ?: err.javaClass.simpleName}")
        }
    }
}
