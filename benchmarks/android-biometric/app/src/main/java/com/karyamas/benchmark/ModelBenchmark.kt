package com.karyamas.benchmark

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.app.ActivityManager
import android.content.Context
import android.os.Build
import android.os.Debug
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.FloatBuffer
import java.util.Collections
import kotlin.math.ceil
import kotlin.math.sqrt
import kotlin.random.Random

data class ModelSpec(
    val id: String,
    val file: String,
    val role: String,
    val channels: Int,
    val height: Int,
    val width: Int,
    val warmup: Int,
    val runs: Int
)

object ModelSpecs {
    // Shapes were verified from ONNX graph inputs in Phase 1 (see docs/attendance/evidence/phase1-host-ort-results.json).
    val all = listOf(
        ModelSpec("yunet_2023mar", "face_detection_yunet_2023mar.onnx", "face_detection", 3, 640, 640, 3, 30),
        ModelSpec("auraface_v1_glintr100", "glintr100.onnx", "face_embedding", 3, 112, 112, 3, 15),
        ModelSpec("minifasnet_v2", "2.7_80x80_MiniFASNetV2.onnx", "passive_pad", 3, 80, 80, 3, 30),
        ModelSpec("minifasnet_v1se", "4_0_0_80x80_MiniFASNetV1SE.onnx", "passive_pad", 3, 80, 80, 3, 30)
    )
}

private fun percentile(sorted: List<Double>, p: Double): Double {
    if (sorted.isEmpty()) return 0.0
    val idx = (ceil(sorted.size * p).toInt() - 1).coerceIn(0, sorted.size - 1)
    return sorted[idx]
}

object ModelBenchmark {
    private fun pssKb(): Int {
        val info = Debug.MemoryInfo()
        Debug.getMemoryInfo(info)
        return info.totalPss
    }

    private fun deviceInfo(context: Context): JSONObject {
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val mi = ActivityManager.MemoryInfo()
        am.getMemoryInfo(mi)
        return JSONObject().apply {
            put("manufacturer", Build.MANUFACTURER)
            put("model", Build.MODEL)
            put("device", Build.DEVICE)
            put("hardware", Build.HARDWARE)
            put("abis", JSONArray(Build.SUPPORTED_ABIS.toList()))
            put("androidRelease", Build.VERSION.RELEASE)
            put("sdkInt", Build.VERSION.SDK_INT)
            put("cpuCores", Runtime.getRuntime().availableProcessors())
            put("totalMemMb", mi.totalMem / (1024 * 1024))
            put("maxHeapMb", Runtime.getRuntime().maxMemory() / (1024 * 1024))
            put("onnxruntimeCoordinate", "com.microsoft.onnxruntime:onnxruntime-android:1.32.0")
        }
    }

    private fun runOneModel(
        env: OrtEnvironment,
        spec: ModelSpec,
        modelDir: File,
        threads: Int
    ): JSONObject {
        val file = File(modelDir, spec.file)
        if (!file.exists()) {
            return JSONObject().apply {
                put("id", spec.id)
                put("file", spec.file)
                put("role", spec.role)
                put("status", "missing_artifact")
                put("expectedPath", file.absolutePath)
            }
        }
        val beforePss = pssKb()
        val opts = OrtSession.SessionOptions().apply {
            setIntraOpNumThreads(threads)
            setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
        }
        val initStart = SystemClock.elapsedRealtimeNanos()
        val session = env.createSession(file.absolutePath, opts)
        val initMs = (SystemClock.elapsedRealtimeNanos() - initStart) / 1_000_000.0
        try {
            val inputName = session.inputNames.iterator().next()
            val totalFloats = spec.channels * spec.height * spec.width
            val rng = Random(42)
            val inputArray = FloatArray(totalFloats) { if (spec.role == "face_detection") rng.nextFloat() * 255f else rng.nextFloat() * 2f - 1f }
            val shape = longArrayOf(1, spec.channels.toLong(), spec.height.toLong(), spec.width.toLong())
            val tensor = OnnxTensor.createTensor(env, FloatBuffer.wrap(inputArray), shape)
            val inputs = Collections.singletonMap(inputName, tensor)
            try {
                repeat(spec.warmup) {
                    val result = session.run(inputs)
                    result.close()
                }
                val samples = ArrayList<Double>(spec.runs)
                repeat(spec.runs) {
                    val t0 = SystemClock.elapsedRealtimeNanos()
                    val result = session.run(inputs)
                    val dt = (SystemClock.elapsedRealtimeNanos() - t0) / 1_000_000.0
                    result.close()
                    samples.add(dt)
                }
                val sorted = samples.sorted()
                val afterPss = pssKb()
                return JSONObject().apply {
                    put("id", spec.id)
                    put("file", spec.file)
                    put("role", spec.role)
                    put("status", "ok")
                    put("sizeBytes", file.length())
                    put("inputShape", JSONArray(shape.toList()))
                    put("inputName", inputName)
                    put("threads", threads)
                    put("sessionInitMs", round3(initMs))
                    put("runs", spec.runs)
                    put("p50Ms", round3(percentile(sorted, 0.50)))
                    put("p95Ms", round3(percentile(sorted, 0.95)))
                    put("minMs", round3(sorted.first()))
                    put("maxMs", round3(sorted.last()))
                    put("pssBeforeKb", beforePss)
                    put("pssAfterKb", afterPss)
                    put("deltaPssKb", afterPss - beforePss)
                    put("syntheticInputOnly", true)
                    put("note", "Synthetic tensor latency; NOT recognition accuracy and NOT full CameraX pipeline latency.")
                }
            } finally {
                tensor.close()
            }
        } finally {
            session.close()
            opts.close()
        }
    }

