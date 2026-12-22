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
 * Ring progres 360° di sekeliling preview kamera.
 * Track abu-abu + arc biru (#2563EB). Progres digambar per langkah diskrit
 * (Handler+invalidate), bukan ValueAnimator, agar tetap berjalan walau
 * skala animasi sistem dimatikan.
 */
class ScanOverlayView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0,
) : View(context, attrs, defStyleAttr) {

    private val density = resources.displayMetrics.density
    private val strokeWidth = 6f * density
    private val ringInset = 6f * density
    private val trackColor = Color.parseColor("#E2E8F0")
    private val progressColor = Color.parseColor("#2563EB")

    private val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = this@ScanOverlayView.strokeWidth
        strokeCap = Paint.Cap.ROUND
        color = trackColor
    }

    private val arcPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = this@ScanOverlayView.strokeWidth
        strokeCap = Paint.Cap.ROUND
        color = progressColor
    }

    private val ringRect = RectF()
    private val handler = Handler(Looper.getMainLooper())
    private var displayedProgress = 0f
    private var targetProgress = 0f
    private var indeterminate = false
    private var rotationAngle = 0f

    private val stepRunnable = object : Runnable {
        override fun run() {
            if (displayedProgress == targetProgress) return
            val delta = targetProgress - displayedProgress
            displayedProgress += if (delta > 0f) min(STEP, delta) else maxOf(-STEP, delta)
            invalidate()
            if (displayedProgress != targetProgress) {
                handler.postDelayed(this, STEP_INTERVAL_MS)
            }
        }
    }

    private val indeterminateRunnable = object : Runnable {
        override fun run() {
            if (!indeterminate) return
            rotationAngle = (rotationAngle + INDETERMINATE_STEP_DEG) % 360f
            invalidate()
            handler.postDelayed(this, INDETERMINATE_INTERVAL_MS)
        }
    }

    fun setProgress(progress: Float) {
        val clamped = progress.coerceIn(0f, 100f)
        if (clamped == targetProgress) return
        targetProgress = clamped
        handler.removeCallbacks(stepRunnable)
        if (indeterminate || displayedProgress == targetProgress) {
            invalidate()
            return
        }
        handler.post(stepRunnable)
    }

    fun resetProgress() {
        handler.removeCallbacks(stepRunnable)
        displayedProgress = 0f
        targetProgress = 0f
        invalidate()
    }

    fun setIndeterminate(enabled: Boolean) {
        if (indeterminate == enabled) return
        indeterminate = enabled
        handler.removeCallbacks(stepRunnable)
        handler.removeCallbacks(indeterminateRunnable)
        if (enabled) {
            rotationAngle = 0f
            handler.post(indeterminateRunnable)
        } else {
            handler.post(stepRunnable)
        }
        invalidate()
    }

    fun setProgressColor(color: Int) {
        if (arcPaint.color == color) return
        arcPaint.color = color
        invalidate()
    }

    fun getProgress(): Float = targetProgress

    override fun onDetachedFromWindow() {
        handler.removeCallbacks(stepRunnable)
        handler.removeCallbacks(indeterminateRunnable)
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val viewWidth = width.toFloat()
        val viewHeight = height.toFloat()
        if (viewWidth <= 0f || viewHeight <= 0f) return

        val centerX = viewWidth / 2f
        val centerY = viewHeight / 2f
        val radius = min(viewWidth, viewHeight) / 2f - ringInset - strokeWidth / 2f
        if (radius <= 0f) return

        canvas.drawCircle(centerX, centerY, radius, trackPaint)

        if (indeterminate) {
            ringRect.set(centerX - radius, centerY - radius, centerX + radius, centerY + radius)
            canvas.drawArc(ringRect, rotationAngle, INDETERMINATE_SWEEP_DEG, false, arcPaint)
            return
        }

        if (displayedProgress <= 0.05f) return
        if (displayedProgress >= 99.95f) {
            canvas.drawCircle(centerX, centerY, radius, arcPaint)
            return
        }

        ringRect.set(centerX - radius, centerY - radius, centerX + radius, centerY + radius)
        val sweepAngle = 360f * (displayedProgress / 100f)
        canvas.drawArc(ringRect, -90f, sweepAngle, false, arcPaint)
    }

    private companion object {
        const val STEP = 1f
        const val STEP_INTERVAL_MS = 16L
        const val INDETERMINATE_STEP_DEG = 6f
        const val INDETERMINATE_SWEEP_DEG = 90f
        const val INDETERMINATE_INTERVAL_MS = 24L
    }
}
