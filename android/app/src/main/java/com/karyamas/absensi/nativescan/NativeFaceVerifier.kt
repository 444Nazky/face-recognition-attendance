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
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

/**
 * Verifikasi identitas native (tanpa WebView/TFJS):
 * FaceBox YuNet -> FaceLandmark68 ONNX -> align dlib -> FaceRecognitionNet ONNX.
 * Pipeline ini identik dengan face-api JS yang dipakai saat enrollment sehingga
 * 128-d descriptor tetap kompatibel dengan template tersimpan.
 */
class NativeFaceVerifier(context: Context) : Closeable {

    companion object {
        private const val TAG = "NativeScan"
        private const val LANDMARK_SIZE = 112
        private const val RECOGNITION_SIZE = 150
        private const val DESCRIPTOR_SIZE = 128
        private const val LANDMARK_ASSET = "native/face_landmark68.onnx"
        private const val RECOGNITION_ASSET = "native/face_recognition_128.onnx"
    }

    private val env: OrtEnvironment = OrtEnvironment.getEnvironment()
    private val landmarkOptions: OrtSession.SessionOptions
    private val recognitionOptions: OrtSession.SessionOptions
    private val landmarkSession: OrtSession
    private val recognitionSession: OrtSession
    private val landmarkInputName: String
    private val recognitionInputName: String

    private val landmarkBytes: ByteBuffer =
        ByteBuffer.allocateDirect(3 * LANDMARK_SIZE * LANDMARK_SIZE * 4)
            .order(ByteOrder.nativeOrder())
    private val landmarkBuffer: FloatBuffer = landmarkBytes.asFloatBuffer()
    private val landmarkShape = longArrayOf(1L, 3L, LANDMARK_SIZE.toLong(), LANDMARK_SIZE.toLong())

    private val recognitionBytes: ByteBuffer =
        ByteBuffer.allocateDirect(3 * RECOGNITION_SIZE * RECOGNITION_SIZE * 4)
            .order(ByteOrder.nativeOrder())
    private val recognitionBuffer: FloatBuffer = recognitionBytes.asFloatBuffer()
    private val recognitionShape =
        longArrayOf(1L, 3L, RECOGNITION_SIZE.toLong(), RECOGNITION_SIZE.toLong())

    private var closed = false

    init {
        val landmarkBytesModel = context.assets.open(LANDMARK_ASSET).use { it.readBytes() }
        val recognitionBytesModel = context.assets.open(RECOGNITION_ASSET).use { it.readBytes() }

        val (lSession, lOptions) = openSession(landmarkBytesModel)
        val (rSession, rOptions) = try {
            openSession(recognitionBytesModel)
        } catch (t: Throwable) {
            runCatching { lSession.close() }
            runCatching { lOptions.close() }
            throw t
        }
        landmarkSession = lSession
        landmarkOptions = lOptions
        recognitionSession = rSession
        recognitionOptions = rOptions
        landmarkInputName = landmarkSession.inputNames.first()
        recognitionInputName = recognitionSession.inputNames.first()
    }

    private fun buildOptions(useXnnpack: Boolean): OrtSession.SessionOptions {
        return OrtSession.SessionOptions().apply {
            setIntraOpNumThreads(2)
            setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
            if (useXnnpack) {
                try {
                    addXnnpack(emptyMap())
                } catch (_: Throwable) {
                    // Fallback ke CPUExecutionProvider bawaan.
                }
            }
        }
    }

    private fun openSession(modelBytes: ByteArray): Pair<OrtSession, OrtSession.SessionOptions> {
        val options = buildOptions(true)
        return try {
            env.createSession(modelBytes, options) to options
        } catch (_: Throwable) {
            runCatching { options.close() }
            val fallback = buildOptions(false)
            env.createSession(modelBytes, fallback) to fallback
        }
    }

