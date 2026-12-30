package com.karyamas.absensi.nativescan

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Outline
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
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
import android.widget.ImageView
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
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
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
        const val EXTRA_LOOPING = "looping"
        const val EXTRA_COOLDOWN_SEC = "cooldownSec"

        private const val PAD_MODEL_ASSET = "public/models/antispoof/AntiSpoofing_bin_1.5_128.onnx"
        private const val FRAME_INTERVAL_MS = 100L
        // Batas minimum antar inferensi PAD. Pada 50ms, window 2s masih bisa
        // mengumpulkan ~40 observasi (MIN_OBSERVATIONS=2), sementara inferensi
        // tidak dipanggil ulang sebelum 50ms berlalu.
        private const val PAD_INFER_INTERVAL_MS = 50L
        private const val FACE_LOST_RESET_MS = 700L
        private const val PAD_WINDOW_MS = 2000L
        private const val YAW_LIMIT = 0.35f
        private const val JPEG_QUALITY = 85

        private const val STATUS_PREPARING = "Menyiapkan pemindai..."
        private const val STATUS_POSITION = "Posisikan wajah Anda"
        private const val STATUS_SCANNING = "Memeriksa keaslian wajah..."
        private const val STATUS_TURN_STRAIGHT = "Posisikan wajah menghadap kamera"
        private const val DECISION_TIMEOUT_MS = 2000L

        private const val TONE_NORMAL = 0
        private const val TONE_SCANNING = 1
        private const val TONE_WARNING = 2
        private const val TONE_ERROR = 3
    }

    private lateinit var statusText: TextView
    private lateinit var subtitleText: TextView
    private lateinit var overlayView: ScanOverlayView
    private lateinit var previewView: PreviewView
    private lateinit var resultPhotoView: ImageView
    private lateinit var frameLoadingView: FrameLoadingView
    private lateinit var idCardView: LinearLayout
    private lateinit var cardAvatar: TextView
    private lateinit var cardName: TextView
    private lateinit var cardNip: TextView
    private lateinit var cardDept: TextView
    private lateinit var cardKemandoran: TextView
    private lateinit var cardJabatan: TextView
    private lateinit var scanToast: ScanToastView
    private var shakeTarget: View? = null
    private var shakeRunnable: Runnable? = null

    private val colorText = Color.rgb(0x11, 0x18, 0x27)
    private val colorScanning = Color.rgb(0x25, 0x63, 0xEB)
    private val colorSuccess = Color.rgb(0x10, 0xB9, 0x81)
    private val colorWarning = Color.rgb(0xD9, 0x77, 0x06)
    private val colorSpoofFrame = Color.rgb(0xF5, 0x9E, 0x0B)
    private val colorError = Color.rgb(0xDC, 0x26, 0x26)

    private var looping = true
    private var cooldownMs = 3000L
    private val mainHandler = Handler(Looper.getMainLooper())
    private var cooldownRunnable: Runnable? = null
    private var decisionTimeoutRunnable: Runnable? = null

    private var previousBrightness: Float = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
    private var previousKeepScreenOn = false
    private var brightnessApplied = false

    private var cameraProvider: ProcessCameraProvider? = null
    private var analysisExecutor: ExecutorService? = null
    private var faceDetector: FaceDetector? = null
    private var padDetector: PadDetector? = null
    private var faceVerifier: NativeFaceVerifier? = null

    private val padLock = Any()
    private var nativeRotateAvailable = true
    private var nativeRotateFailures = 0
    private val cleanupStarted = AtomicBoolean(false)
    private val resultDelivered = AtomicBoolean(false)
    private val terminal = AtomicBoolean(false)
    private val initStarted = AtomicBoolean(false)
    private val processing = AtomicBoolean(false)

    @Volatile
    private var destroyed = false

    @Volatile
    private var finishing = false

    @Volatile
    private var paused = false

    @Volatile
    private var waitingDecision = false

    @Volatile
    private var currentPhotoDataUrl: String? = null
    private var currentPhotoBitmap: Bitmap? = null

    // State analyzer hanya disentuh dari analysisExecutor (single thread).
    private var lastProcessedAtMs = 0L
    private var lastFaceSeenAtMs = 0L
    private var lastPadInferMs = 0L
    private var sessionStartMs = 0L
    private val observations = ArrayList<Float>()
    private val wideObservations = ArrayList<Float>()
    private val observationTimes = ArrayList<Long>()
    private var errors = 0

    // Buffer daur ulang untuk loop analyzer (single thread) agar tidak
    // mengalokasikan ulang beberapa MB per frame.
    private var packedRgbaBuffer: ByteArray? = null
    private var uprightRgbaBuffer: ByteArray? = null
    private var qualityLumaBuffer: IntArray? = null
    private var jpegPixelsBuffer: IntArray? = null

    // Cache status terakhir agar postStatus tidak membanjiri UI thread saat
    // status/progress tidak berubah (mis. wajah belum terdeteksi).
    @Volatile
    private var lastPostedStatusMessage: String? = null
    @Volatile
    private var lastPostedStatusProgress: Float = Float.NaN
    @Volatile
    private var lastPostedStatusTone: Int = -1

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
        looping = intent.getBooleanExtra(EXTRA_LOOPING, true)
        cooldownMs = intent.getIntExtra(EXTRA_COOLDOWN_SEC, 3)
            .coerceIn(1, 10)
            .toLong() * 1000L
        analysisExecutor = Executors.newSingleThreadExecutor()
        NativeFaceScanPlugin.attachScanner(this)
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
        if (brightnessApplied) {
            enforceMaxBrightness()
            return
        }
        val attrs = window.attributes
        previousBrightness = attrs.screenBrightness
        previousKeepScreenOn =
            (attrs.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) != 0
        attrs.screenBrightness = 1.0f
        attrs.flags = attrs.flags or WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
        window.attributes = attrs
        brightnessApplied = true
    }

    private fun enforceMaxBrightness() {
        try {
            val attrs = window.attributes
            attrs.screenBrightness = 1.0f
            attrs.flags = attrs.flags or WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
            window.attributes = attrs
        } catch (_: Throwable) {
            // Window sudah tidak tersedia.
        }
    }

    override fun onResume() {
        super.onResume()
        // Pastikan kecerahan tetap maksimal setiap kali halaman scan aktif.
        applyMaxBrightness()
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
        val root = FrameLayout(this).apply {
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
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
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

        val previewMargin = dp(9)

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

        resultPhotoView = ImageView(this).apply {
            scaleType = ImageView.ScaleType.CENTER_CROP
            visibility = View.GONE
            scaleX = -1f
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
        circleWrap.addView(resultPhotoView)

        frameLoadingView = FrameLoadingView(this).apply {
            visibility = View.GONE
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
        circleWrap.addView(frameLoadingView)

        overlayView = ScanOverlayView(this).apply {
            isClickable = false
            isFocusable = false
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
        }
        circleWrap.addView(overlayView)

        idCardView = buildIdCard()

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

        subtitleText = TextView(this).apply {
            text = ""
            textSize = 14f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setTextColor(colorText)
            gravity = Gravity.CENTER
            maxWidth = dp(320)
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = dp(4)
            }
        }

        body.addView(circleWrap)
        body.addView(idCardView)
        body.addView(statusText)
        body.addView(subtitleText)
        shakeTarget = body
        content.addView(topBar)
        content.addView(body)
        root.addView(content)
        scanToast = ScanToastView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM,
            ).apply {
                leftMargin = dp(16)
                rightMargin = dp(16)
                bottomMargin = dp(20)
            }
        }
        root.addView(scanToast)
        setContentView(root)
    }

    private fun buildIdCard(): LinearLayout {
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(12), dp(12), dp(12))
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = dp(14).toFloat()
                setColor(Color.WHITE)
                setStroke(dp(1), Color.rgb(0xE2, 0xE8, 0xF0))
            }
            elevation = dp(2).toFloat()
            visibility = View.GONE
            val cardWidth = min(dp(300), resources.displayMetrics.widthPixels - dp(48))
            layoutParams = LinearLayout.LayoutParams(
                cardWidth,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = dp(12)
            }
        }

        val head = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        cardAvatar = TextView(this).apply {
            textSize = 13f
            gravity = Gravity.CENTER
            setTextColor(Color.rgb(0x15, 0x80, 0x3D))
            setTypeface(Typeface.create("sans-serif", Typeface.BOLD))
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.rgb(0xDC, 0xFC, 0xE7))
            }
        }
        head.addView(
            cardAvatar,
            LinearLayout.LayoutParams(dp(34), dp(34)),
        )

        val who = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                leftMargin = dp(10)
            }
        }
        val nameLabel = TextView(this).apply {
            text = "Nama Lengkap"
            textSize = 9f
            letterSpacing = 0.05f
            setTextColor(Color.rgb(0x64, 0x74, 0x8B))
            setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL))
        }
        cardName = TextView(this).apply {
            textSize = 14.5f
            setTextColor(Color.rgb(0x0F, 0x17, 0x2A))
            setTypeface(Typeface.create("sans-serif", Typeface.BOLD))
            maxLines = 2
        }
        who.addView(nameLabel)
        who.addView(cardName)
        head.addView(who)

        val badge = TextView(this).apply {
            text = "Terverifikasi"
            textSize = 9.5f
            setTextColor(Color.rgb(0x15, 0x80, 0x3D))
            setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL))
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = dp(999).toFloat()
                setColor(Color.rgb(0xDC, 0xFC, 0xE7))
            }
            setPadding(dp(8), dp(3), dp(8), dp(3))
        }
        head.addView(badge)
        card.addView(head)

        val divider = View(this).apply {
            setBackgroundColor(Color.rgb(0xF1, 0xF5, 0xF9))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(1),
            ).apply {
                topMargin = dp(10)
                bottomMargin = dp(8)
            }
        }
        card.addView(divider)

        val grid = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
        }
        cardNip = TextView(this)
        cardDept = TextView(this)
        val nipBox = buildIdCardBox("NIP / ID", cardNip, mono = true)
        val deptBox = buildIdCardBox("Departemen", cardDept, mono = false)
        grid.addView(
            nipBox,
            LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f),
        )
        grid.addView(
            deptBox,
            LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                leftMargin = dp(6)
            },
        )
        card.addView(grid)

        val grid2 = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = dp(6)
            }
        }
        cardKemandoran = TextView(this)
        cardJabatan = TextView(this)
        val kemandoranBox = buildIdCardBox("Kemandoran", cardKemandoran, mono = false)
        val jabatanBox = buildIdCardBox("Jabatan", cardJabatan, mono = false)
        grid2.addView(
            kemandoranBox,
            LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f),
        )
        grid2.addView(
            jabatanBox,
            LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                leftMargin = dp(6)
            },
        )
        card.addView(grid2)
        return card
    }

    private fun buildIdCardBox(label: String, valueView: TextView, mono: Boolean): LinearLayout {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(10), dp(8), dp(10), dp(8))
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = dp(10).toFloat()
                setColor(Color.rgb(0xF8, 0xFA, 0xFC))
            }
        }
        val labelView = TextView(this).apply {
            text = label
            textSize = 9f
            letterSpacing = 0.05f
            setTextColor(Color.rgb(0x64, 0x74, 0x8B))
            setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL))
        }
        valueView.apply {
            textSize = 12f
            setTextColor(Color.rgb(0x0F, 0x17, 0x2A))
            setTypeface(Typeface.create(if (mono) "monospace" else "sans-serif", Typeface.BOLD))
            maxLines = 2
        }
        box.addView(labelView)
        box.addView(valueView)
        return box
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
            val runtimePad = NativeScanRuntime.padDetector()
            val runtimeVerifier = NativeScanRuntime.faceVerifier()
            synchronized(padLock) {
                if (!destroyed) {
                    padDetector = runtimePad
                    faceDetector = runtimeDetector
                    faceVerifier = runtimeVerifier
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
        if (destroyed || finishing || paused) {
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
        val needed = width * height * 4
        val out = packedRgbaBuffer?.takeIf { it.size == needed }
            ?: ByteArray(needed).also { packedRgbaBuffer = it }

        if (pixelStride == 4 && rowStride == width * 4) {
            val dup = buffer.duplicate()
            dup.rewind()
            val toCopy = min(out.size, dup.remaining())
            if (toCopy > 0) dup.get(out, 0, toCopy)
            if (toCopy < out.size) out.fill(0, toCopy, out.size)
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
                out.fill(0, dstRow, dstRow + width * 4)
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

        // Jalur cepat Rust JNI untuk rotasi 90/180/270; fallback Kotlin bila
        // library native gagal dimuat atau mengembalikan error.
        if (normalized == 90 || normalized == 180 || normalized == 270) {
            val size = width * height * 4
            val dst = uprightRgbaBuffer?.takeIf { it.size == size }
                ?: ByteArray(size).also { uprightRgbaBuffer = it }
            val ok = if (nativeRotateAvailable) {
                try {
                    NativePad.nativeRotateRgba(src, width, height, normalized, dst)
                } catch (t: Throwable) {
                    if (t is LinkageError) {
                        nativeRotateAvailable = false
                    } else {
                        nativeRotateFailures += 1
                        if (nativeRotateFailures == 1) {
                            Log.w("NativeScan", "rotasi RGBA native gagal: ${t.message}")
                        }
                        if (nativeRotateFailures >= 3) nativeRotateAvailable = false
                    }
                    false
                }
            } else {
                false
            }
            if (ok) {
                return if (normalized == 180) {
                    UprightFrame(dst, width, height)
                } else {
                    UprightFrame(dst, height, width)
                }
            }
        }

        when (normalized) {
            90 -> {
                val dstWidth = height
                val dstHeight = width
                val size = dstWidth * dstHeight * 4
                val dst = uprightRgbaBuffer?.takeIf { it.size == size }
                    ?: ByteArray(size).also { uprightRgbaBuffer = it }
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
                val size = width * height * 4
                val dst = uprightRgbaBuffer?.takeIf { it.size == size }
                    ?: ByteArray(size).also { uprightRgbaBuffer = it }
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
                val size = dstWidth * dstHeight * 4
                val dst = uprightRgbaBuffer?.takeIf { it.size == size }
                    ?: ByteArray(size).also { uprightRgbaBuffer = it }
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

        // Throttle inferensi PAD tanpa menghentikan update progress/status UI.
        // Frame pertama selalu langsung diinferensi (lastPadInferMs == 0).
        val windowMs = max(PadPolicy.WINDOW_MS, PAD_WINDOW_MS)
        val padEligible = lastPadInferMs == 0L ||
            frameTs - lastPadInferMs >= PAD_INFER_INTERVAL_MS
        if (padEligible) {
            lastPadInferMs = frameTs
            val result: FloatArray? = synchronized(padLock) {
                if (destroyed || finishing) return
                val detector = padDetector
                if (detector == null) {
                    null
                } else {
                    try {
                        detector.infer(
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
            val wideObservation: Float? = if (result != null && result.size >= 4) result[2] else null
            if (observation == null) {
                errors++
            } else {
                observations.add(observation)
                wideObservations.add(wideObservation ?: 0f)
                observationTimes.add(frameTs)
            }
        }

        // Sliding window: observasi lebih tua dari 2 detik dibuang agar skor
        // mengikuti kondisi wajah terkini.
        val cutoff = frameTs - windowMs
        while (observationTimes.isNotEmpty() && observationTimes[0] < cutoff) {
            observationTimes.removeAt(0)
            if (observations.isNotEmpty()) observations.removeAt(0)
            if (wideObservations.isNotEmpty()) wideObservations.removeAt(0)
        }

        if (finishing || destroyed) return

        val elapsed = max(0L, frameTs - sessionStartMs)

        if (elapsed >= windowMs) {
            val verdict = try {
                PadPolicy.decide(observations.toList(), errors, elapsed, wideObservations.toList())
            } catch (_: Throwable) {
                PadVerdict.ERROR
            }
            val finalVerdict = verdict == PadVerdict.REAL || verdict == PadVerdict.SPOOF
            if (finalVerdict || elapsed >= PadPolicy.MAX_WAIT_MS) {
                Log.d("NativeScan", "pad verdict=$verdict elapsed=$elapsed errors=$errors count=${observations.size}")
                handleVerdict(verdict, rgba, width, height, face)
            } else {
                // Masih belum yakin: tahan status memeriksa dan coba window
                // geser berikutnya sampai MAX_WAIT_MS sebelum gagal.
                postStatus(STATUS_SCANNING, 99f, TONE_SCANNING)
            }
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
        lastPadInferMs = 0L
        observations.clear()
        wideObservations.clear()
        observationTimes.clear()
        errors = 0
    }

    private fun handleVerdict(
        verdict: PadVerdict,
        rgba: ByteArray,
        width: Int,
        height: Int,
        face: FaceBox,
    ) {
        // Satu sesi PAD hanya boleh memicu satu attempt; beginAttempt menandai
        // paused/waitingDecision sampai popup selesai dan sesi di-reset.
        if (finishing || destroyed || paused || waitingDecision) return
        when (verdict) {
            PadVerdict.REAL -> beginAttempt(
                "real",
                "Wajah asli terverifikasi",
                rgba,
                width,
                height,
                face,
            )

            PadVerdict.SPOOF -> beginAttempt(
                "spoof",
                "Absen dilarang menggunakan\nfoto/video",
                rgba,
                width,
                height,
                face,
            )

            PadVerdict.INCONCLUSIVE -> beginAttempt(
                "inconclusive",
                "Keaslian wajah tidak dapat dipastikan",
                rgba,
                width,
                height,
                face,
            )

            PadVerdict.ERROR -> beginAttempt(
                "error",
                "Pemeriksaan keaslian wajah gagal",
                rgba,
                width,
                height,
                face,
            )

            PadVerdict.COLLECT -> postStatus(STATUS_SCANNING, 99f, TONE_SCANNING)
        }
    }

    private fun beginAttempt(
        status: String,
        message: String,
        rgba: ByteArray,
        width: Int,
        height: Int,
        face: FaceBox,
    ) {
        if (finishing || destroyed) return
        paused = true
        val isRealAttempt = status == "real"
        waitingDecision = isRealAttempt
        val dataUrl = if (isRealAttempt) {
            try {
                encodeRgbaToJpegDataUrl(rgba, width, height)
            } catch (_: Throwable) {
                null
            }
        } else {
            null
        }
        val nativeDescriptor = if (isRealAttempt) {
            val verifyStart = SystemClock.elapsedRealtime()
            val descriptor = try {
                faceVerifier?.computeDescriptor(rgba, width, height, face)
            } catch (_: Throwable) {
                null
            }
            Log.d(
                "NativeScan",
                "native verify ms=${SystemClock.elapsedRealtime() - verifyStart} ok=${descriptor != null}",
            )
            descriptor
        } else {
            null
        }
        currentPhotoDataUrl = dataUrl
        val actualStatus = if (isRealAttempt && dataUrl == null) "error" else status
        val actualMessage = if (isRealAttempt && dataUrl == null) {
            "Gagal memproses gambar wajah"
        } else {
            message
        }
        if (actualStatus != "real") {
            val immediate = nonRealDecision(actualStatus, actualMessage)
            runOnUiThread {
                if (destroyed || finishing || isDestroyed || resultDelivered.get()) {
                    return@runOnUiThread
                }
                displayDecision(immediate)
                scheduleAfterResult()
            }
            return
        }
        val images = ArrayList<String>()
        if (dataUrl != null) images.add(dataUrl)

        val payload = JSObject().apply {
            put("status", actualStatus)
            put("message", actualMessage)
            val arr = JSArray()
            for (image in images) arr.put(image)
            put("images", arr)
            // Koordinat kotak wajah pada frame (upright) agar JS bisa crop
            // fokus ke wajah sebelum verifikasi identitas (lebih cepat & andal).
            val boxObj = JSObject()
            boxObj.put("x", face.x)
            boxObj.put("y", face.y)
            boxObj.put("width", face.width)
            boxObj.put("height", face.height)
            put("box", boxObj)
            put("imageWidth", width)
            put("imageHeight", height)
            if (nativeDescriptor != null) {
                val descArr = JSArray()
                for (value in nativeDescriptor) descArr.put(value.toDouble())
                put("descriptor", descArr)
            }
        }

        runOnUiThread {
            if (destroyed || finishing || isDestroyed || resultDelivered.get()) {
                return@runOnUiThread
            }
            hideIdCardInternal()
            if (::subtitleText.isInitialized) subtitleText.visibility = View.GONE
            showResultPhoto(null)
            stopScreenShake()
            if (::scanToast.isInitialized) scanToast.hideToast()
            if (::statusText.isInitialized) statusText.visibility = View.VISIBLE
            if (::frameLoadingView.isInitialized) {
                frameLoadingView.setActive(true)
                frameLoadingView.visibility = View.VISIBLE
            }
            if (::statusText.isInitialized) {
                statusText.text = "Memverifikasi identitas..."
                statusText.setTextColor(colorScanning)
            }
            if (::overlayView.isInitialized) {
                overlayView.setProgressColor(colorScanning)
                overlayView.setProgress(100f)
            }
            NativeFaceScanPlugin.emitScanResult(payload)
            scheduleDecisionTimeout()
        }
    }

    // Hasil PAD non-REAL tidak perlu round-trip WebView; langsung tampilkan
    // supaya tidak pernah menggantung di "Memeriksa hasil pemindaian...".
    private fun nonRealDecision(status: String, message: String): JSONObject {
        val kind: String
        val title: String
        val subtitle: String
        when (status) {
            "spoof" -> {
                kind = "spoof"
                title = "Absen dilarang menggunakan\nfoto/video"
                subtitle = ""
            }
            "inconclusive" -> {
                kind = "pad_inconclusive"
                title = "Keaslian wajah belum dapat dipastikan"
                subtitle = "Coba lagi dengan pencahayaan cukup."
            }
            else -> {
                kind = "processing"
                title = message.trim().ifBlank { "Pemindaian gagal" }
                subtitle = "Coba lagi."
            }
        }
        return JSONObject().apply {
            put("status", "error")
            put("kind", kind)
            put("title", title)
            put("subtitle", subtitle)
        }
    }

    private fun scheduleDecisionTimeout() {
        decisionTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
        val runnable = Runnable {
            decisionTimeoutRunnable = null
            if (destroyed || finishing || isDestroyed) return@Runnable
            if (!waitingDecision) return@Runnable
            waitingDecision = false
            val fallback = JSONObject().apply {
                put("status", "error")
                put("kind", "processing")
                put("title", "Pemindaian gagal")
                put("subtitle", "Coba lagi.")
            }
            displayDecision(fallback)
            scheduleAfterResult()
        }
        decisionTimeoutRunnable = runnable
        mainHandler.postDelayed(runnable, DECISION_TIMEOUT_MS)
    }

    fun dispatchDecisionFromPlugin(decision: JSONObject) {
        runOnUiThread {
            if (destroyed || finishing || isDestroyed) return@runOnUiThread
            if (!waitingDecision) return@runOnUiThread
            waitingDecision = false
            decisionTimeoutRunnable?.let {
                mainHandler.removeCallbacks(it)
                decisionTimeoutRunnable = null
            }
            displayDecision(decision)
            scheduleAfterResult()
        }
    }

    private fun displayDecision(decision: JSONObject) {
        if (!::statusText.isInitialized || !::subtitleText.isInitialized || !::overlayView.isInitialized) {
            return
        }
        if (::frameLoadingView.isInitialized) {
            frameLoadingView.setActive(false)
            frameLoadingView.visibility = View.GONE
        }
        showResultPhoto(currentPhotoDataUrl)
        val success = decision.optString("status") == "success"
        val title = decision.optString("title").trim()
        val subtitle = decision.optString("subtitle").trim()
        val kind = decision.optString("kind")
        if (success) {
            // Halaman scan tetap terbuka setelah absen berhasil agar kartu
            // informasi karyawan terlihat dan pemindaian bisa berlanjut.
            looping = true
            stopScreenShake()
            overlayView.setProgressColor(colorSuccess)
            overlayView.setProgress(100f)
            // Sama seperti versi polosan: teks status diganti toast bawah.
            statusText.visibility = View.GONE
            subtitleText.visibility = View.GONE
            val user = decision.optJSONObject("user")
            showIdCard(user)
            val toastTitle = decision.optString("toastTitle").trim().ifBlank {
                val who = user?.optString("name")?.trim().orEmpty()
                if (who.isNotBlank()) "$who - Absen" else title.ifBlank { "Berhasil" }
            }
            val toastSubtitle = decision.optString("toastSubtitle").trim().ifBlank {
                title.ifBlank { "Berhasil" }
            }
            showScanToast(true, toastTitle, toastSubtitle)
        } else {
            val spoof = kind == "spoof"
            val tone = if (spoof) colorWarning else colorError
            overlayView.setProgressColor(if (spoof) colorSpoofFrame else colorError)
            overlayView.setProgress(100f)
            hideIdCardInternal()
            statusText.visibility = View.VISIBLE
            statusText.text = title.ifBlank { "Pemindaian gagal" }
            statusText.setTextColor(tone)
            subtitleText.text = subtitle
            subtitleText.setTextColor(tone)
            subtitleText.visibility = if (subtitle.isNotEmpty()) View.VISIBLE else View.GONE
            startScreenShake()
            val toastTitle = decision.optString("toastTitle").trim().ifBlank {
                title.ifBlank { "Pemindaian gagal" }
            }
            // Banner error dibuat ringkas: tanpa sub-teks panjang yang terpotong.
            showScanToast(false, toastTitle, "")
        }
    }

    private fun showScanToast(success: Boolean, title: String, subtitle: String) {
        if (!::scanToast.isInitialized) return
        val formatted = SimpleDateFormat("HH:mm:ss", Locale.ENGLISH).apply {
            timeZone = TimeZone.getTimeZone("Asia/Jakarta")
        }.format(Date())
        val time = "$formatted WIB"
        if (success) {
            scanToast.showSuccess(title, subtitle, time, cooldownMs)
        } else {
            scanToast.showError(title, subtitle, time, cooldownMs)
        }
    }

    private fun startScreenShake() {
        stopScreenShake()
        val target = shakeTarget ?: return
        val offsets = intArrayOf(
            -dp(12), dp(12), -dp(10), dp(10), -dp(6), dp(6), -dp(3), dp(3), 0,
        )
        var index = 0
        val runnable = object : Runnable {
            override fun run() {
                if (destroyed || finishing || isDestroyed) {
                    target.translationX = 0f
                    shakeRunnable = null
                    return
                }
                if (index >= offsets.size) {
                    target.translationX = 0f
                    shakeRunnable = null
                    return
                }
                target.translationX = offsets[index++].toFloat()
                mainHandler.postDelayed(this, 45L)
            }
        }
        shakeRunnable = runnable
        mainHandler.post(runnable)
    }

    private fun stopScreenShake() {
        shakeRunnable?.let { mainHandler.removeCallbacks(it) }
        shakeRunnable = null
        shakeTarget?.translationX = 0f
    }

    private fun showIdCard(user: JSONObject?) {
        if (!::idCardView.isInitialized) return
        if (user == null) {
            hideIdCardInternal()
            return
        }
        val name = user.optString("name").trim().ifBlank { "-" }
        if (::cardAvatar.isInitialized) cardAvatar.text = initials(name)
        if (::cardName.isInitialized) cardName.text = name
        if (::cardNip.isInitialized) cardNip.text = user.optString("nip").trim().ifBlank { "-" }
        if (::cardDept.isInitialized) cardDept.text = user.optString("department").trim().ifBlank { "-" }
        if (::cardKemandoran.isInitialized) {
            cardKemandoran.text = user.optString("kemandoran").trim().ifBlank { "-" }
        }
        if (::cardJabatan.isInitialized) {
            cardJabatan.text = user.optString("position").trim().ifBlank { "-" }
        }
        idCardView.visibility = View.VISIBLE
    }

    private fun hideIdCardInternal() {
        if (::idCardView.isInitialized) idCardView.visibility = View.GONE
    }

    private fun showResultPhoto(dataUrl: String?) {
        if (!::resultPhotoView.isInitialized) return
        currentPhotoBitmap?.let { old ->
            try {
                resultPhotoView.setImageDrawable(null)
                old.recycle()
            } catch (_: Throwable) {
                // abaikan
            }
        }
        currentPhotoBitmap = null
        if (dataUrl.isNullOrBlank()) {
            resultPhotoView.visibility = View.GONE
            return
        }
        try {
            val encoded = dataUrl.substringAfter(',', dataUrl)
            val bytes = Base64.decode(encoded, Base64.DEFAULT)
            val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: run {
                resultPhotoView.visibility = View.GONE
                return
            }
            currentPhotoBitmap = bitmap
            resultPhotoView.setImageBitmap(bitmap)
            resultPhotoView.visibility = View.VISIBLE
        } catch (_: Throwable) {
            resultPhotoView.visibility = View.GONE
        }
    }

    private fun initials(name: String): String {
        val parts = name.split(" ").filter { it.isNotBlank() }.take(2)
        val text = parts.mapNotNull { it.firstOrNull()?.uppercaseChar() }.joinToString("")
        return text.ifBlank { "?" }
    }

    private fun scheduleAfterResult() {
        cooldownRunnable?.let { mainHandler.removeCallbacks(it) }
        val runnable = Runnable {
            cooldownRunnable = null
            if (destroyed || finishing || isDestroyed) return@Runnable
            if (looping) {
                resetForNextAttempt()
            } else {
                finishWith("closed", "", arrayListOf())
            }
        }
        cooldownRunnable = runnable
        mainHandler.postDelayed(runnable, cooldownMs)
    }

    private fun resetForNextAttempt() {
        stopScreenShake()
        hideIdCardInternal()
        if (::scanToast.isInitialized) scanToast.hideToast()
        if (::subtitleText.isInitialized) subtitleText.visibility = View.GONE
        if (::frameLoadingView.isInitialized) {
            frameLoadingView.setActive(false)
            frameLoadingView.visibility = View.GONE
        }
        showResultPhoto(null)
        if (::statusText.isInitialized) {
            statusText.visibility = View.VISIBLE
            statusText.text = STATUS_POSITION
            statusText.setTextColor(colorText)
        }
        if (::overlayView.isInitialized) {
            overlayView.resetProgress()
            overlayView.setProgressColor(colorScanning)
        }
        currentPhotoDataUrl = null
        val exec = analysisExecutor
        if (exec == null || exec.isShutdown) return
        exec.execute {
            resetPadSession()
            lastFaceSeenAtMs = 0L
            lastProcessedAtMs = 0L
            lastPostedStatusMessage = null
            lastPostedStatusProgress = Float.NaN
            lastPostedStatusTone = -1
            paused = false
        }
    }

    private fun isFaceFullyInsideFrame(face: FaceBox, width: Int, height: Int): Boolean {
        if (width <= 0 || height <= 0 || face.width <= 0 || face.height <= 0) return false
        val cx = width / 2f
        val cy = height / 2f
        val radius = min(width, height) * 0.46f
        val radiusSq = radius * radius
        val left = face.x.toFloat()
        val top = face.y.toFloat()
        val right = (face.x + face.width).toFloat()
        val bottom = (face.y + face.height).toFloat()
        return pointInsideCircle(left, top, cx, cy, radiusSq) &&
            pointInsideCircle(right, top, cx, cy, radiusSq) &&
            pointInsideCircle(left, bottom, cx, cy, radiusSq) &&
            pointInsideCircle(right, bottom, cx, cy, radiusSq)
    }

    private fun pointInsideCircle(
        px: Float,
        py: Float,
        cx: Float,
        cy: Float,
        radiusSq: Float,
    ): Boolean {
        val dx = px - cx
        val dy = py - cy
        return dx * dx + dy * dy <= radiusSq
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
        val sampleCount = cols * rows
        val luma = qualityLumaBuffer?.takeIf { it.size >= sampleCount }
            ?: IntArray(sampleCount).also { qualityLumaBuffer = it }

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

        val meanBrightness = sum.toFloat() / sampleCount.toFloat()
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
        val pixels = jpegPixelsBuffer?.takeIf { it.size == pixelCount }
            ?: IntArray(pixelCount).also { jpegPixelsBuffer = it }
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
        if (message == lastPostedStatusMessage &&
            progress == lastPostedStatusProgress &&
            tone == lastPostedStatusTone
        ) {
            return
        }
        lastPostedStatusMessage = message
        lastPostedStatusProgress = progress
        lastPostedStatusTone = tone
        runOnUiThread {
            if (destroyed || isFinishing || isDestroyed || finishing || resultDelivered.get()) {
                return@runOnUiThread
            }
            if (!::statusText.isInitialized || !::overlayView.isInitialized) return@runOnUiThread
            if (statusText.text.toString() != message) {
                statusText.text = message
            }
            if (::subtitleText.isInitialized && subtitleText.visibility != View.GONE) {
                subtitleText.visibility = View.GONE
            }
            statusText.setTextColor(
                when (tone) {
                    TONE_SCANNING -> colorScanning
                    TONE_WARNING -> colorWarning
                    TONE_ERROR -> colorError
                    else -> colorText
                }
            )
            overlayView.setProgressColor(
                when (tone) {
                    TONE_WARNING -> colorWarning
                    TONE_ERROR -> colorError
                    else -> colorScanning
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
        paused = true
        waitingDecision = false
        stopScreenShake()
        cooldownRunnable?.let {
            mainHandler.removeCallbacks(it)
            cooldownRunnable = null
        }
        decisionTimeoutRunnable?.let {
            mainHandler.removeCallbacks(it)
            decisionTimeoutRunnable = null
        }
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
        paused = true
        stopScreenShake()
        mainHandler.removeCallbacksAndMessages(null)
        NativeFaceScanPlugin.attachScanner(null)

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
            faceDetector = null
            padDetector = null
            faceVerifier = null
        }
        // Sesi model (PAD + YuNet) sengaja dipertahankan di NativeScanRuntime
        // agar scan berikutnya tidak menunggu inisialisasi ulang ORT.
        lastPadInferMs = 0L
        packedRgbaBuffer = null
        uprightRgbaBuffer = null
        qualityLumaBuffer = null
        jpegPixelsBuffer = null
    }

    override fun onDestroy() {
        if (::frameLoadingView.isInitialized) frameLoadingView.setActive(false)
        if (::scanToast.isInitialized) scanToast.hideToast()
        if (::resultPhotoView.isInitialized) showResultPhoto(null)
        restoreBrightness()
        cleanup()
        super.onDestroy()
    }

    private fun dp(value: Int): Int {
        return (value * resources.displayMetrics.density).toInt()
    }
}
