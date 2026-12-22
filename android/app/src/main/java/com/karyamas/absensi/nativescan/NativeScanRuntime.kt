package com.karyamas.absensi.nativescan

import android.content.Context
import android.util.Log

/**
 * Menyimpan model PAD (Rust tract) dan detektor YuNet (ORT) yang sudah dimuat
 * agar scan pertama tidak menunggu inisialisasi model di dalam Activity.
 */
object NativeScanRuntime {
    private const val TAG = "NativeScan"
    private const val PAD_MODEL_ASSET = "public/models/antispoof/AntiSpoofing_bin_1.5_128.onnx"

    private val lock = Any()

    @Volatile
    private var padHandle: Long = 0L

    @Volatile
    private var detector: FaceDetector? = null

    @Volatile
    private var prewarmStarted = false

    fun isReady(): Boolean = padHandle != 0L && detector != null

    fun padHandle(): Long = padHandle

    fun faceDetector(): FaceDetector? = detector

    /** Mulai inisialisasi di background tanpa memblokir UI aplikasi. */
    fun prewarm(context: Context) {
        if (prewarmStarted) return
        prewarmStarted = true
        val appContext = context.applicationContext
        val thread = Thread({
            val startedAt = System.currentTimeMillis()
            try {
                if (ensureReady(appContext)) {
                    Log.d(TAG, "prewarm selesai ${System.currentTimeMillis() - startedAt}ms")
                }
            } catch (t: Throwable) {
                Log.w(TAG, "prewarm gagal: ${t.message}")
            }
        }, "NativeScanPrewarm")
        thread.isDaemon = true
        thread.start()
    }

    /** Muat model bila belum siap; dapat dipanggil dari thread mana pun. */
    @Synchronized
    fun ensureReady(context: Context): Boolean {
        if (isReady()) return true
        return try {
            val appContext = context.applicationContext
            val modelBytes = appContext.assets.open(PAD_MODEL_ASSET).use { it.readBytes() }
            val handle = NativePad.nativeInit(modelBytes)
            if (handle == 0L) {
                Log.w(TAG, "nativeInit mengembalikan handle 0")
                return false
            }
            val newDetector = try {
                FaceDetector(appContext)
            } catch (t: Throwable) {
                NativePad.nativeDestroy(handle)
                throw t
            }
            padHandle = handle
            detector = newDetector
            true
        } catch (t: Throwable) {
            Log.w(TAG, "inisialisasi model gagal: ${t.message}", t)
            false
        }
    }
}
