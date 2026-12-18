package com.karyamas.absensi.terminal.biometric

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OnnxValue
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.graphics.Bitmap
import android.graphics.Color
import java.io.File
import java.nio.FloatBuffer
import java.util.Collections
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

internal object OnnxSupport {
    val env: OrtEnvironment = OrtEnvironment.getEnvironment()

    fun options(): OrtSession.SessionOptions {
        val opts = OrtSession.SessionOptions()
        opts.setIntraOpNumThreads(2)
        opts.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
        try { opts.addXnnpack(emptyMap()) } catch (_: Throwable) { /* fallback to default CPU EP */ }
        return opts
    }

    fun requireModel(path: File): File {
        if (!path.exists()) throw IllegalStateException("model_missing: ${path.absolutePath}")
        return path
    }

    fun flattenBitmap(bitmap: Bitmap, width: Int, height: Int, normalizeMode: String): FloatArray {
        val scaled = if (bitmap.width == width && bitmap.height == height) bitmap else Bitmap.createScaledBitmap(bitmap, width, height, true)
        val pixels = IntArray(width * height)
        scaled.getPixels(pixels, 0, width, 0, 0, width, height)
        val plane = width * height
        val out = FloatArray(3 * plane)
        for (i in pixels.indices) {
            val p = pixels[i]
            val r = Color.red(p).toFloat()
            val g = Color.green(p).toFloat()
            val b = Color.blue(p).toFloat()
            when (normalizeMode) {
                "IMAGENET_1275_BGR" -> {
                    // InsightFace/ArcFace style: swapRB + scale 1/127.5 + mean 127.5
                    out[i] = (b - 127.5f) / 127.5f
                    out[plane + i] = (g - 127.5f) / 127.5f
                    out[2 * plane + i] = (r - 127.5f) / 127.5f
                }
                "UNIT_RGB" -> {
                    out[i] = r / 255f
                    out[plane + i] = g / 255f
                    out[2 * plane + i] = b / 255f
                }
                else -> {
                    // YuNet/OpenCV convention: BGR 0..255
                    out[i] = b
                    out[plane + i] = g
                    out[2 * plane + i] = r
                }
            }
        }
        if (scaled !== bitmap) scaled.recycle()
        return out
    }

    fun resultFloats(session: OrtSession, inputName: String, input: FloatArray, shape: LongArray): Map<String, FloatArray> {
        val tensor = OnnxTensor.createTensor(env, FloatBuffer.wrap(input), shape)
        try {
            val result = session.run(Collections.singletonMap(inputName, tensor))
            try {
                val map = LinkedHashMap<String, FloatArray>()
                for (entry in result) {
                    val value: OnnxValue = entry.value
                    if (value is OnnxTensor) {
                        val buf = value.floatBuffer
                        buf.rewind()
                        val arr = FloatArray(buf.remaining())
                        buf.get(arr)
                        map[entry.key] = arr
                    }
                }
                return map
            } finally { result.close() }
        } finally { tensor.close() }
    }
}

/**
 * YuNet ONNX detector adapter. Registry-configurable model file/input size.
 * Status: experimental; decode/postprocessing follows the published YuNet output
 * layout but MUST be accuracy-validated on physical devices before production use.
 */
