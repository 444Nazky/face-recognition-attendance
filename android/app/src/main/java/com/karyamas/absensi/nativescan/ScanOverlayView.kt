package com.karyamas.absensi.nativescan

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.util.AttributeSet
import android.view.View
import android.view.animation.DecelerateInterpolator
import kotlin.math.min

/**
 * Ring progres 360° di sekeliling preview kamera.
 * Track abu-abu + arc biru (#2563EB) yang dianimasikan halus sesuai progress 0..100.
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
    private val animatorInterpolator = DecelerateInterpolator()
    private var displayedProgress = 0f
    private var targetProgress = 0f
    private var animator: ValueAnimator? = null

    fun setProgress(progress: Float) {
        val clamped = progress.coerceIn(0f, 100f)
        if (clamped == targetProgress) return
        targetProgress = clamped
        animator?.cancel()
        animator = null

        if (!isAttachedToWindow) {
            displayedProgress = clamped
            invalidate()
            return
        }

        animator = ValueAnimator.ofFloat(displayedProgress, clamped).apply {
            duration = 220L
            interpolator = animatorInterpolator
            addUpdateListener { animation ->
                displayedProgress = animation.animatedValue as Float
                invalidate()
            }
            start()
        }
    }

    fun getProgress(): Float = targetProgress

    override fun onDetachedFromWindow() {
        animator?.cancel()
        animator = null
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

        if (displayedProgress <= 0.05f) return
        if (displayedProgress >= 99.95f) {
            canvas.drawCircle(centerX, centerY, radius, arcPaint)
            return
        }

        ringRect.set(centerX - radius, centerY - radius, centerX + radius, centerY + radius)
        val sweepAngle = 360f * (displayedProgress / 100f)
        canvas.drawArc(ringRect, -90f, sweepAngle, false, arcPaint)
    }
}