    // Synthetic compute-only matcher microbenchmark for 1,000 employees x 3 templates x 512-d.
    // It does NOT measure recognition accuracy and does NOT use real employee data.
    private fun matcherMicrobenchmark(employees: Int = 1000, templatesPerEmployee: Int = 3, dim: Int = 512, probes: Int = 20, runs: Int = 10): JSONObject {
        val rng = Random(7)
        val templateCount = employees * templatesPerEmployee
        val db = FloatArray(templateCount * dim)
        for (i in 0 until templateCount * dim) db[i] = rng.nextFloat() * 2f - 1f
        for (t in 0 until templateCount) {
            var norm = 0.0
            val off = t * dim
            for (j in 0 until dim) norm += db[off + j].toDouble() * db[off + j]
            val inv = (1.0 / sqrt(norm.coerceAtLeast(1e-12))).toFloat()
            for (j in 0 until dim) db[off + j] *= inv
        }
        val queries = Array(probes) { FloatArray(dim) { rng.nextFloat() * 2f - 1f } }
        for (q in queries) {
            var norm = 0.0
            for (v in q) norm += v.toDouble() * v
            val inv = (1.0 / sqrt(norm.coerceAtLeast(1e-12))).toFloat()
            for (j in 0 until dim) q[j] *= inv
        }
        val samples = ArrayList<Double>(runs)
        var sink = 0f
        repeat(runs) { run ->
            val t0 = SystemClock.elapsedRealtimeNanos()
            val q = queries[run % probes]
            for (t in 0 until templateCount) {
                var dot = 0f
                val off = t * dim
                for (j in 0 until dim) dot += q[j] * db[off + j]
                if (dot > sink) sink = dot
            }
            samples.add((SystemClock.elapsedRealtimeNanos() - t0) / 1_000_000.0)
        }
        val sorted = samples.sorted()
        return JSONObject().apply {
            put("syntheticComputeOnly", true)
            put("employees", employees)
            put("templatesPerEmployee", templatesPerEmployee)
            put("dimension", dim)
            put("probes", runs)
            put("p50Ms", round3(percentile(sorted, 0.50)))
            put("p95Ms", round3(percentile(sorted, 0.95)))
            put("note", "Synthetic vectors, compute-only; not an accuracy benchmark. sink=$sink")
        }
    }

    fun runSynthetic(context: Context, modelDir: File, resultFile: File): JSONObject {
        val threads = Runtime.getRuntime().availableProcessors().coerceIn(1, 4)
        val env = OrtEnvironment.getEnvironment()
        val models = JSONArray()
        val started = SystemClock.elapsedRealtimeNanos()
        for (spec in ModelSpecs.all) {
            try {
                models.put(runOneModel(env, spec, modelDir, threads))
            } catch (e: Throwable) {
                models.put(JSONObject().apply {
                    put("id", spec.id)
                    put("file", spec.file)
                    put("role", spec.role)
                    put("status", "error")
                    put("error", e.message ?: e.javaClass.simpleName)
                })
            }
        }
        val totalMs = (SystemClock.elapsedRealtimeNanos() - started) / 1_000_000.0
        val result = JSONObject().apply {
            put("schema", 1)
            put("generatedAtEpochMs", System.currentTimeMillis())
            put("scope", "android_device_phase1_harness")
            put("device", deviceInfo(context))
            put("modelDir", modelDir.absolutePath)
            put("modelDirExists", modelDir.exists())
            put("modelDirFiles", JSONArray(modelDir.list()?.toList() ?: emptyList<String>()))
            put("models", models)
            put("matcher1toN", matcherMicrobenchmark())
            put("totalSyntheticBenchmarkMs", round3(totalMs))
            put("notes", "No physical device hardware results fabricated. Missing models are reported as missing_artifact. Android CameraX/full-pipeline accuracy and PAD APCER/BPCER require dataset runs on physical devices.")
        }
        resultFile.parentFile?.mkdirs()
        resultFile.writeText(result.toString(2))
        return result
    }

    private fun round3(v: Double): Double = Math.round(v * 1000.0) / 1000.0
}