class YunetDetector(
    override val modelId: String,
    modelFile: File,
    private val inputSize: Int = 640,
    private val scoreThreshold: Float = 0.6f,
    private val nmsThreshold: Float = 0.3f,
) : FaceDetectorAdapter {
    private val file = OnnxSupport.requireModel(modelFile)
    private var options: OrtSession.SessionOptions? = null
    private var session: OrtSession? = null
    private var inputName: String = "input"

    override fun load() {
        if (session != null) return
        val opts = OnnxSupport.options()
        val s = OnnxSupport.env.createSession(file.absolutePath, opts)
        options = opts
        session = s
        inputName = s.inputNames.first()
    }

    override fun detect(frame: FaceFrame): FaceDetection? {
        if (session == null) load()
        val s = session ?: return null
        val bitmap = frame.bitmap ?: return null
        val input = OnnxSupport.flattenBitmap(bitmap, inputSize, inputSize, "BGR_0255")
        val maps = OnnxSupport.resultFloats(s, inputName, input, longArrayOf(1, 3, inputSize.toLong(), inputSize.toLong()))
        val scaleX = bitmap.width.toFloat() / inputSize
        val scaleY = bitmap.height.toFloat() / inputSize
        val candidates = ArrayList<FaceDetection>()
        for (stride in intArrayOf(8, 16, 32)) {
            val cls = maps["cls_$stride"] ?: continue
            val obj = maps["obj_$stride"] ?: continue
            val bbox = maps["bbox_$stride"] ?: continue
            val kps = maps["kps_$stride"] ?: continue
            val grid = inputSize / stride
            val count = min(min(cls.size, obj.size), min(bbox.size / 4, kps.size / 10))
            for (i in 0 until count) {
                val clsScore = sigmoid(cls[i])
                val objScore = sigmoid(obj[i])
                val score = sqrt(max(0f, clsScore * objScore))
                if (score < scoreThreshold) continue
                val col = i % grid
                val row = i / grid
                val bx = bbox[i * 4]
                val by = bbox[i * 4 + 1]
                val bw = bbox[i * 4 + 2]
                val bh = bbox[i * 4 + 3]
                val cx = (col + bx) * stride * scaleX
                val cy = (row + by) * stride * scaleY
                val w = exp(bw.toDouble()).toFloat() * stride * scaleX
                val h = exp(bh.toDouble()).toFloat() * stride * scaleY
                val x = (cx - w / 2f).coerceIn(0f, bitmap.width.toFloat())
                val y = (cy - h / 2f).coerceIn(0f, bitmap.height.toFloat())
                val bwClamped = (w).coerceAtMost(bitmap.width - x)
                val bhClamped = (h).coerceAtMost(bitmap.height - y)
                if (bwClamped <= 1f || bhClamped <= 1f) continue
                val landmarks = (0 until 5).map { k ->
                    ((col + kps[i * 10 + k * 2]) * stride * scaleX) to ((row + kps[i * 10 + k * 2 + 1]) * stride * scaleY)
                }
                candidates.add(FaceDetection(DetectionBox(x, y, bwClamped, bhClamped), score, landmarks))
            }
        }
        if (candidates.isEmpty()) return null
        val sorted = candidates.sortedByDescending { it.score }
        val kept = ArrayList<FaceDetection>()
        for (c in sorted) {
            if (kept.none { iou(it.box, c.box) > nmsThreshold }) kept.add(c)
        }
        return kept.firstOrNull()
    }

    private fun sigmoid(x: Float): Float = (1.0 / (1.0 + exp(-x.toDouble()))).toFloat()

    private fun iou(a: DetectionBox, b: DetectionBox): Float {
        val x1 = max(a.x, b.x); val y1 = max(a.y, b.y)
        val x2 = min(a.x + a.width, b.x + b.width); val y2 = min(a.y + a.height, b.y + b.height)
        val inter = max(0f, x2 - x1) * max(0f, y2 - y1)
        val union = a.width * a.height + b.width * b.height - inter
        return if (union <= 0f) 0f else inter / union
    }
}

/**
 * Registry-configurable ArcFace-style ONNX embedding adapter (default experimental AuraFace file).
 * Does NOT hardcode the model as permanent production; file/modelId/dimension come from registry.
 */
