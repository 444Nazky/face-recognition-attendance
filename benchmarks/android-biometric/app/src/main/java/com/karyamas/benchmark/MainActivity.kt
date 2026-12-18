package com.karyamas.benchmark

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.Manifest
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.SystemClock
import android.util.Size
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.io.Closeable
import java.io.File
import java.nio.FloatBuffer
import java.util.Collections
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import kotlin.math.ceil

class MainActivity : AppCompatActivity() {
    private lateinit var statusView: TextView
    private lateinit var pathView: TextView
    private lateinit var previewView: PreviewView
    private lateinit var btnRun: Button
    private lateinit var btnStartCamera: Button
    private lateinit var btnStopCamera: Button

    private val ioExecutor: ExecutorService = Executors.newSingleThreadExecutor()
    private val analysisExecutor: ExecutorService = Executors.newSingleThreadExecutor()
    private var cameraProvider: ProcessCameraProvider? = null
    private var detector: Detector? = null
    private var cameraRunning = false
    private val frameSamples = CopyOnWriteArrayList<Double>()
    private val prepSamples = CopyOnWriteArrayList<Double>()
    private var frameCount = 0
    private var statsGeneration = 0

    private val modelDir: File
        get() {
            val ext = File(getExternalFilesDir(null), "models")
            if (ext.listFiles()?.isNotEmpty() == true) return ext
            return File(filesDir, "models")
        }
    private val resultDir: File
        get() = File(getExternalFilesDir(null), "results")

