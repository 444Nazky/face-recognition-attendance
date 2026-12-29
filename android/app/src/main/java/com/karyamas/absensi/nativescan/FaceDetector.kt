package com.karyamas.absensi.nativescan

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import android.util.Log
import java.io.Closeable
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.util.Collections
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.roundToInt
import kotlin.math.sqrt

data class FaceBox(
    val x: Int,
    val y: Int,
    val width: Int,
    val height: Int,
    val score: Float,
    val yaw: Float,
)

/**
 * Detektor wajah YuNet (ONNX Runtime) untuk frame RGBA upright.
 * Model dibaca dari asset `native/yunet_2023mar.onnx`.
 */
class FaceDetector(
    context: Context,
    private val inputSize: Int = 640,
    private val scoreThreshold: Float = 0.6f,
) : Closeable {

    private val env: OrtEnvironment = OrtEnvironment.getEnvironment()
    private val options: OrtSession.SessionOptions = OrtSession.SessionOptions()
    private val session: OrtSession
    private val inputName: String

    private val inputValues = FloatArray(3 * inputSize * inputSize)
    private val inputBuffer: FloatBuffer = FloatBuffer.wrap(inputValues)
    private val directInputBytes: ByteBuffer =
        ByteBuffer.allocateDirect(3 * inputSize * inputSize * 4).order(ByteOrder.nativeOrder())
    private val directInputBuffer: FloatBuffer = directInputBytes.asFloatBuffer()
    private var nativePreprocess = true
    private var nativePreprocessFailures = 0
    private val inputShape = longArrayOf(1L, 3L, inputSize.toLong(), inputSize.toLong())

    private val x0s = IntArray(inputSize)
    private val x1s = IntArray(inputSize)
    private val xFracs = FloatArray(inputSize)
    private val y0s = IntArray(inputSize)
    private val y1s = IntArray(inputSize)
    private val yFracs = FloatArray(inputSize)

    private var closed = false

    init {
        require(inputSize > 0) { "inputSize harus positif" }

        val created = try {
            options.setIntraOpNumThreads(2)
            options.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
            try {
                options.addXnnpack(emptyMap())
            } catch (_: Throwable) {
                // Fallback ke CPUExecutionProvider bawaan.
            }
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
     * @param rgba buffer R,G,B,A 8-bit row-major (frame sudah upright).
     * @return kotak wajah terpilih atau null bila tidak ada wajah di atas threshold.
     */
    @Synchronized
    fun detect(rgba: ByteArray, width: Int, height: Int): FaceBox? {
        if (closed || width <= 0 || height <= 0) return null
        if (rgba.size < width * height * 4) return null

        val scale = minOf(inputSize.toFloat() / width, inputSize.toFloat() / height)
        val scaledWidth = (width * scale).roundToInt().coerceIn(1, inputSize)
        val scaledHeight = (height * scale).roundToInt().coerceIn(1, inputSize)

        val nativeOk = if (nativePreprocess) {
            try {
                NativePad.nativePrepareYunetInput(rgba, width, height, inputSize, directInputBytes)
            } catch (t: Throwable) {
                if (t is LinkageError) {
                    nativePreprocess = false
                } else {
                    nativePreprocessFailures += 1
                    if (nativePreprocessFailures == 1) {
                        Log.w("NativeScan", "preprocess YuNet native gagal: ${t.message}")
                    }
                    if (nativePreprocessFailures >= 3) nativePreprocess = false
                }
                false
            }
        } else {
            false
        }
        val tensorBuffer = if (nativeOk) {
            directInputBuffer.clear()
            directInputBuffer
        } else {
            preprocess(rgba, width, height, scaledWidth, scaledHeight)
            inputBuffer.rewind()
            inputBuffer
        }

        val inputTensor = OnnxTensor.createTensor(env, tensorBuffer, inputShape)
        try {
            session.run(Collections.singletonMap(inputName, inputTensor)).use { result ->
                return decode(result, width, height, scaledWidth, scaledHeight)
            }
        } finally {
            inputTensor.close()
        }
    }

    @Synchronized
    override fun close() {
        if (closed) return
        closed = true
        runCatching { session.close() }
        runCatching { options.close() }
    }

    /**
     * Letterbox top-left: frame di-resize mempertahankan aspek ke scaledWidth x scaledHeight,
     * sisanya padding hitam di kanan/bawah. Output BGR 0..255 CHW float32.
     */
    private fun preprocess(
        rgba: ByteArray,
        width: Int,
        height: Int,
        scaledWidth: Int,
        scaledHeight: Int,
    ) {
        inputValues.fill(0f)

        val ratioX = width.toFloat() / scaledWidth
        val ratioY = height.toFloat() / scaledHeight
        val maxX = (width - 1).toFloat()
        val maxY = (height - 1).toFloat()

        for (dx in 0 until scaledWidth) {
            val srcX = ((dx + 0.5f) * ratioX - 0.5f).coerceIn(0f, maxX)
            val ix0 = srcX.toInt()
            val ix1 = if (ix0 + 1 < width) ix0 + 1 else ix0
            x0s[dx] = ix0
            x1s[dx] = ix1
            xFracs[dx] = srcX - ix0
        }
        for (dy in 0 until scaledHeight) {
            val srcY = ((dy + 0.5f) * ratioY - 0.5f).coerceIn(0f, maxY)
            val iy0 = srcY.toInt()
            val iy1 = if (iy0 + 1 < height) iy0 + 1 else iy0
            y0s[dy] = iy0
            y1s[dy] = iy1
            yFracs[dy] = srcY - iy0
        }

        val plane = inputSize * inputSize
        val greenOffset = plane
        val redOffset = plane * 2
        val out = inputValues

        for (dy in 0 until scaledHeight) {
            val fy = yFracs[dy]
            val fy1 = 1f - fy
            val row0 = y0s[dy] * width
            val row1 = y1s[dy] * width
            val dstRow = dy * inputSize
            for (dx in 0 until scaledWidth) {
                val fx = xFracs[dx]
                val fx1 = 1f - fx
                val p00 = (row0 + x0s[dx]) * 4
                val p01 = (row0 + x1s[dx]) * 4
                val p10 = (row1 + x0s[dx]) * 4
                val p11 = (row1 + x1s[dx]) * 4

                val w00 = fx1 * fy1
                val w01 = fx * fy1
                val w10 = fx1 * fy
                val w11 = fx * fy

                val r = (rgba[p00].toInt() and 0xFF) * w00 +
                    (rgba[p01].toInt() and 0xFF) * w01 +
                    (rgba[p10].toInt() and 0xFF) * w10 +
                    (rgba[p11].toInt() and 0xFF) * w11
                val g = (rgba[p00 + 1].toInt() and 0xFF) * w00 +
                    (rgba[p01 + 1].toInt() and 0xFF) * w01 +
                    (rgba[p10 + 1].toInt() and 0xFF) * w10 +
                    (rgba[p11 + 1].toInt() and 0xFF) * w11
                val b = (rgba[p00 + 2].toInt() and 0xFF) * w00 +
                    (rgba[p01 + 2].toInt() and 0xFF) * w01 +
                    (rgba[p10 + 2].toInt() and 0xFF) * w10 +
                    (rgba[p11 + 2].toInt() and 0xFF) * w11

                val dst = dstRow + dx
                out[dst] = b
                out[greenOffset + dst] = g
                out[redOffset + dst] = r
            }
        }
    }

    private fun decode(
        result: OrtSession.Result,
        width: Int,
        height: Int,
        scaledWidth: Int,
        scaledHeight: Int,
    ): FaceBox? {
        val outputs = HashMap<String, FloatBuffer>(12)
        for (entry in result) {
            val value = entry.value
            if (value is OnnxTensor) {
                val buf = value.floatBuffer
                buf.rewind()
                outputs[entry.key] = buf
            }
        }

        val scaleX = width.toFloat() / scaledWidth
        val scaleY = height.toFloat() / scaledHeight
        val maxX = width.toFloat()
        val maxY = height.toFloat()
        var best: FaceBox? = null
        var bestArea = -1f

        for (stride in STRIDES) {
            val cls = outputs["cls_$stride"] ?: continue
            val obj = outputs["obj_$stride"] ?: continue
            val bbox = outputs["bbox_$stride"] ?: continue
            val kps = outputs["kps_$stride"] ?: continue

            val grid = inputSize / stride
            if (grid <= 0) continue
            val cells = grid * grid
            val count = minOf(
                cells,
                cls.limit(),
                obj.limit(),
                bbox.limit() / 4,
                kps.limit() / 10,
            )

            for (i in 0 until count) {
                // cls_* dan obj_* sudah melalui Sigmoid di dalam graph model.
                val clsScore = cls.get(i).coerceAtLeast(0f)
                val objScore = obj.get(i).coerceAtLeast(0f)
                val score = sqrt(clsScore * objScore)
                if (!score.isFinite() || score < scoreThreshold) continue

                val col = i % grid
                val row = i / grid
                val b = i * 4
                val cx = (col + bbox.get(b)) * stride
                val cy = (row + bbox.get(b + 1)) * stride
                val w = exp(bbox.get(b + 2).toDouble()).toFloat() * stride
                val h = exp(bbox.get(b + 3).toDouble()).toFloat() * stride
                if (!cx.isFinite() || !cy.isFinite() || !w.isFinite() || !h.isFinite()) continue
                if (w <= 0f || h <= 0f) continue

                val fx0 = ((cx - w / 2f) * scaleX).coerceIn(0f, maxX)
                val fy0 = ((cy - h / 2f) * scaleY).coerceIn(0f, maxY)
                val fx1 = ((cx + w / 2f) * scaleX).coerceIn(0f, maxX)
                val fy1 = ((cy + h / 2f) * scaleY).coerceIn(0f, maxY)

                val ix = fx0.roundToInt().coerceIn(0, width - 1)
                val iy = fy0.roundToInt().coerceIn(0, height - 1)
                val ix1 = fx1.roundToInt().coerceIn(0, width)
                val iy1 = fy1.roundToInt().coerceIn(0, height)
                val iw = ix1 - ix
                val ih = iy1 - iy
                if (iw < 1 || ih < 1) continue

                val k = i * 10
                val l0x = ((col + kps.get(k)) * stride * scaleX).coerceIn(0f, maxX)
                val l0y = ((row + kps.get(k + 1)) * stride * scaleY).coerceIn(0f, maxY)
                val l1x = ((col + kps.get(k + 2)) * stride * scaleX).coerceIn(0f, maxX)
                val l1y = ((row + kps.get(k + 3)) * stride * scaleY).coerceIn(0f, maxY)
                val l2x = ((col + kps.get(k + 4)) * stride * scaleX).coerceIn(0f, maxX)
                val l2y = ((row + kps.get(k + 5)) * stride * scaleY).coerceIn(0f, maxY)
                val l3x = ((col + kps.get(k + 6)) * stride * scaleX).coerceIn(0f, maxX)
                val l3y = ((row + kps.get(k + 7)) * stride * scaleY).coerceIn(0f, maxY)
                val l4x = ((col + kps.get(k + 8)) * stride * scaleX).coerceIn(0f, maxX)
                val l4y = ((row + kps.get(k + 9)) * stride * scaleY).coerceIn(0f, maxY)

                val landmarksFinite = l0x.isFinite() && l0y.isFinite() &&
                    l1x.isFinite() && l1y.isFinite() &&
                    l2x.isFinite() && l2y.isFinite() &&
                    l3x.isFinite() && l3y.isFinite() &&
                    l4x.isFinite() && l4y.isFinite()

                val eyeMidX = (l0x + l1x) / 2f
                val eyeDist = abs(l1x - l0x)
                val rawYaw = if (landmarksFinite && eyeDist > 1e-3f) (l2x - eyeMidX) / eyeDist else 0f
                val yaw = if (rawYaw.isFinite()) rawYaw else 0f

                val area = iw.toFloat() * ih.toFloat()
                if (area > bestArea) {
                    bestArea = area
                    best = FaceBox(ix, iy, iw, ih, score, yaw)
                }
            }
        }

        return best
    }

    companion object {
        private const val MODEL_ASSET = "native/yunet_2023mar.onnx"
        private val STRIDES = intArrayOf(8, 16, 32)
    }
}