class ArcFaceOnnxEmbedder(
    override val modelId: String,
    modelFile: File,
    override val dimension: Int,
    private val inputSize: Int = 112,
) : EmbeddingAdapter {
    private val file = OnnxSupport.requireModel(modelFile)
    private var options: OrtSession.SessionOptions? = null
    private var session: OrtSession? = null
    private var inputName: String = "data"

    override fun load() {
        if (session != null) return
        val opts = OnnxSupport.options()
        val s = OnnxSupport.env.createSession(file.absolutePath, opts)
        options = opts
        session = s
        inputName = s.inputNames.first()
    }

    override fun embed(frame: FaceFrame, detection: FaceDetection): FloatArray? {
        if (session == null) load()
        val s = session ?: return null
        val box = detection.box
        val bitmap = frame.bitmap ?: return null
        val side = max(box.width, box.height) * 1.35f
        val cx = box.x + box.width / 2f
        val cy = box.y + box.height / 2f
        val left = (cx - side / 2f).toInt().coerceIn(0, max(0, bitmap.width - 1))
        val top = (cy - side / 2f).toInt().coerceIn(0, max(0, bitmap.height - 1))
        val cropW = side.toInt().coerceAtLeast(1).coerceAtMost(bitmap.width - left)
        val cropH = side.toInt().coerceAtLeast(1).coerceAtMost(bitmap.height - top)
        val crop = Bitmap.createBitmap(bitmap, left, top, cropW, cropH)
        try {
            val input = OnnxSupport.flattenBitmap(crop, inputSize, inputSize, "IMAGENET_1275_BGR")
            val maps = OnnxSupport.resultFloats(s, inputName, input, longArrayOf(1, 3, inputSize.toLong(), inputSize.toLong()))
            val raw = maps.values.firstOrNull() ?: return null
            if (raw.size != dimension) return null
            var norm = 0.0
            for (v in raw) norm += v.toDouble() * v
            val inv = (1.0 / sqrt(max(norm, 1e-12))).toFloat()
            return FloatArray(raw.size) { raw[it] * inv }
        } finally {
            crop.recycle()
        }
    }
}

/**
 * MiniFASNet passive PAD adapter. The repository/weights are in legal hold and
 * internal-benchmark-only by default; registry must explicitly allow attendance.
 */
class MiniFasNetPad(
    override val modelId: String,
    modelFile: File,
    private val inputSize: Int = 80,
    private val allowedInAttendance: Boolean = false,
) : PassivePadAdapter {
    private val file = OnnxSupport.requireModel(modelFile)
    private var options: OrtSession.SessionOptions? = null
    private var session: OrtSession? = null
    private var inputName: String = "input"

    override fun load() {
        if (session != null) return
        val opts = OnnxSupport.options()
        val s = OnnxSupport.env.createSession(file.absolutePath, opts)
        options = opts
        session = s
        inputName = s.inputNames.first()
    }

    override fun check(frame: FaceFrame, detection: FaceDetection): PadResult {
        if (!allowedInAttendance) return PadResult(false, null, "pad_policy_disabled_internal_benchmark_only")
        if (session == null) load()
        val s = session ?: return PadResult(false, null, "pad_session_missing")
        val box = detection.box
        val bitmap = frame.bitmap ?: return PadResult(false, null, "frame_bitmap_missing")
        val side = max(box.width, box.height) * 2.7f
        val cx = box.x + box.width / 2f
        val cy = box.y + box.height / 2f
        val left = (cx - side / 2f).toInt().coerceIn(0, max(0, bitmap.width - 1))
        val top = (cy - side / 2f).toInt().coerceIn(0, max(0, bitmap.height - 1))
        val cropW = side.toInt().coerceAtLeast(1).coerceAtMost(bitmap.width - left)
        val cropH = side.toInt().coerceAtLeast(1).coerceAtMost(bitmap.height - top)
        val crop = Bitmap.createBitmap(bitmap, left, top, cropW, cropH)
        return try {
            val input = OnnxSupport.flattenBitmap(crop, inputSize, inputSize, "UNIT_RGB")
            val maps = OnnxSupport.resultFloats(s, inputName, input, longArrayOf(1, 3, inputSize.toLong(), inputSize.toLong()))
            val logits = maps.values.firstOrNull() ?: return PadResult(false, null, "pad_output_missing")
            if (logits.size < 2) return PadResult(false, null, "pad_output_invalid")
            val exps = logits.map { exp(it.toDouble()) }
            val sum = exps.sum().coerceAtLeast(1e-12)
            val realProb = (exps[1] / sum).toFloat()
            PadResult(true, realProb, "")
        } finally {
            crop.recycle()
        }
    }
}
