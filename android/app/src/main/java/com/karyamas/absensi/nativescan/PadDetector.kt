package com.karyamas.absensi.nativescan

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import java.io.Closeable
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.util.Collections
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/**
 * Passive anti-spoofing (MiniFASNet 128) memakai ONNX Runtime Android agar
 * hasil inferensi identik dengan ONNX Runtime Web di mode dev/web.
 * Preprocessing: crop persegi di sekitar kotak wajah dengan satu skala lebar
 * 3.2 (sesuai model hasil retrain), tepi di luar frame direplikasi, resize
 * bilinear 128x128 RGB /255 CHW. Tensor diisi oleh preprocessing Rust (JNI)
 * ke direct ByteBuffer yang dipakai ulang; bila library native gagal dimuat,
 * fallback ke implementasi Kotlin [renderScaleTensor].
 */
class PadDetector(context: Context) : Closeable {

    private val env: OrtEnvironment = OrtEnvironment.getEnvironment()
    private val options: OrtSession.SessionOptions = OrtSession.SessionOptions()
    private val session: OrtSession
    private val inputName: String

    private val directInputBuffer: ByteBuffer =
        ByteBuffer.allocateDirect(TENSOR_BYTES).order(ByteOrder.nativeOrder())
    private val directFloatBuffer: FloatBuffer = directInputBuffer.asFloatBuffer()
    private val fallbackValues = FloatArray(TENSOR_ELEMENTS)
    private val fallbackBuffer: FloatBuffer = FloatBuffer.wrap(fallbackValues)
    private val inputShape = longArrayOf(1L, 3L, INPUT_SIZE.toLong(), INPUT_SIZE.toLong())
    private var nativePreprocessing = true
    private var closed = false

    init {
        val created = try {
            options.setIntraOpNumThreads(2)
            options.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
            val modelBytes = context.assets.open(MODEL_ASSET).use { it.readBytes() }
            env.createSession(modelBytes, options)
        } catch (t: Throwable) {
            runCatching { options.close() }
            throw t
        }
        session = created
        inputName = session.inputNames.first()
    }

    /**
     * @return [p, p, p, p] dengan p = probabilitas real skala 3.2 (kontrak
     * empat elemen dipertahankan agar NativeScanActivity tetap kompatibel),
     * atau null bila input/inferensi gagal.
     */
    @Synchronized
    fun infer(
        rgba: ByteArray,
        width: Int,
        height: Int,
        x: Int,
        y: Int,
        w: Int,
        h: Int,
    ): FloatArray? {
        if (closed || width <= 0 || height <= 0 || w <= 0 || h <= 0) return null
        if (rgba.size < width * height * 4) return null

        val tensorBuffer = prepareTensorBuffer(rgba, width, height, x, y, w, h)
        tensorBuffer.rewind()
        val inputTensor = OnnxTensor.createTensor(env, tensorBuffer, inputShape)
        val probability: Float = try {
            session.run(Collections.singletonMap(inputName, inputTensor)).use { result ->
                if (result.size() <= 0) return null
                val output = result.get(0) as? OnnxTensor ?: return null
                val buffer = output.floatBuffer
                buffer.rewind()
                if (buffer.limit() < 2) return null
                val realLogit = buffer.get(0).toDouble()
                val fakeLogit = buffer.get(1).toDouble()
                (softmaxReal(realLogit, fakeLogit) ?: return null).toFloat()
            }
        } finally {
            inputTensor.close()
        }

        return floatArrayOf(probability, probability, probability, probability)
    }

    /**
     * Fills the reusable direct tensor buffer via Rust JNI, or falls back to
     * the Kotlin renderer when the native library cannot be loaded.
     */
    private fun prepareTensorBuffer(
        rgba: ByteArray,
        width: Int,
        height: Int,
        x: Int,
        y: Int,
        w: Int,
        h: Int,
    ): FloatBuffer {
        if (nativePreprocessing) {
            try {
                if (NativePad.nativePreparePadTensor(
                        rgba,
                        width,
                        height,
                        x,
                        y,
                        w,
                        h,
                        CROP_SCALE,
                        directInputBuffer,
                    )
                ) {
                    return directFloatBuffer
                }
            } catch (_: LinkageError) {
                // UnsatisfiedLinkError (or ExceptionInInitializerError) means
                // libabsensi_pad.so is unavailable; use the Kotlin fallback.
                nativePreprocessing = false
            }
        }
        renderScaleTensor(rgba, width, height, x, y, w, h, CROP_SCALE)
        return fallbackBuffer
    }

