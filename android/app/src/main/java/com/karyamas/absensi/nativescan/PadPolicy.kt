package com.karyamas.absensi.nativescan

enum class PadVerdict { COLLECT, REAL, SPOOF, INCONCLUSIVE, ERROR }

object PadPolicy {
    const val WINDOW_MS = 2000L
    const val REAL_MEAN_MIN = 0.70
    const val SPOOF_MEAN_MAX = 0.40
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
        val mean = sorted.sumOf { it.toDouble() } / sorted.size
        val realMean = if (sorted.size >= 3) {
            sorted.drop(1).sumOf { it.toDouble() } / (sorted.size - 1)
        } else {
            mean
        }

        if (realMean >= REAL_MEAN_MIN) return PadVerdict.REAL
        if (mean <= SPOOF_MEAN_MAX) return PadVerdict.SPOOF
        return PadVerdict.INCONCLUSIVE
    }
}
