package com.karyamas.absensi.nativescan

import android.content.Context
import android.util.Log

/**
 * Menyimpan model PAD (ONNX Runtime) dan detektor YuNet (ORT) yang sudah dimuat
 * agar scan pertama tidak menunggu inisialisasi model di dalam Activity.
 */
object NativeScanRuntime {
    private const val TAG = "NativeScan"

    private val lock = Any()

    @Volatile
    private var padDetector: PadDetector? = null

    @Volatile
    private var detector: FaceDetector? = null

    @Volatile
    private var prewarmStarted = false

    fun isReady(): Boolean = padDetector != null && detector != null

    fun padDetector(): PadDetector? = padDetector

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

    /** Lepaskan sesi ORT yang dimiliki agar memori bisa dibebaskan. */
    @Synchronized
    fun release() {
        val oldPad = padDetector
        val oldDetector = detector
        padDetector = null
        detector = null
        runCatching { oldPad?.close() }
            .onFailure { Log.w(TAG, "gagal menutup PAD: ${it.message}") }
        runCatching { oldDetector?.close() }
            .onFailure { Log.w(TAG, "gagal menutup detektor: ${it.message}") }
    }

    /** Muat model bila belum siap; dapat dipanggil dari thread mana pun. */
    @Synchronized
    fun ensureReady(context: Context): Boolean {
        if (isReady()) return true
        return try {
            val appContext = context.applicationContext
            val newPad = try {
                PadDetector(appContext)
            } catch (t: Throwable) {
                Log.w(TAG, "inisialisasi PAD gagal: ${t.message}", t)
                return false
            }
            val newDetector = try {
                FaceDetector(appContext)
            } catch (t: Throwable) {
                runCatching { newPad.close() }
                throw t
            }
            padDetector = newPad
            detector = newDetector
            true
        } catch (t: Throwable) {
            Log.w(TAG, "inisialisasi model gagal: ${t.message}", t)
            false
        }
    }
}