    /**
     * Hitung 128-d descriptor wajah dari frame RGBA upright dan kotak wajah YuNet.
     * Mengembalikan null bila model/preprocessing gagal (pemanggil fallback ke JS).
     */
    @Synchronized
    fun computeDescriptor(
        rgba: ByteArray,
        width: Int,
        height: Int,
        face: FaceBox,
    ): FloatArray? {
        if (closed || width <= 0 || height <= 0) return null
        if (rgba.size < width * height * 4) return null

        val landmarkOk = try {
            NativePad.nativePrepareLandmarkInput(
                rgba,
                width,
                height,
                face.x,
                face.y,
                face.width,
                face.height,
                landmarkBytes,
            )
        } catch (t: Throwable) {
            Log.w(TAG, "landmark prep native gagal: ${t.message}")
            false
        }
        if (!landmarkOk) return null

        val raw = runSingle(
            landmarkSession,
            landmarkInputName,
            landmarkBuffer,
            landmarkShape,
            136,
        ) ?: return null

        val cropX = face.x.coerceIn(0, width)
        val cropY = face.y.coerceIn(0, height)
        val cropX2 = (face.x + face.width).coerceIn(0, width)
        val cropY2 = (face.y + face.height).coerceIn(0, height)
        val cropW = cropX2 - cropX
        val cropH = cropY2 - cropY
        if (cropW <= 0 || cropH <= 0) return null

        // FaceLandmark68Net postProcess: relative ke square 112x112 -> px crop.
        val scale = LANDMARK_SIZE.toFloat() / max(cropW, cropH).toFloat()
        val scaledW = cropW * scale
        val scaledH = cropH * scale
        val padX = if (scaledW < scaledH) abs(scaledW - scaledH) / 2f else 0f
        val padY = if (scaledH < scaledW) abs(scaledH - scaledW) / 2f else 0f

        val xs = FloatArray(68)
        val ys = FloatArray(68)
        for (i in 0 until 68) {
            val rx = raw[2 * i]
            val ry = raw[2 * i + 1]
            if (!rx.isFinite() || !ry.isFinite()) return null
            val nx = (rx * LANDMARK_SIZE.toFloat() - padX) / scaledW
            val ny = (ry * LANDMARK_SIZE.toFloat() - padY) / scaledH
            xs[i] = nx * cropW + cropX
            ys[i] = ny * cropH + cropY
        }

        fun center(start: Int, endExclusive: Int): FloatArray {
            var sx = 0f
            var sy = 0f
            val count = endExclusive - start
            for (i in start until endExclusive) {
                sx += xs[i]
                sy += ys[i]
            }
            return floatArrayOf(sx / count, sy / count)
        }

        val leftEye = center(36, 42)
        val rightEye = center(42, 48)
        val mouth = center(48, 68)
        val distL = hypot(leftEye[0] - mouth[0], leftEye[1] - mouth[1])
        val distR = hypot(rightEye[0] - mouth[0], rightEye[1] - mouth[1])
        val eyeToMouth = (distL + distR) / 2f
        val size = floor(eyeToMouth / 0.45f).toInt()
        if (size <= 0) return null
        val refX = (leftEye[0] + rightEye[0] + mouth[0]) / 3f
        val refY = (leftEye[1] + rightEye[1] + mouth[1]) / 3f
        val ax = floor(max(0f, refX - 0.5f * size)).toInt()
        val ay = floor(max(0f, refY - 0.43f * size)).toInt()
        // Samakan dengan FaceLandmarks.alignDlib() di face-api.
        val aw = min(size, cropW + ax)
        val ah = min(size, cropH + ay)
        if (aw <= 0 || ah <= 0) return null

        val recognitionOk = try {
            NativePad.nativePrepareRecognitionInput(
                rgba,
                width,
                height,
                ax,
                ay,
                aw,
                ah,
                recognitionBytes,
            )
        } catch (t: Throwable) {
            Log.w(TAG, "recognition prep native gagal: ${t.message}")
            false
        }
        if (!recognitionOk) return null

        val descriptor = runSingle(
            recognitionSession,
            recognitionInputName,
            recognitionBuffer,
            recognitionShape,
            DESCRIPTOR_SIZE,
        ) ?: return null
        if (descriptor.any { !it.isFinite() }) return null
        return descriptor
    }

    private fun runSingle(
        session: OrtSession,
        inputName: String,
        inputBuffer: FloatBuffer,
        shape: LongArray,
        outputSize: Int,
    ): FloatArray? {
        inputBuffer.clear()
        val tensor = OnnxTensor.createTensor(env, inputBuffer, shape)
        return try {
            session.run(Collections.singletonMap(inputName, tensor)).use { result ->
                if (result.size() <= 0) return null
                val output = result.get(0) as? OnnxTensor ?: return null
                val buffer = output.floatBuffer
                buffer.rewind()
                if (buffer.limit() < outputSize) return null
                val data = FloatArray(outputSize)
                buffer.get(data)
                data
            }
        } catch (t: Throwable) {
            Log.w(TAG, "inferensi native gagal: ${t.message}")
            null
        } finally {
            runCatching { tensor.close() }
        }
    }

    @Synchronized
    override fun close() {
        if (closed) return
        closed = true
        runCatching { landmarkSession.close() }
        runCatching { recognitionSession.close() }
        runCatching { landmarkOptions.close() }
        runCatching { recognitionOptions.close() }
    }
}