    private val permissionLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) startCamera() else statusView.text = "Camera permission denied."
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setTitle("Biometric Benchmark")
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(32, 32, 32, 32)
        }
        val header = TextView(this).apply {
            text = "Phase 1 Biometric Benchmark Harness\nModel dir: ${modelDir.absolutePath}\n" +
                "Run push_models.sh to copy ONNX artifacts into the app files dir."
            textSize = 13f
        }
        root.addView(header)
        btnRun = Button(this).apply {
            text = "Run model + matcher benchmark"
            setOnClickListener { runSyntheticBenchmark() }
        }
        root.addView(btnRun)
        btnStartCamera = Button(this).apply {
            text = "Start CameraX + YuNet latency test"
            setOnClickListener { requestCameraAndStart() }
        }
        root.addView(btnStartCamera)
        btnStopCamera = Button(this).apply {
            text = "Stop camera"
            isEnabled = false
            setOnClickListener { stopCamera() }
        }
        root.addView(btnStopCamera)
        previewView = PreviewView(this).apply {
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 720)
        }
        root.addView(previewView)
        statusView = TextView(this).apply {
            text = "Idle."
            textSize = 13f
            setPadding(0, 24, 0, 0)
        }
        root.addView(statusView)
        pathView = TextView(this).apply {
            textSize = 11f
        }
        root.addView(pathView)
        val scroll = ScrollView(this).apply { addView(root) }
        setContentView(scroll)
        if (intent.getBooleanExtra("autorun_models", false)) {
            window.decorView.postDelayed({ runSyntheticBenchmark() }, 800)
        }
        if (intent.getBooleanExtra("autorun_camera", false)) {
            window.decorView.postDelayed({ requestCameraAndStart() }, 1200)
        }
    }

    private fun requestCameraAndStart() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            startCamera()
        } else {
            permissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    private fun runSyntheticBenchmark() {
        stopCamera()
        btnRun.isEnabled = false
        statusView.text = "Running synthetic model and matcher benchmark..."
        ioExecutor.execute {
            try {
                val out = File(resultDir, "phase1-model-benchmark-${System.currentTimeMillis()}.json")
                val result = ModelBenchmark.runSynthetic(this, modelDir, out)
                runOnUiThread {
                    statusView.text = summarize(result)
                    pathView.text = "Saved: ${out.absolutePath}"
                    btnRun.isEnabled = true
                }
            } catch (e: Throwable) {
                runOnUiThread {
                    statusView.text = "Benchmark failed: ${e.message}"
                    btnRun.isEnabled = true
                }
            }
        }
    }

    private fun summarize(result: JSONObject): String {
        val sb = StringBuilder()
        val models = result.getJSONArray("models")
        for (i in 0 until models.length()) {
            val m = models.getJSONObject(i)
            val id = m.optString("id")
            val status = m.optString("status")
            if (status == "ok") {
                sb.append("$id OK  init=${m.optDouble("sessionInitMs")}ms  p50=${m.optDouble("p50Ms")}ms  p95=${m.optDouble("p95Ms")}ms\n")
            } else {
                sb.append("$id $status ${m.optString("error")}\n")
            }
        }
        val matcher = result.optJSONObject("matcher1toN")
        if (matcher != null) {
            sb.append("Matcher 1000x3x512 (synthetic compute) p50=${matcher.optDouble("p50Ms")}ms p95=${matcher.optDouble("p95Ms")}ms\n")
        }
        sb.append("\n" + result.toString(2))
        return sb.toString()
    }

    private fun startCamera() {
        if (cameraRunning) return
        val modelFile = File(modelDir, "face_detection_yunet_2023mar.onnx")
        if (!modelFile.exists()) {
            statusView.text = "Missing detector artifact: ${modelFile.absolutePath}\nPush models first (benchmarks/android-biometric/scripts/push_models.sh)."
            return
        }
        try {
            detector = Detector(modelFile)
        } catch (e: Throwable) {
            statusView.text = "Failed to load detector: ${e.message}"
            return
        }
        frameSamples.clear()
        prepSamples.clear()
        frameCount = 0
        val generation = ++statsGeneration
        val future = ProcessCameraProvider.getInstance(this)
        future.addListener({
            try {
                val provider = future.get()
                cameraProvider = provider
                val preview = Preview.Builder().build().also { it.setSurfaceProvider(previewView.surfaceProvider) }
                val analysis = ImageAnalysis.Builder()
                    .setTargetResolution(Size(640, 480))
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
                    .build()
                analysis.setAnalyzer(analysisExecutor, FrameAnalyzer())
                provider.unbindAll()
                provider.bindToLifecycle(this, CameraSelector.DEFAULT_FRONT_CAMERA, preview, analysis)
                cameraRunning = true
                btnStartCamera.isEnabled = false
                btnStopCamera.isEnabled = true
                statusView.text = "CameraX analyzer running (front camera, YuNet inference). Waiting for frames..."
                scheduleStats(generation)
            } catch (e: Throwable) {
                statusView.text = "CameraX bind failed: ${e.message}"
                stopCamera()
            }
        }, ContextCompat.getMainExecutor(this))
    }

    private fun scheduleStats(generation: Int) {
        statusView.postDelayed({
            if (!cameraRunning || generation != statsGeneration) return@postDelayed
            val fps = if (frameSamples.isEmpty()) 0.0 else {
                val elapsed = (frameSamples.lastOrNull() ?: 0.0)
                frameCount.toDouble()
            }
            val cameraSummary = buildCameraSummary()
            statusView.text = "CameraX+ORT running. frames=$frameCount\n$cameraSummary"
            scheduleStats(generation)
        }, 1500)
    }

    private fun buildCameraSummary(): String {
        fun stats(list: List<Double>): String {
            if (list.isEmpty()) return "n/a"
            val s = list.sorted()
            val p50 = s[(ceil(s.size * 0.5).toInt() - 1).coerceIn(0, s.size - 1)]
            val p95 = s[(ceil(s.size * 0.95).toInt() - 1).coerceIn(0, s.size - 1)]
            return "p50=${"%.2f".format(p50)}ms p95=${"%.2f".format(p95)}ms"
        }
        return "preprocess ${stats(prepSamples)} | ORT detector ${stats(frameSamples)}"
    }

    private fun stopCamera() {
        statsGeneration += 1
        cameraRunning = false
        try {
            cameraProvider?.unbindAll()
        } catch (_: Throwable) {
        }
        try {
            detector?.close()
        } catch (_: Throwable) {
        }
        detector = null
        runOnUiThread {
            if (::btnStartCamera.isInitialized) {
                btnStartCamera.isEnabled = true
                btnStopCamera.isEnabled = false
            }
        }
    }

    private fun writeCameraSnapshot() {
        if (frameCount == 0) return
        try {
            val result = JSONObject().apply {
                put("schema", 1)
                put("generatedAtEpochMs", System.currentTimeMillis())
                put("scope", "android_camera_frame_stage_latency_preprocessing_and_yunet_only")
                put("frames", frameCount)
                put("preprocessSamplesMs", prepSamples.takeLast(300).toList().let { org.json.JSONArray(it) })
                put("detectorSamplesMs", frameSamples.takeLast(300).toList().let { org.json.JSONArray(it) })
                put("note", "Front camera ImageAnalysis RGBA -> NCHW preprocessing + YuNet forward inference only. No face decode/postprocess, no accuracy metric.")
            }
            val out = File(resultDir, "phase1-camera-stats-${System.currentTimeMillis()}.json")
            out.parentFile?.mkdirs()
            out.writeText(result.toString(2))
            pathView.text = "Saved: ${out.absolutePath}"
        } catch (_: Throwable) {
        }
    }

    private inner class FrameAnalyzer : ImageAnalysis.Analyzer {
        override fun analyze(image: ImageProxy) {
            try {
                val prepStart = SystemClock.elapsedRealtimeNanos()
                val input = rgbaToYunetInput(image)
                val prepMs = (SystemClock.elapsedRealtimeNanos() - prepStart) / 1_000_000.0
                val ortStart = SystemClock.elapsedRealtimeNanos()
                detector?.run(input)
                val ortMs = (SystemClock.elapsedRealtimeNanos() - ortStart) / 1_000_000.0
                frameCount += 1
                prepSamples.add(prepMs)
                frameSamples.add(ortMs)
                while (prepSamples.size > 300) prepSamples.removeAt(0)
                while (frameSamples.size > 300) frameSamples.removeAt(0)
            } catch (_: Throwable) {
            } finally {
                image.close()
            }
        }
    }

    override fun onDestroy() {
        stopCamera()
        writeCameraSnapshot()
        ioExecutor.shutdownNow()
        analysisExecutor.shutdownNow()
        super.onDestroy()
    }
}

