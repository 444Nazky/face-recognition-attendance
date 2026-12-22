package com.karyamas.absensi.nativescan

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Outline
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.SystemClock
import android.util.Base64
import android.util.Log
import android.util.Size
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.io.ByteArrayOutputStream
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * Scan wajah full-screen native (menggantikan loop WebView saat scan di APK).
 * Kamera depan -> deteksi wajah YuNet -> PAD ONNX native -> hasil dikirim via Activity result.
 */
class NativeScanActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_STATUS = "status"
        const val EXTRA_MESSAGE = "message"
        const val EXTRA_IMAGES = "images"

        private const val PAD_MODEL_ASSET = "public/models/antispoof/AntiSpoofing_bin_1.5_128.onnx"
        private const val FRAME_INTERVAL_MS = 100L
        private const val FACE_LOST_RESET_MS = 700L
        private const val PAD_WINDOW_MS = 2000L
        private const val YAW_LIMIT = 0.35f
        private const val JPEG_QUALITY = 85

        private const val STATUS_PREPARING = "Menyiapkan pemindai..."
        private const val STATUS_POSITION = "Posisikan wajah Anda"
        private const val STATUS_SCANNING = "Memeriksa keaslian wajah..."
        private const val STATUS_TURN_STRAIGHT = "Posisikan wajah menghadap kamera"

        private const val TONE_NORMAL = 0
        private const val TONE_SCANNING = 1
        private const val TONE_WARNING = 2
        private const val TONE_ERROR = 3
    }

    private lateinit var statusText: TextView
    private lateinit var overlayView: ScanOverlayView
    private lateinit var previewView: PreviewView

    private val colorText = Color.rgb(0x11, 0x18, 0x27)
    private val colorScanning = Color.rgb(0x25, 0x63, 0xEB)
    private val colorWarning = Color.rgb(0xD9, 0x77, 0x06)
    private val colorError = Color.rgb(0xDC, 0x26, 0x26)

    private var previousBrightness: Float = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
    private var previousKeepScreenOn = false
    private var brightnessApplied = false

    private var cameraProvider: ProcessCameraProvider? = null
    private var analysisExecutor: ExecutorService? = null
    private var faceDetector: FaceDetector? = null
    private var padHandle: Long = 0L

    private val padLock = Any()
    private val cleanupStarted = AtomicBoolean(false)
    private val resultDelivered = AtomicBoolean(false)
    private val terminal = AtomicBoolean(false)
    private val initStarted = AtomicBoolean(false)
    private val processing = AtomicBoolean(false)

    @Volatile
    private var destroyed = false

    @Volatile
    private var finishing = false

    // State analyzer hanya disentuh dari analysisExecutor (single thread).
    private var lastProcessedAtMs = 0L
    private var lastFaceSeenAtMs = 0L
    private var sessionStartMs = 0L
    private val observations = ArrayList<Float>()
    private var errors = 0

    private val cameraPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (destroyed || isFinishing) return@registerForActivityResult
        if (granted) {
            startModelInitialization()
        } else {
            finishWith("error", "Izin kamera diperlukan untuk memindai wajah", arrayListOf())
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        analysisExecutor = Executors.newSingleThreadExecutor()
        configureWindow()
        applyMaxBrightness()
        buildUi()
        registerBackHandler()
        ensureCameraPermission()
    }

    private fun configureWindow() {
        window.statusBarColor = Color.WHITE
        window.navigationBarColor = Color.WHITE
        window.decorView.setBackgroundColor(Color.WHITE)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = true
            isAppearanceLightNavigationBars = true
        }
    }

    private fun applyMaxBrightness() {
        val attrs = window.attributes
        previousBrightness = attrs.screenBrightness
        previousKeepScreenOn =
            (attrs.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) != 0
        attrs.screenBrightness = 1.0f
        attrs.flags = attrs.flags or WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
        window.attributes = attrs
        brightnessApplied = true
    }

    private fun restoreBrightness() {
        if (!brightnessApplied) return
        brightnessApplied = false
        try {
            val attrs = window.attributes
            attrs.screenBrightness = previousBrightness
            attrs.flags = if (previousKeepScreenOn) {
                attrs.flags or WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
            } else {
                attrs.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON.inv()
            }
            window.attributes = attrs
        } catch (_: Throwable) {
            // Window sudah tidak tersedia.
        }
    }

    private fun buildUi() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.WHITE)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }
        root.setOnApplyWindowInsetsListener { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        val compact = resources.displayMetrics.heightPixels < dp(700)

        val topBar = FrameLayout(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(48),
            )
        }

        val closeButton = TextView(this).apply {
            text = "\u2715"
            textSize = 22f
            gravity = Gravity.CENTER
            setTextColor(colorText)
            contentDescription = "Tutup"
            layoutParams = FrameLayout.LayoutParams(
                dp(44),
                dp(44),
                Gravity.START or Gravity.CENTER_VERTICAL,
            ).apply {
                leftMargin = dp(14)
            }
            val outValue = TypedValue()
            if (theme.resolveAttribute(
                    android.R.attr.selectableItemBackgroundBorderless,
                    outValue,
                    true,
                )
            ) {
                setBackgroundResource(outValue.resourceId)
            }
            setOnClickListener { cancelScan() }
        }
        topBar.addView(closeButton)

        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = if (compact) dp(24) else dp(56)
            }
        }

        val screenWidth = resources.displayMetrics.widthPixels
        val screenHeight = resources.displayMetrics.heightPixels
        val circleSize = minOf(
            (screenWidth * 0.86f).toInt(),
            dp(400),
            (screenHeight * 0.60f).toInt(),
        ).coerceAtLeast(dp(180))

        val circleWrap = FrameLayout(this).apply {
            layoutParams = LinearLayout.LayoutParams(circleSize, circleSize)
        }

        val previewMargin = dp(20)

        previewView = PreviewView(this).apply {
            implementationMode = PreviewView.ImplementationMode.COMPATIBLE
            scaleType = PreviewView.ScaleType.FILL_CENTER
            setBackgroundColor(Color.rgb(0xF1, 0xF5, 0xF9))
            outlineProvider = object : ViewOutlineProvider() {
                override fun getOutline(view: View, outline: Outline) {
                    outline.setOval(0, 0, view.width, view.height)
                }
            }
            clipToOutline = true
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            ).apply {
                setMargins(previewMargin, previewMargin, previewMargin, previewMargin)
            }
        }
        circleWrap.addView(previewView)

        val previewOutline = View(this).apply {
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.TRANSPARENT)
                setStroke(dp(1), Color.rgb(0xE2, 0xE8, 0xF0))
            }
            isClickable = false
            isFocusable = false
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            ).apply {
                setMargins(previewMargin, previewMargin, previewMargin, previewMargin)
            }
        }
        circleWrap.addView(previewOutline)

        overlayView = ScanOverlayView(this).apply {
            isClickable = false
            isFocusable = false
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
        }
        circleWrap.addView(overlayView)

        statusText = TextView(this).apply {
            text = STATUS_PREPARING
            textSize = 18f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setTextColor(colorText)
            gravity = Gravity.CENTER
            maxWidth = dp(320)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = if (compact) dp(18) else dp(28)
            }
        }

        body.addView(circleWrap)
        body.addView(statusText)
        root.addView(topBar)
        root.addView(body)
        setContentView(root)
    }

    private fun registerBackHandler() {
        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    cancelScan()
                }
            },
        )
    }

    private fun ensureCameraPermission() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED
        ) {
            startModelInitialization()
        } else {
            cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    private fun startModelInitialization() {
        if (!initStarted.compareAndSet(false, true)) return
        val exec = analysisExecutor
        if (exec == null) {
            finishWith("error", "Pemeriksaan keaslian wajah tidak tersedia", arrayListOf())
            return
        }
        exec.execute {
            if (destroyed) return@execute
            val initStart = SystemClock.elapsedRealtime()
            val ready = NativeScanRuntime.ensureReady(applicationContext)
            Log.d("NativeScan", "ensureReady=$ready ${SystemClock.elapsedRealtime() - initStart}ms")
            if (!ready) {
                if (!destroyed) {
                    finishWith(
                        "error",
                        "Pemeriksaan keaslian wajah tidak tersedia",
                        arrayListOf(),
                    )
                }
                return@execute
            }
            val runtimeDetector = NativeScanRuntime.faceDetector()
            val runtimeHandle = NativeScanRuntime.padHandle()
            synchronized(padLock) {
                if (!destroyed) {
                    padHandle = runtimeHandle
                    faceDetector = runtimeDetector
                }
            }
            if (destroyed) return@execute
            runOnUiThread {
                if (!destroyed && !isFinishing) bindCamera()
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun bindCamera() {
        if (destroyed || isFinishing) return
        val future = ProcessCameraProvider.getInstance(this)
        future.addListener(
            {
                if (destroyed || isFinishing) return@addListener
                try {
                    val provider = future.get()
                    val exec = analysisExecutor
                    if (exec == null) {
                        finishWith("error", "Pemindai wajah tidak tersedia", arrayListOf())
                        return@addListener
                    }
                    val preview = Preview.Builder().build().apply {
                        setSurfaceProvider(previewView.surfaceProvider)
                    }
                    val analysis = ImageAnalysis.Builder()
                        .setTargetResolution(Size(480, 640))
                        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                        .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
                        .build()
                    analysis.setAnalyzer(exec) { image -> analyzeFrame(image) }

                    cameraProvider = provider
                    provider.unbindAll()
                    provider.bindToLifecycle(
                        this,
                        CameraSelector.DEFAULT_FRONT_CAMERA,
                        preview,
                        analysis,
                    )
                    Log.d("NativeScan", "kamera siap")
                    postStatus(STATUS_POSITION, 0f, TONE_NORMAL)
                } catch (_: Throwable) {
                    finishWith("error", "Kamera tidak dapat diakses", arrayListOf())
                }
            },
            ContextCompat.getMainExecutor(this),
        )
    }

    private fun analyzeFrame(image: ImageProxy) {
        if (destroyed || finishing) {
            closeImageQuietly(image)
            return
        }
        val now = SystemClock.elapsedRealtime()
        if (lastProcessedAtMs != 0L && now - lastProcessedAtMs < FRAME_INTERVAL_MS) {
            closeImageQuietly(image)
            return
        }
        if (!processing.compareAndSet(false, true)) {
            closeImageQuietly(image)
            return
        }

        var imageClosed = false
        try {
            lastProcessedAtMs = now
            val width = image.width
            val height = image.height
            val rotation = image.imageInfo.rotationDegrees
            val packed = copyRgba(image)
            closeImageQuietly(image)
            imageClosed = true
            if (packed == null || width <= 0 || height <= 0) return

            val upright = rotateRGBA(packed, width, height, rotation)
            processUprightFrame(upright, now)
        } catch (_: Throwable) {
            // Frame rusak dibuang; pipeline kamera tetap hidup.
        } finally {
            if (!imageClosed) closeImageQuietly(image)
            processing.set(false)
        }
    }

    private fun closeImageQuietly(image: ImageProxy) {
        try {
            image.close()
        } catch (_: Throwable) {
            // abaikan
        }
    }

    private fun copyRgba(image: ImageProxy): ByteArray? {
        if (image.planes.isEmpty()) return null
        val width = image.width
        val height = image.height
        if (width <= 0 || height <= 0) return null

        val plane = image.planes[0]
        val buffer = plane.buffer
        val rowStride = plane.rowStride
        val pixelStride = plane.pixelStride
        val limit = buffer.limit()
        val out = ByteArray(width * height * 4)

        if (pixelStride == 4 && rowStride == width * 4) {
            val dup = buffer.duplicate()
            dup.rewind()
            val toCopy = min(out.size, dup.remaining())
            if (toCopy > 0) dup.get(out, 0, toCopy)
            return out
        }

        for (y in 0 until height) {
            val srcRow = y * rowStride
            val dstRow = y * width * 4
            if (pixelStride == 4 && srcRow + width * 4 <= limit) {
                val rowBuffer = buffer.duplicate()
                rowBuffer.position(srcRow)
                rowBuffer.get(out, dstRow, width * 4)
            } else {
                for (x in 0 until width) {
                    val srcIndex = srcRow + x * pixelStride
                    val dstIndex = dstRow + x * 4
                    if (srcIndex + 3 < limit) {
                        out[dstIndex] = buffer.get(srcIndex)
                        out[dstIndex + 1] = buffer.get(srcIndex + 1)
                        out[dstIndex + 2] = buffer.get(srcIndex + 2)
                        out[dstIndex + 3] = buffer.get(srcIndex + 3)
                    }
                }
            }
        }
        return out
    }

    private data class UprightFrame(
        val rgba: ByteArray,
        val width: Int,
        val height: Int,
    )

    private fun rotateRGBA(
        src: ByteArray,
        width: Int,
        height: Int,
        degrees: Int,
    ): UprightFrame {
        val normalized = ((degrees % 360) + 360) % 360
        if (normalized == 0 || width <= 0 || height <= 0) {
            return UprightFrame(src, width, height)
        }

        when (normalized) {
            90 -> {
                val dstWidth = height
                val dstHeight = width
                val dst = ByteArray(dstWidth * dstHeight * 4)
                for (y in 0 until height) {
                    val srcRow = y * width * 4
                    val dstX = height - 1 - y
                    for (x in 0 until width) {
                        val si = srcRow + x * 4
                        val di = (x * dstWidth + dstX) * 4
                        dst[di] = src[si]
                        dst[di + 1] = src[si + 1]
                        dst[di + 2] = src[si + 2]
                        dst[di + 3] = src[si + 3]
                    }
                }
                return UprightFrame(dst, dstWidth, dstHeight)
            }

            180 -> {
                val dst = ByteArray(width * height * 4)
                for (y in 0 until height) {
                    val srcRow = y * width * 4
                    val dstY = height - 1 - y
                    for (x in 0 until width) {
                        val si = srcRow + x * 4
                        val dstX = width - 1 - x
                        val di = (dstY * width + dstX) * 4
                        dst[di] = src[si]
                        dst[di + 1] = src[si + 1]
                        dst[di + 2] = src[si + 2]
                        dst[di + 3] = src[si + 3]
                    }
                }
                return UprightFrame(dst, width, height)
            }

            270 -> {
                val dstWidth = height
                val dstHeight = width
                val dst = ByteArray(dstWidth * dstHeight * 4)
                for (y in 0 until height) {
                    val srcRow = y * width * 4
                    val dstX = y
                    for (x in 0 until width) {
                        val si = srcRow + x * 4
                        val dstY = width - 1 - x
                        val di = (dstY * dstWidth + dstX) * 4
                        dst[di] = src[si]
                        dst[di + 1] = src[si + 1]
                        dst[di + 2] = src[si + 2]
                        dst[di + 3] = src[si + 3]
                    }
                }
                return UprightFrame(dst, dstWidth, dstHeight)
            }

            else -> return UprightFrame(src, width, height)
        }
    }

    private fun processUprightFrame(frame: UprightFrame, frameTs: Long) {
        if (destroyed || finishing) return
        val rgba = frame.rgba
        val width = frame.width
        val height = frame.height
        if (width <= 0 || height <= 0 || rgba.size < width * height * 4) return

        val face = synchronized(padLock) {
            if (destroyed || finishing) return
            val detector = faceDetector ?: return
            try {
                detector.detect(rgba, width, height)
            } catch (_: Throwable) {
                null
            }
        }

        if (face == null) {
            if (lastFaceSeenAtMs != 0L && frameTs - lastFaceSeenAtMs > FACE_LOST_RESET_MS) {
                resetPadSession()
                lastFaceSeenAtMs = 0L
            }
            postStatus(STATUS_POSITION, 0f, TONE_NORMAL)
            return
        }
        lastFaceSeenAtMs = frameTs

        // Wajah harus sepenuhnya berada di dalam bingkai lingkaran scan
        // sebelum loading 360° dimulai/dilanjutkan.
        if (!isFaceFullyInsideFrame(face, width, height)) {
            resetPadSession()
            postStatus(STATUS_POSITION, 0f, TONE_NORMAL)
            return
        }

        if (!isFaceQualityAcceptable(rgba, width, height, face)) {
            postStatus(STATUS_POSITION, 0f, TONE_NORMAL)
            return
        }

        if (!face.yaw.isFinite() || abs(face.yaw) > YAW_LIMIT) {
            resetPadSession()
            postStatus(STATUS_TURN_STRAIGHT, 0f, TONE_WARNING)
            return
        }

        if (sessionStartMs == 0L) sessionStartMs = frameTs

        val result: FloatArray? = synchronized(padLock) {
            if (destroyed || finishing) return
            val handle = padHandle
            if (handle == 0L) {
                null
            } else {
                try {
                    NativePad.nativeProcess(
                        handle,
                        rgba,
                        width,
                        height,
                        face.x,
                        face.y,
                        face.width,
                        face.height,
                    )
                } catch (_: Throwable) {
                    null
                }
            }
        }

        val observation: Float? = if (result != null && result.size >= 4) result[3] else null
        if (observation == null) {
            errors++
        } else {
            observations.add(observation)
        }

        if (finishing || destroyed) return

        val elapsed = max(0L, SystemClock.elapsedRealtime() - sessionStartMs)
        val windowMs = max(PadPolicy.WINDOW_MS, PAD_WINDOW_MS)

        if (elapsed >= windowMs) {
            val verdict = try {
                PadPolicy.decide(observations.toList(), errors, elapsed)
            } catch (_: Throwable) {
                PadVerdict.ERROR
            }
            handleVerdict(verdict, rgba, width, height)
        } else {
            val progress = min(
                99f,
                (elapsed.toFloat() / windowMs.toFloat()) * 100f,
            ).coerceAtLeast(0f)
            postStatus(STATUS_SCANNING, progress, TONE_SCANNING)
        }
    }

    private fun resetPadSession() {
        sessionStartMs = 0L
        observations.clear()
        errors = 0
    }

    private fun handleVerdict(
        verdict: PadVerdict,
        rgba: ByteArray,
        width: Int,
        height: Int,
    ) {
        when (verdict) {
            PadVerdict.REAL -> {
                val dataUrl = try {
                    encodeRgbaToJpegDataUrl(rgba, width, height)
                } catch (_: Throwable) {
                    null
                }
                if (dataUrl == null) {
                    finishWith("error", "Gagal memproses gambar wajah", arrayListOf())
                } else {
                    finishWith(
                        "real",
                        "Wajah asli terverifikasi",
                        arrayListOf(dataUrl),
                    )
                }
            }

            PadVerdict.SPOOF -> finishWith(
                "spoof",
                "Wajah palsu terdeteksi",
                arrayListOf(),
            )

            PadVerdict.INCONCLUSIVE -> finishWith(
                "inconclusive",
                "Keaslian wajah tidak dapat dipastikan",
                arrayListOf(),
            )

            PadVerdict.ERROR -> finishWith(
                "error",
                "Pemeriksaan keaslian wajah gagal",
                arrayListOf(),
            )

            PadVerdict.COLLECT -> postStatus(STATUS_SCANNING, 99f, TONE_SCANNING)
        }
    }

    private fun isFaceFullyInsideFrame(face: FaceBox, width: Int, height: Int): Boolean {
        if (width <= 0 || height <= 0 || face.width <= 0 || face.height <= 0) return false
        val cx = width / 2f
        val cy = height / 2f
        val radius = min(width, height) * 0.46f
        val radiusSq = radius * radius
        val right = face.x + face.width
        val bottom = face.y + face.height
        val corners = arrayOf(
            face.x.toFloat() to face.y.toFloat(),
            right.toFloat() to face.y.toFloat(),
            face.x.toFloat() to bottom.toFloat(),
            right.toFloat() to bottom.toFloat(),
        )
        return corners.all { (px, py) ->
            val dx = px - cx
            val dy = py - cy
            dx * dx + dy * dy <= radiusSq
        }
    }

    private fun isFaceQualityAcceptable(
        rgba: ByteArray,
        width: Int,
        height: Int,
        face: FaceBox,
    ): Boolean {
        val left = face.x.coerceIn(0, width)
        val top = face.y.coerceIn(0, height)
        val right = (face.x + face.width).coerceIn(0, width)
        val bottom = (face.y + face.height).coerceIn(0, height)
        val cropWidth = right - left
        val cropHeight = bottom - top
        if (cropWidth < 24 || cropHeight < 24) return false

        val step = max(1, min(cropWidth, cropHeight) / 48)
        val cols = max(1, cropWidth / step)
        val rows = max(1, cropHeight / step)
        val luma = IntArray(cols * rows)

        var sum = 0L
        var index = 0
        for (gy in 0 until rows) {
            val sy = top + gy * step
            for (gx in 0 until cols) {
                val sx = left + gx * step
                val offset = (sy * width + sx) * 4
                val r = rgba[offset].toInt() and 0xFF
                val g = rgba[offset + 1].toInt() and 0xFF
                val b = rgba[offset + 2].toInt() and 0xFF
                val value = (r * 77 + g * 150 + b * 29) shr 8
                luma[index++] = value
                sum += value
            }
        }

        val meanBrightness = sum.toFloat() / luma.size.toFloat()
        if (meanBrightness < 40f) return false

        var gradientSum = 0L
        var gradientCount = 0
        for (gy in 0 until rows) {
            val rowOffset = gy * cols
            for (gx in 0 until cols) {
                val value = luma[rowOffset + gx]
                if (gx + 1 < cols) {
                    gradientSum += abs(value - luma[rowOffset + gx + 1])
                    gradientCount++
                }
                if (gy + 1 < rows) {
                    gradientSum += abs(value - luma[rowOffset + cols + gx])
                    gradientCount++
                }
            }
        }
        if (gradientCount == 0) return false
        val sharpness = gradientSum.toFloat() / gradientCount.toFloat()
        return sharpness >= 4f
    }

    private fun encodeRgbaToJpegDataUrl(
        rgba: ByteArray,
        width: Int,
        height: Int,
    ): String? {
        val pixelCount = width * height
        if (pixelCount <= 0 || rgba.size < pixelCount * 4) return null
        val pixels = IntArray(pixelCount)
        var src = 0
        for (i in 0 until pixelCount) {
            val r = rgba[src].toInt() and 0xFF
            val g = rgba[src + 1].toInt() and 0xFF
            val b = rgba[src + 2].toInt() and 0xFF
            pixels[i] = (0xFF shl 24) or (r shl 16) or (g shl 8) or b
            src += 4
        }

        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        return try {
            bitmap.setPixels(pixels, 0, width, 0, 0, width, height)
            val out = ByteArrayOutputStream()
            if (!bitmap.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, out)) {
                null
            } else {
                val encoded = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
                "data:image/jpeg;base64,$encoded"
            }
        } finally {
            bitmap.recycle()
        }
    }

    private fun postStatus(message: String, progress: Float, tone: Int) {
        runOnUiThread {
            if (destroyed || isFinishing || isDestroyed || finishing || resultDelivered.get()) {
                return@runOnUiThread
            }
            if (!::statusText.isInitialized || !::overlayView.isInitialized) return@runOnUiThread
            if (statusText.text.toString() != message) {
                statusText.text = message
            }
            statusText.setTextColor(
                when (tone) {
                    TONE_SCANNING -> colorScanning
                    TONE_WARNING -> colorWarning
                    TONE_ERROR -> colorError
                    else -> colorText
                }
            )
            overlayView.setProgress(progress)
        }
    }

    private fun cancelScan() {
        finishWith("cancelled", "Dibatalkan", arrayListOf())
    }

    private fun finishWith(status: String, message: String, images: ArrayList<String>) {
        if (!terminal.compareAndSet(false, true)) return
        Log.d("NativeScan", "finish status=$status message=$message images=${images.size}")
        finishing = true
        runOnUiThread {
            if (!isDestroyed) {
                deliverResult(status, message, images)
            }
        }
    }

    private fun deliverResult(status: String, message: String, images: ArrayList<String>) {
        if (!resultDelivered.compareAndSet(false, true)) return
        val data = Intent().apply {
            putExtra(EXTRA_STATUS, status)
            putExtra(EXTRA_MESSAGE, message)
            putStringArrayListExtra(EXTRA_IMAGES, images)
        }
        setResult(RESULT_OK, data)
        finish()
    }

    private fun safeDestroyHandle(handle: Long) {
        if (handle == 0L) return
        try {
            NativePad.nativeDestroy(handle)
        } catch (_: Throwable) {
            // abaikan
        }
    }

    private fun safeCloseDetector(detector: FaceDetector?) {
        if (detector == null) return
        try {
            detector.close()
        } catch (_: Throwable) {
            // abaikan
        }
    }

    private fun cleanup() {
        if (!cleanupStarted.compareAndSet(false, true)) return
        destroyed = true
        finishing = true

        try {
            cameraProvider?.unbindAll()
        } catch (_: Throwable) {
            // abaikan
        }
        cameraProvider = null

        val exec = analysisExecutor
        analysisExecutor = null
        if (exec != null) {
            exec.shutdown()
            try {
                if (!exec.awaitTermination(700, TimeUnit.MILLISECONDS)) {
                    exec.shutdownNow()
                }
            } catch (_: InterruptedException) {
                exec.shutdownNow()
                Thread.currentThread().interrupt()
            }
        }

        synchronized(padLock) {
            // Model dimiliki NativeScanRuntime agar dapat dipakai ulang scan berikutnya.
            faceDetector = null
            padHandle = 0L
        }
    }

    override fun onDestroy() {
        restoreBrightness()
        cleanup()
        super.onDestroy()
    }

    private fun dp(value: Int): Int {
        return (value * resources.displayMetrics.density).toInt()
    }
}
