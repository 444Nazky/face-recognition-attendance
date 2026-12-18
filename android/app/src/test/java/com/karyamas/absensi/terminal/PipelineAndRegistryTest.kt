package com.karyamas.absensi.terminal

import com.karyamas.absensi.terminal.biometric.*
import org.junit.Assert.*
import org.junit.Test

private class FakeDetector(private val result: FaceDetection? = FaceDetection(DetectionBox(10f, 10f, 40f, 40f), 0.9f)) : FaceDetectorAdapter {
    override val modelId = "fake-detector"
    override fun load() {}
    override fun detect(frame: FaceFrame): FaceDetection? = result
}
private class FakeEmbedder(private val vec: FloatArray? = floatArrayOf(1f, 0f, 0f, 0f)) : EmbeddingAdapter {
    override val modelId = "fake-embedder"; override val dimension = 4
    override fun load() {}
    override fun embed(frame: FaceFrame, detection: FaceDetection): FloatArray? = vec
}
private class FakePad(private val result: PadResult = PadResult(true, 0.95f)) : PassivePadAdapter {
    override val modelId = "fake-pad"
    override fun load() {}
    override fun check(frame: FaceFrame, detection: FaceDetection): PadResult = result
}

class PipelineAndRegistryTest {
    private fun config(remember: (ModelRegistryConfig) -> ModelRegistryConfig = { it }) : ModelRegistryConfig {
        val json = """{"schema":1,"featureFlags":{"biometricIdentificationEnabled":true,"allowExperimentalModels":true},
            "detector":{"modelId":"registry-detector","modelFile":"x.onnx"},
            "embedding":{"modelId":"registry-embedder","modelFile":"e.onnx","dimension":4,"experimental":false,"productionEnabled":true},
            "pad":{"modelId":"registry-pad","modelFile":"p.onnx","experimental":false,"internalBenchmarkOnly":false,"productionEnabled":true,"allowInAttendance":true,"threshold":0.5},
            "matcher":{"matchThreshold":0.6,"ambiguityMargin":0.1},"offlineTtlHours":48}"""
        return remember(ModelRegistry.parse(json))
    }
    private val template = EmployeeTemplate("EMP-1", "Budi", "IT", 1, "registry-embedder", listOf(floatArrayOf(1f, 0f, 0f, 0f)))

    @Test fun defaultRegistryKeepsUnverifiedModelsDisabled() {
        val d = ModelRegistry.default()
        assertFalse(d.featureFlags.biometricIdentificationEnabled)
        assertFalse(d.attendanceAllowed())
        assertEquals(72.0, d.offlineTtlHours, 0.0)
        assertTrue(d.pad.internalBenchmarkOnly)
        assertFalse(d.pad.productionEnabled)
        assertFalse(d.pad.allowInAttendance)
        assertFalse(d.embedding.productionEnabled)
        assertEquals("antispoofing-bin-1.5-128", d.pad.modelId)
        assertEquals("AntiSpoofing_bin_1.5_128.onnx", d.pad.modelFile)
        assertEquals(128, d.pad.inputSize)
    }

    @Test fun cameraLifecycleInterruptionStopsAndAllowsRestart() {
        val c = CameraLifecycleController()
        c.requestStart(); c.onPermissionGranted(); c.onBound()
        assertEquals(CameraLifecycleState.RUNNING, c.state)
        // Simulate lifecycle interruption: camera service stopped by system/background.
        c.onStop()
        assertEquals(CameraLifecycleState.STOPPED, c.state)
        assertTrue(c.canStart())
        c.requestStart(); c.onPermissionGranted(); c.onBound()
        assertEquals(CameraLifecycleState.RUNNING, c.state)
        // Bind error transitions to ERROR and still allows a clean restart.
        c.onError("camera_interrupted")
        assertEquals(CameraLifecycleState.ERROR, c.state)
        assertEquals("camera_interrupted", c.lastError)
        c.requestStart(); c.onPermissionGranted()
        assertEquals(CameraLifecycleState.STARTING, c.state)
        assertNull(c.lastError)
    }