    @Synchronized
    override fun close() {
        if (closed) return
        closed = true
        runCatching { session.close() }
        runCatching { options.close() }
    }

    private fun renderScaleTensor(
        rgba: ByteArray,
        width: Int,
        height: Int,
        x: Int,
        y: Int,
        w: Int,
        h: Int,
        scaleFactor: Float,
    ) {
        val size = max(1, floor(max(w, h) * scaleFactor.toDouble() + 0.5).toInt())
        val centerX = x + w / 2.0
        val centerY = y + h / 2.0
        val rectX = floor(centerX - size / 2.0 + 0.5).toInt()
        val rectY = floor(centerY - size / 2.0 + 0.5).toInt()
        val scale = size.toDouble() / INPUT_SIZE
        val maxCoord = (size - 1).toDouble()

        val xs0 = IntArray(INPUT_SIZE)
        val xs1 = IntArray(INPUT_SIZE)
        val fx = FloatArray(INPUT_SIZE)
        for (dx in 0 until INPUT_SIZE) {
            val sx = ((dx + 0.5) * scale - 0.5).coerceIn(0.0, maxCoord)
            val cx0 = sx.toInt()
            val cx1 = min(cx0 + 1, size - 1)
            xs0[dx] = (rectX + cx0).coerceIn(0, width - 1)
            xs1[dx] = (rectX + cx1).coerceIn(0, width - 1)
            fx[dx] = (sx - cx0).toFloat()
        }

        val plane = INPUT_SIZE * INPUT_SIZE
        val out = fallbackValues
        for (dy in 0 until INPUT_SIZE) {
            val sy = ((dy + 0.5) * scale - 0.5).coerceIn(0.0, maxCoord)
            val cy0 = sy.toInt()
            val cy1 = min(cy0 + 1, size - 1)
            val fy = (sy - cy0).toFloat()
            val fy1 = 1f - fy
            val py0 = (rectY + cy0).coerceIn(0, height - 1)
            val py1 = (rectY + cy1).coerceIn(0, height - 1)
            val row0 = py0 * width
            val row1 = py1 * width
            val dstRow = dy * INPUT_SIZE
            for (dx in 0 until INPUT_SIZE) {
                val wx = fx[dx]
                val wx1 = 1f - wx
                val p00 = (row0 + xs0[dx]) * 4
                val p10 = (row0 + xs1[dx]) * 4
                val p01 = (row1 + xs0[dx]) * 4
                val p11 = (row1 + xs1[dx]) * 4
                val w00 = wx1 * fy1
                val w10 = wx * fy1
                val w01 = wx1 * fy
                val w11 = wx * fy
                val r = (rgba[p00].toInt() and 0xFF) * w00 +
                    (rgba[p10].toInt() and 0xFF) * w10 +
                    (rgba[p01].toInt() and 0xFF) * w01 +
                    (rgba[p11].toInt() and 0xFF) * w11
                val g = (rgba[p00 + 1].toInt() and 0xFF) * w00 +
                    (rgba[p10 + 1].toInt() and 0xFF) * w10 +
                    (rgba[p01 + 1].toInt() and 0xFF) * w01 +
                    (rgba[p11 + 1].toInt() and 0xFF) * w11
                val b = (rgba[p00 + 2].toInt() and 0xFF) * w00 +
                    (rgba[p10 + 2].toInt() and 0xFF) * w10 +
                    (rgba[p01 + 2].toInt() and 0xFF) * w01 +
                    (rgba[p11 + 2].toInt() and 0xFF) * w11
                val idx = dstRow + dx
                out[idx] = r / 255f
                out[plane + idx] = g / 255f
                out[2 * plane + idx] = b / 255f
            }
        }
    }

    private fun softmaxReal(realLogit: Double, fakeLogit: Double): Double? {
        if (!realLogit.isFinite() || !fakeLogit.isFinite()) return null
        val maxLogit = max(realLogit, fakeLogit)
        val eReal = exp(realLogit - maxLogit)
        val eFake = exp(fakeLogit - maxLogit)
        val sum = eReal + eFake
        if (!sum.isFinite() || sum <= 0.0) return null
        return (eReal / sum).coerceIn(0.0, 1.0)
    }

    private companion object {
        const val MODEL_ASSET = "public/models/antispoof/AntiSpoofing_bin_1.5_128.onnx"
        const val INPUT_SIZE = 128
        const val TENSOR_ELEMENTS = 3 * INPUT_SIZE * INPUT_SIZE
        const val TENSOR_BYTES = TENSOR_ELEMENTS * 4
        const val CROP_SCALE = 3.2f
    }
}
