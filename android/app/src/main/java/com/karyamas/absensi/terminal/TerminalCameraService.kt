package com.karyamas.absensi.terminal

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.util.Size
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Native CameraX lifecycle + frame processing foundation.
 * Emits processed Bitmaps (in memory only; never persisted) to a callback.
 */
class TerminalCameraService(
    private val context: Context,
    private val lifecycleOwner: LifecycleOwner,
    private val controller: CameraLifecycleController,
    private val onFrame: (Bitmap, Long) -> Unit,
    private val onState: (String) -> Unit,
) {
    private var provider: ProcessCameraProvider? = null
    private val analysisExecutor: ExecutorService = Executors.newSingleThreadExecutor()

    fun start() {
        onState(controller.state.name)
        val future = ProcessCameraProvider.getInstance(context)
        future.addListener({
            try {
                val cameraProvider = future.get()
                provider = cameraProvider
                val analysis = ImageAnalysis.Builder()
                    .setTargetResolution(Size(640, 480))
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
                    .build()
                analysis.setAnalyzer(analysisExecutor) { image ->
                    try {
                        val bitmap = rgbaImageToBitmap(image)
                        if (bitmap != null) onFrame(bitmap, System.currentTimeMillis())
                    } catch (_: Throwable) {
                        // frame drop is safe; do not crash camera pipeline
                    } finally {
                        image.close()
                    }
                }
                cameraProvider.unbindAll()
                cameraProvider.bindToLifecycle(lifecycleOwner, CameraSelector.DEFAULT_FRONT_CAMERA, analysis)
                controller.onBound()
                onState(controller.state.name)
            } catch (err: Throwable) {
                controller.onError(err.message ?: "camera_bind_failed")
                onState(controller.state.name)
            }
        }, ContextCompat.getMainExecutor(context))
    }

    fun stop() {
        try { provider?.unbindAll() } catch (_: Throwable) { }
        try { analysisExecutor.shutdownNow() } catch (_: Throwable) { }
        controller.onStop()
        onState(controller.state.name)
    }

    private fun rgbaImageToBitmap(image: ImageProxy): Bitmap? {
        if (image.planes.isEmpty()) return null
        val plane = image.planes[0]
        val buffer = plane.buffer.duplicate()
        buffer.rewind()
        val w = image.width
        val h = image.height
        val rowStride = plane.rowStride
        val pixelStride = if (plane.pixelStride > 0) plane.pixelStride else 4
        if (w <= 0 || h <= 0) return null
        val pixels = IntArray(w * h)
        for (y in 0 until h) {
            val row = y * rowStride
            for (x in 0 until w) {
                val idx = row + x * pixelStride
                if (idx + 2 >= buffer.limit()) { pixels[y * w + x] = Color.BLACK; continue }
                val r = buffer.get(idx).toInt() and 0xFF
                val g = buffer.get(idx + 1).toInt() and 0xFF
                val b = buffer.get(idx + 2).toInt() and 0xFF
                pixels[y * w + x] = Color.argb(255, r, g, b)
            }
        }
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        bitmap.setPixels(pixels, 0, w, 0, 0, w, h)
        return bitmap
    }
}