    @Test fun registryIsConfigurableAndValidatesTtl() {
        val c = config()
        assertEquals("registry-embedder", c.embedding.modelId)
        assertEquals(4, c.embedding.dimension)
        assertEquals(48.0, c.offlineTtlHours, 0.0)
        assertTrue(c.attendanceAllowed())
        try { ModelRegistry.parse("""{"offlineTtlHours":0,"detector":{"inputSize":640},"embedding":{"dimension":512}}"""); fail("should reject") } catch (e: IllegalArgumentException) { assertTrue(e.message!!.contains("offlineTtlHours")) }
    }

    @Test fun pipelineDisabledByFeatureFlagReturnsNoFakeResult() {
        val p = TerminalPipeline(ModelRegistry.default(), FakeDetector(), FakeEmbedder(), FakePad())
        assertTrue(p.process(frame(), listOf(template)) is PipelineOutcome.DisabledByFeatureFlag)
    }

    @Test fun pipelineRequiresProductionEnabledModelsAndPad() {
        val cfg = config { it.copy(embedding = it.embedding.copy(productionEnabled = false)) }
        val out = TerminalPipeline(cfg, FakeDetector(), FakeEmbedder(), FakePad()).process(frame(), listOf(template))
        assertTrue(out is PipelineOutcome.NotReady)
        val padUnavailable = TerminalPipeline(config(), FakeDetector(), FakeEmbedder(), FakePad(PadResult(false, null, "disabled"))).process(frame(), listOf(template))
        assertTrue(padUnavailable is PipelineOutcome.NotReady)
    }

    @Test fun pipelineIdentifiesSpoofRejectsAndAmbiguous() {
        val ok = TerminalPipeline(config(), FakeDetector(), FakeEmbedder(), FakePad()).process(frame(), listOf(template))
        assertTrue(ok is PipelineOutcome.Identified)
        assertEquals("EMP-1", (ok as PipelineOutcome.Identified).employeeId)

        val spoof = TerminalPipeline(config(), FakeDetector(), FakeEmbedder(), FakePad(PadResult(true, 0.1f))).process(frame(), listOf(template))
        assertTrue(spoof is PipelineOutcome.SpoofRejected)

        val amb = listOf(template, template.copy(employeeId = "EMP-2"))
        val ambiguous = TerminalPipeline(config(), FakeDetector(), FakeEmbedder(), FakePad()).process(frame(), amb)
        assertTrue(ambiguous is PipelineOutcome.AmbiguousEmployee)

        val unknown = TerminalPipeline(config(), FakeDetector(), FakeEmbedder(), FakePad()).process(frame(), emptyList())
        assertTrue(unknown is PipelineOutcome.UnknownEmployee)
    }

    @Test fun padAggregatorRequiresMultipleFrames() {
        val agg = PassivePadAggregator(windowSize = 3, requiredPasses = 2, threshold = 0.5f)
        val first = agg.add(PadResult(true, 0.9f))
        assertFalse(first.available)
        val second = agg.add(PadResult(true, 0.8f))
        assertTrue(second.available)
        assertEquals("", second.reason)
        agg.reset()
        agg.add(PadResult(true, 0.9f))
        val rejected = agg.add(PadResult(true, 0.2f))
        assertTrue(rejected.available)
        assertEquals("pad_rejected", rejected.reason)
    }

    @Test fun cameraLifecycleTransitions() {
        val c = CameraLifecycleController()
        assertEquals(CameraLifecycleState.IDLE, c.state)
        assertTrue(c.canStart())
        c.requestStart(); assertEquals(CameraLifecycleState.PERMISSION_REQUIRED, c.state)
        c.onPermissionGranted(); assertEquals(CameraLifecycleState.STARTING, c.state); assertFalse(c.canStart())
        c.onBound(); assertEquals(CameraLifecycleState.RUNNING, c.state)
        c.onStop(); assertEquals(CameraLifecycleState.STOPPED, c.state); assertTrue(c.canStart())
        c.onError("boom"); assertEquals(CameraLifecycleState.ERROR, c.state); assertEquals("boom", c.lastError)
        c.requestStart(); c.onPermissionDenied(); assertEquals(CameraLifecycleState.PERMISSION_DENIED, c.state)
    }

    private fun frame(): FaceFrame = FaceFrame(null, 1L)
}
