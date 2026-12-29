package com.karyamas.absensi.nativescan

enum class PadVerdict { COLLECT, REAL, SPOOF, INCONCLUSIVE, ERROR }

object PadPolicy {
    const val WINDOW_MS = 2000L
    // Beri kesempatan window geser berikutnya bila wajah sempat buram/bergerak
    // sebelum menampilkan error ke pengguna.
    const val MAX_WAIT_MS = 6000L
    // Ambang keputusan akhir: wajah asli lolos bila skor real (setelah buang
    // outlier bawah + median) >=0.46, rata-rata >=0.40, median >=0.28, dan
    // crop lebar (skala 3.5) tidak didominasi fake (median >=0.35). Fake bila
    // rata-rata <=0.35 & median <=0.28 atau crop lebar median <=0.25.
    // Model v2 (retrained Ubuntu) memisahkan live >=0.976 dan spoof <=0.001.
    const val REAL_MEAN_MIN = 0.46
    const val REAL_FLOOR_MEAN = 0.40
    const val REAL_MEDIAN_MIN = 0.28
    const val SPOOF_MEAN_MAX = 0.35
    const val SPOOF_MEDIAN_MAX = 0.28
    const val WIDE_REAL_MEDIAN_MIN = 0.35
    const val WIDE_SPOOF_MEDIAN_MAX = 0.25
    const val MIN_OBSERVATIONS = 2

    /**
     * @param observations probabilitas real per observasi (0..1), gabungan 3 skala
     * @param errors jumlah kegagalan inferensi
     * @param elapsedMs waktu sejak wajah pertama terdeteksi pada sesi PAD ini
     * @param wideObservations probabilitas real pada skala crop lebar (1.9)
     */
    fun decide(
        observations: List<Float>,
        errors: Int,
        elapsedMs: Long,
        wideObservations: List<Float> = emptyList(),
    ): PadVerdict {
        if (elapsedMs < WINDOW_MS) return PadVerdict.COLLECT

        val valid = observations.filter { it.isFinite() && it >= 0f && it <= 1f }
        val errorCount = if (errors > 0) errors else 0

        if (valid.size < MIN_OBSERVATIONS) {
            return if (errorCount > 0) PadVerdict.ERROR else PadVerdict.INCONCLUSIVE
        }

        val sorted = valid.sorted().map { it.toDouble() }
        val count = sorted.size
        val mean = sorted.sum() / count
        val median = medianOf(sorted)

        // Skor real tahan outlier: buang observasi terendah saat >=3 observasi,
        // lalu ambil yang lebih tinggi antara rata-rata terpangkas dan median.
        val realScore = if (count < 3) {
            if (sorted.first() >= 0.5) mean else 0.0
        } else {
            val trimmed = sorted.drop(1).sum() / (count - 1)
            maxOf(trimmed, median)
        }

        val wideValid = wideObservations
            .filter { it.isFinite() && it >= 0f && it <= 1f }
            .map { it.toDouble() }
            .sorted()
        val wideMedian = wideValid.takeIf { it.isNotEmpty() }?.let { medianOf(it) }

        if (wideMedian != null && wideMedian <= WIDE_SPOOF_MEDIAN_MAX) {
            return PadVerdict.SPOOF
        }
        if (realScore >= REAL_MEAN_MIN &&
            mean >= REAL_FLOOR_MEAN &&
            median >= REAL_MEDIAN_MIN &&
            (wideMedian == null || wideMedian >= WIDE_REAL_MEDIAN_MIN)
        ) {
            return PadVerdict.REAL
        }
        if (mean <= SPOOF_MEAN_MAX && median <= SPOOF_MEDIAN_MAX) return PadVerdict.SPOOF
        return PadVerdict.INCONCLUSIVE
    }

    private fun medianOf(sorted: List<Double>): Double {
        val count = sorted.size
        return if (count % 2 == 1) {
            sorted[count / 2]
        } else {
            (sorted[count / 2 - 1] + sorted[count / 2]) / 2.0
        }
    }
}
