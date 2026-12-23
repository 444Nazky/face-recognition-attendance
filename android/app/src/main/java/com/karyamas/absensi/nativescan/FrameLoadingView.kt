package com.karyamas.absensi.nativescan

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import android.util.AttributeSet
import android.view.View
import kotlin.math.min

/**
 * Latar hitam polos di dalam bingkai kamera dengan spinner loading diskrit.
 * Dipakai saat identitas petugas sedang diverifikasi; tidak memakai
 * ValueAnimator agar tetap berputar walau animasi sistem dimatikan.
 */
class FrameLoadingView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0,
) : View(context, attrs, defStyleAttr) {

    private val density = resources.displayMetrics.density
    private val spinnerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 4f * density
        strokeCap = Paint.Cap.ROUND
        color = Color.WHITE
    }

    private val rect = RectF()
    private val handler = Handler(Looper.getMainLooper())
    private var angle = 0f
    private var active = false

    private val spinRunnable = object : Runnable {
        override fun run() {
            if (!active) return
            angle = (angle + STEP_DEG) % 360f
            invalidate()
            handler.postDelayed(this, STEP_INTERVAL_MS)
        }
    }

    fun setActive(enabled: Boolean) {
        if (active == enabled) return
        active = enabled
        handler.removeCallbacks(spinRunnable)
        if (enabled) {
            angle = 0f
            handler.post(spinRunnable)
        }
        invalidate()
    }

    override fun onDetachedFromWindow() {
        active = false
        handler.removeCallbacks(spinRunnable)
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        canvas.drawColor(Color.BLACK)
        if (!active) return

        val viewWidth = width.toFloat()
        val viewHeight = height.toFloat()
        if (viewWidth <= 0f || viewHeight <= 0f) return
        val centerX = viewWidth / 2f
        val centerY = viewHeight / 2f
        val radius = min(28f * density, min(viewWidth, viewHeight) / 4f)
        rect.set(centerX - radius, centerY - radius, centerX + radius, centerY + radius)
        canvas.drawArc(rect, angle, SWEEP_DEG, false, spinnerPaint)
    }

    private companion object {
        const val STEP_DEG = 12f
        const val SWEEP_DEG = 100f
        const val STEP_INTERVAL_MS = 24L
    }
}