private fun round3(v: Double): Double = Math.round(v * 1000.0) / 1000.0

/**
 * Minimal camera-frame preprocessing for latency harness only:
 * nearest-neighbor resize from ImageProxy RGBA_8888 into 1x3x640x640 float32 NCHW.
 * Channel order (BGR) and normalization MUST be validated against the official
 * model preprocessing in Phase 2 before any accuracy claim.
 */
private fun rgbaToYunetInput(image: ImageProxy): FloatArray {
    val w = image.width
    val h = image.height
    val plane = image.planes[0]
    val buffer = plane.buffer
    val rowStride = plane.rowStride
    val pixelStride = if (plane.pixelStride > 0) plane.pixelStride else 4
    val outW = 640
    val outH = 640
    val planeSize = outW * outH
    val out = FloatArray(3 * planeSize)
    for (y in 0 until outH) {
        val sy = (y.toLong() * h / outH).toInt().coerceIn(0, h - 1)
        val srcRow = sy * rowStride
        for (x in 0 until outW) {
            val sx = (x.toLong() * w / outW).toInt().coerceIn(0, w - 1)
            val idx = srcRow + sx * pixelStride
            val r = (buffer.get(idx).toInt() and 0xFF).toFloat()
            val g = (buffer.get(idx + 1).toInt() and 0xFF).toFloat()
            val b = (buffer.get(idx + 2).toInt() and 0xFF).toFloat()
            val dst = y * outW + x
            out[dst] = b
            out[planeSize + dst] = g
            out[2 * planeSize + dst] = r
        }
    }
    return out
}

private class Detector(modelFile: File) : Closeable {
    private val env = OrtEnvironment.getEnvironment()
    private val options = OrtSession.SessionOptions().apply {
        setIntraOpNumThreads(Runtime.getRuntime().availableProcessors().coerceIn(1, 4))
        setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
    }
    private val session = env.createSession(modelFile.absolutePath, options)
    private val inputName = session.inputNames.iterator().next()
    private val shape = longArrayOf(1, 3, 640, 640)

    fun run(input: FloatArray) {
        val tensor = OnnxTensor.createTensor(env, FloatBuffer.wrap(input), shape)
        val result = session.run(Collections.singletonMap(inputName, tensor))
        result.close()
        tensor.close()
    }

    override fun close() {
        session.close()
        options.close()
    }
}
