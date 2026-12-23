package com.karyamas.absensi.nativescan

enum class PadVerdict { COLLECT, REAL, SPOOF, INCONCLUSIVE, ERROR }

object PadPolicy {
    const val WINDOW_MS = 2000L
    // Beri kesempatan window geser berikutnya bila wajah sempat buram/bergerak
    // sebelum menampilkan error ke pengguna.
    const val MAX_WAIT_MS = 6000L
    // Ambang keputusan akhir: wajah asli lolos bila skor real (setelah buang
    // outlier bawah + median) >=0.34, rata-rata >=0.30, median >=0.28; fake
    // hanya bila rata-rata <=0.35 dan median <=0.24. Skor ambigu tidak cukup
    // kuat disebut fake dan dianggap lolos setelah window retry habis.
    const val REAL_MEAN_MIN = 0.34
    const val REAL_FLOOR_MEAN = 0.30
    const val REAL_MEDIAN_MIN = 0.28
    const val SPOOF_MEAN_MAX = 0.35
    const val SPOOF_MEDIAN_MAX = 0.24
    const val MIN_OBSERVATIONS = 2

    /**
     * @param observations probabilitas real per observasi (0..1)
     * @param errors jumlah kegagalan inferensi
     * @param elapsedMs waktu sejak wajah pertama terdeteksi pada sesi PAD ini
     */
    fun decide(observations: List<Float>, errors: Int, elapsedMs: Long): PadVerdict {
        if (elapsedMs < WINDOW_MS) return PadVerdict.COLLECT

        val valid = observations.filter { it.isFinite() && it >= 0f && it <= 1f }
        val errorCount = if (errors > 0) errors else 0

        if (valid.size < MIN_OBSERVATIONS) {
            return if (errorCount > 0) PadVerdict.ERROR else PadVerdict.INCONCLUSIVE
        }

        val sorted = valid.sorted()
        val count = sorted.size
        val mean = sorted.sumOf { it.toDouble() } / count
        val median = if (count % 2 == 1) {
            sorted[count / 2].toDouble()
        } else {
            (sorted[count / 2 - 1] + sorted[count / 2]).toDouble() / 2.0
        }

        // Skor real tahan outlier: buang observasi terendah saat >=3 observasi,
        // lalu ambil yang lebih tinggi antara rata-rata terpangkas dan median.
        val realScore = if (count < 3) {
            if (sorted.first() >= 0.5) mean else 0.0
        } else {
            val trimmed = sorted.drop(1).sumOf { it.toDouble() } / (count - 1)
            maxOf(trimmed, median)
        }

        if (realScore >= REAL_MEAN_MIN && mean >= REAL_FLOOR_MEAN && median >= REAL_MEDIAN_MIN) {
            return PadVerdict.REAL
        }
        if (mean <= SPOOF_MEAN_MAX && median <= SPOOF_MEDIAN_MAX) return PadVerdict.SPOOF
        return PadVerdict.INCONCLUSIVE
    }
}
