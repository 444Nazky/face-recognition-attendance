package com.karyamas.absensi.nativescan

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.AttributeSet
import android.view.Gravity
import android.view.View
import android.view.ViewOutlineProvider
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.ceil

/**
 * Notifikasi bawah (toast) hasil scan native, mengikuti desain `.scan-toast`
 * versi web/polosan: kartu gelap membulat dengan ikon status, judul, subjudul,
 * jam, serta bar loading mundur menuju absen berikutnya.
 */
class ScanToastView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0,
) : LinearLayout(context, attrs, defStyleAttr) {

    private val density = resources.displayMetrics.density
    private val handler = Handler(Looper.getMainLooper())

    private val iconView: TextView
    private val titleView: TextView
    private val subtitleView: TextView
    private val countdownView: TextView
    private val timeView: TextView
    private val barView: CountdownBarView

    private var totalMs = 3000L
    private var endAtMs = 0L
    private var lastCountdownSecond = -1
    private var successStyle = true

    private val tick = object : Runnable {
        override fun run() {
            if (visibility != View.VISIBLE) return
            val remaining = (endAtMs - SystemClock.uptimeMillis()).coerceAtLeast(0L)
            val fraction = if (totalMs <= 0L) 0f else (remaining.toFloat() / totalMs.toFloat()).coerceIn(0f, 1f)
            barView.setFraction(fraction)
            val seconds = ceil(remaining / 1000.0).toInt().coerceAtLeast(0)
            if (seconds != lastCountdownSecond) {
                lastCountdownSecond = seconds
                updateCountdownText(seconds)
            }
            if (remaining > 0L) {
                handler.postDelayed(this, FRAME_MS)
            }
        }
    }

    init {
        orientation = VERTICAL
        visibility = View.GONE
        alpha = 0f
        elevation = dp(12).toFloat()
        outlineProvider = object : ViewOutlineProvider() {
            override fun getOutline(view: View, outline: Outline) {
                outline.setRoundRect(0, 0, view.width, view.height, dp(16).toFloat())
            }
        }
        clipToOutline = true

        val body = LinearLayout(context).apply {
            orientation = HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(14), dp(12), dp(14), dp(12))
        }

        iconView = TextView(context).apply {
            gravity = Gravity.CENTER
            textSize = 16f
            setTypeface(Typeface.create("sans-serif", Typeface.BOLD))
            layoutParams = LayoutParams(dp(32), dp(32))
        }
        body.addView(iconView)

        val info = LinearLayout(context).apply {
            orientation = VERTICAL
            layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply {
                leftMargin = dp(12)
            }
        }
        titleView = TextView(context).apply {
            textSize = 15f
            setTextColor(Color.WHITE)
            setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL))
            maxLines = 2
            ellipsize = android.text.TextUtils.TruncateAt.END
        }
        subtitleView = TextView(context).apply {
            textSize = 12f
            setTextColor(Color.rgb(0xCB, 0xD5, 0xE1))
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
        }
        countdownView = TextView(context).apply {
            textSize = 11f
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL))
        }
        info.addView(titleView)
        info.addView(subtitleView)
        info.addView(countdownView, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(2)
        })
        body.addView(info)

        timeView = TextView(context).apply {
            textSize = 13f
            setTypeface(Typeface.create("sans-serif", Typeface.BOLD))
            maxLines = 1
            layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
                leftMargin = dp(10)
            }
        }
        body.addView(timeView)

        addView(body, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))

        barView = CountdownBarView(context)
        addView(barView, LayoutParams(LayoutParams.MATCH_PARENT, dp(3)))
    }

    fun showSuccess(title: String, subtitle: String, time: String, durationMs: Long) {
        show(true, title, subtitle, time, durationMs)
    }

    fun showError(title: String, subtitle: String, time: String, durationMs: Long) {
        show(false, title, subtitle, time, durationMs)
    }

    fun hideToast() {
        handler.removeCallbacks(tick)
        animate().cancel()
        alpha = 0f
        translationY = 0f
        visibility = View.GONE
    }

    private fun show(
        success: Boolean,
        title: String,
        subtitle: String,
        time: String,
        durationMs: Long,
    ) {
        handler.removeCallbacks(tick)
        successStyle = success

        background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(16).toFloat()
            setColor(if (success) Color.parseColor("#F20F172A") else Color.parseColor("#F2450A0A"))
            setStroke(
                dp(1),
                if (success) Color.argb(26, 255, 255, 255) else Color.argb(64, 248, 113, 113),
            )
        }
        outlineProvider = object : ViewOutlineProvider() {
            override fun getOutline(view: View, outline: Outline) {
                outline.setRoundRect(0, 0, view.width, view.height, dp(16).toFloat())
            }
        }
        clipToOutline = true

        iconView.text = if (success) "\u2713" else "!"
        iconView.setTextColor(
            if (success) Color.parseColor("#34D399") else Color.parseColor("#F87171"),
        )
        iconView.background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(if (success) Color.argb(51, 16, 185, 129) else Color.argb(51, 239, 68, 68))
            setStroke(
                dp(1),
                if (success) Color.argb(102, 52, 211, 153) else Color.argb(102, 248, 113, 113),
            )
        }

        titleView.text = title.ifBlank { if (success) "Berhasil" else "Pemindaian gagal" }
        titleView.setTextColor(Color.WHITE)
        subtitleView.text = subtitle
        subtitleView.visibility = if (subtitle.isBlank()) View.GONE else View.VISIBLE
        timeView.text = time
        timeView.setTextColor(if (success) Color.parseColor("#34D399") else Color.WHITE)
        countdownView.setTextColor(
            if (success) Color.parseColor("#34D399") else Color.parseColor("#FCA5A5"),
        )
        barView.setColors(
            if (success) Color.parseColor("#34D399") else Color.parseColor("#F87171"),
        )

        totalMs = durationMs.coerceAtLeast(1L)
        endAtMs = SystemClock.uptimeMillis() + totalMs
        lastCountdownSecond = -1
        barView.setFraction(1f)

        visibility = View.VISIBLE
        animate().cancel()
        translationY = dp(10).toFloat()
        alpha = 0f
        animate().alpha(1f).translationY(0f).setDuration(220L).start()
        handler.post(tick)
    }

    private fun updateCountdownText(seconds: Int) {
        val prefix = if (successStyle) "Absen berikutnya" else "Coba lagi"
        countdownView.text = if (seconds > 0) "$prefix $seconds dtk" else "$prefix siap"
    }

    override fun onDetachedFromWindow() {
        handler.removeCallbacks(tick)
        super.onDetachedFromWindow()
    }

    private fun dp(value: Int): Int = (value * density).toInt()

    private companion object {
        const val FRAME_MS = 16L
    }
}

private class CountdownBarView(context: Context) : View(context) {
    private val trackPaint = Paint().apply {
        style = Paint.Style.FILL
        color = Color.argb(26, 255, 255, 255)
    }
    private val fillPaint = Paint().apply {
        style = Paint.Style.FILL
        color = Color.parseColor("#34D399")
    }
    private var fraction = 1f

    fun setColors(color: Int) {
        fillPaint.color = color
        invalidate()
    }

    fun setFraction(value: Float) {
        val clamped = value.coerceIn(0f, 1f)
        if (kotlin.math.abs(fraction - clamped) < 0.001f) return
        fraction = clamped
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), trackPaint)
        if (fraction > 0f) {
            canvas.drawRect(0f, 0f, width * fraction, height.toFloat(), fillPaint)
        }
    }
}
