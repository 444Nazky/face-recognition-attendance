package com.karyamas.absensi.terminal.biometric

import ai.onnxruntime.OrtSession
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Rect
import java.io.File
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Pure preprocessing/output math for the custom Face-AntiSpoofing PAD model.
 * Kept separate from Bitmap/ORT objects so JVM unit tests can verify semantics.
 */
object CustomPadMath {
    data class CropRect(val x: Int, val y: Int, val size: Int)

    fun faceCropRect(box: DetectionBox, inc: Float): CropRect {
        require(inc > 0f && box.width > 0f && box.height > 0f && box.x.isFinite() && box.y.isFinite()) {
            "invalid_face_box"
        }
        val size = max(1, (max(box.width, box.height) * inc).roundToInt())
        val xc = box.x + box.width / 2f
        val yc = box.y + box.height / 2f
        return CropRect(
            x = (xc - size / 2f).roundToInt(),
            y = (yc - size / 2f).roundToInt(),
            size = size,
        )
    }

    /**
     * Output class ordering verified from upstream video_predict.py:
     * label = argmax(softmax(logits)); index 0 = REAL, index 1 = FAKE.
     */
    fun realProbability(logits: FloatArray?): Double? {
        if (logits == null || logits.size != 2) return null
        val real = logits[0].toDouble()
        val fake = logits[1].toDouble()
        if (!real.isFinite() || !fake.isFinite()) return null
        val maxLogit = max(real, fake)
        val eReal = kotlin.math.exp(real - maxLogit)
        val eFake = kotlin.math.exp(fake - maxLogit)
        val sum = eReal + eFake
        if (!sum.isFinite() || sum <= 0.0) return null
        return (eReal / sum).coerceIn(0.0, 1.0)
    }

    fun average(values: List<Double>): Double? {
        val valid = values.filter { it.isFinite() && it in 0.0..1.0 }
        if (valid.isEmpty()) return null
        return valid.average()
    }
}

/**
 * Custom Face-AntiSpoofing ONNX PAD adapter using the existing Android ONNX
 * Runtime integration. Mirrors the custom FaceAPI preprocessing: square face
 * crops at scales [1.3, 1.7] with black padding outside the frame, RGB 0..1
 * NCHW input [1,3,128,128], softmax index 0 = probability real, averaged
 * across scales. Legal gate: internal validation only until licensing cleared.
 */
class CustomAntiSpoofingPad(
    override val modelId: String,
    modelFile: File,
    private val inputSize: Int = 128,
    private val cropScales: List<Float> = listOf(1.3f, 1.7f),
    private val allowedInAttendance: Boolean = false,
    private val minFaceSize: Float = 48f,
) : PassivePadAdapter {
    private val file = OnnxSupport.requireModel(modelFile)
    private var options: OrtSession.SessionOptions? = null
    private var session: OrtSession? = null
    private var inputName: String = "input"
    private var outputName: String = "output"

    override fun load() {
        if (session != null) return
        val opts = OnnxSupport.options()
        val s = OnnxSupport.env.createSession(file.absolutePath, opts)
        options = opts
        session = s
        inputName = s.inputNames.firstOrNull() ?: "input"
        outputName = s.outputNames.firstOrNull() ?: "output"
    }

    override fun check(frame: FaceFrame, detection: FaceDetection): PadResult {
        if (!allowedInAttendance) return PadResult(false, null, "pad_policy_disabled_internal_benchmark_only")
        if (session == null) load()
        val s = session ?: return PadResult(false, null, "pad_session_missing")
        val bitmap = frame.bitmap ?: return PadResult(false, null, "frame_bitmap_missing")
        val box = detection.box
        if (min(box.width, box.height) < minFaceSize) {
            return PadResult(false, null, "pad_face_too_small")
        }
        return try {
            val probabilities = ArrayList<Double>()
            for (scale in cropScales) {
                val input = cropTensor(bitmap, box, scale)
                val maps = OnnxSupport.resultFloats(
                    s,
                    inputName,
                    input,
                    longArrayOf(1, 3, inputSize.toLong(), inputSize.toLong()),
                )
                val logits = maps[outputName] ?: maps.values.firstOrNull()
                val probability = CustomPadMath.realProbability(logits)
                    ?: return PadResult(false, null, "pad_output_invalid")
                probabilities.add(probability)
            }
            val average = CustomPadMath.average(probabilities)
                ?: return PadResult(false, null, "pad_output_invalid")
            PadResult(true, average.toFloat(), "")
        } catch (err: Throwable) {
            // Inference failure is a PAD error, never a spoof verdict.
            PadResult(false, null, "pad_inference_error:${err.javaClass.simpleName}")
        }
    }

    private fun cropTensor(bitmap: Bitmap, box: DetectionBox, inc: Float): FloatArray {
        val rect = CustomPadMath.faceCropRect(box, inc)
        val square = Bitmap.createBitmap(rect.size, rect.size, Bitmap.Config.ARGB_8888)
        try {
            val canvas = Canvas(square)
            canvas.drawColor(Color.BLACK)
            val srcLeft = max(0, -rect.x)
            val srcTop = max(0, -rect.y)
            val srcRight = min(bitmap.width, rect.size - rect.x)
            val srcBottom = min(bitmap.height, rect.size - rect.y)
            val dstLeft = max(0, rect.x)
            val dstTop = max(0, rect.y)
            val dstRight = min(rect.size, rect.x + bitmap.width)
            val dstBottom = min(rect.size, rect.y + bitmap.height)
            if (srcRight > srcLeft && srcBottom > srcTop && dstRight > dstLeft && dstBottom > dstTop) {
                canvas.drawBitmap(
                    bitmap,
                    Rect(srcLeft, srcTop, srcRight, srcBottom),
                    Rect(dstLeft, dstTop, dstRight, dstBottom),
                    null,
                )
            }
            return OnnxSupport.flattenBitmap(square, inputSize, inputSize, "UNIT_RGB")
        } finally {
            square.recycle()
        }
    }
}
