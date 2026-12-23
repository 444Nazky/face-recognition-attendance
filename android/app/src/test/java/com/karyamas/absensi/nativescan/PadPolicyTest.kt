package com.karyamas.absensi.nativescan

import org.junit.Assert.*
import org.junit.Test

class PadPolicyTest {
    private val w = PadPolicy.WINDOW_MS

    @Test fun lessThanWindowAlwaysCollect() {
        assertEquals(PadVerdict.COLLECT, PadPolicy.decide(emptyList(), 0, 0L))
        assertEquals(PadVerdict.COLLECT, PadPolicy.decide(listOf(0.2f, 0.2f, 0.2f), 0, w - 1L))
        assertEquals(PadVerdict.COLLECT, PadPolicy.decide(listOf(0.95f, 0.9f, 0.9f), 5, 1999L))
        assertEquals(PadVerdict.COLLECT, PadPolicy.decide(listOf(Float.NaN, 2.0f), 3, 0L))
    }

    @Test fun highObservationsAreReal() {
        assertEquals(PadVerdict.REAL, PadPolicy.decide(listOf(0.9f, 0.85f, 0.92f), 0, w))
        assertEquals(PadVerdict.REAL, PadPolicy.decide(listOf(0.8f, 0.8f), 0, w))
        assertEquals(PadVerdict.REAL, PadPolicy.decide(listOf(0.75f, 0.75f, 0.75f), 0, w + 500L))
    }

    @Test fun realDropsLowestObservationWhenAtLeastThree() {
        assertEquals(PadVerdict.REAL, PadPolicy.decide(listOf(0.95f, 0.2f, 0.9f), 0, w))
        assertEquals(PadVerdict.REAL, PadPolicy.decide(listOf(0.2f, 0.9f, 0.95f), 0, w))
        assertEquals(PadVerdict.REAL, PadPolicy.decide(listOf(0.9f, 0.95f, 0.2f, 0.9f), 0, w))
    }

    @Test fun twoObservationsCannotDropLowest() {
        assertEquals(PadVerdict.INCONCLUSIVE, PadPolicy.decide(listOf(0.95f, 0.2f), 0, w))
    }

    @Test fun lowObservationsAreSpoof() {
        assertEquals(PadVerdict.SPOOF, PadPolicy.decide(listOf(0.15f, 0.18f, 0.2f), 0, w))
        assertEquals(PadVerdict.SPOOF, PadPolicy.decide(listOf(0.1f, 0.15f, 0.2f, 0.9f), 0, w))
        assertEquals(PadVerdict.SPOOF, PadPolicy.decide(listOf(0.2f, 0.2f), 0, w))
    }

    @Test fun mixedLowMedianIsRetriedInsteadOfSpoof() {
        assertEquals(PadVerdict.INCONCLUSIVE, PadPolicy.decide(listOf(0.2f, 0.3f, 0.4f), 0, w))
    }

    @Test fun midObservationsAreMostlyRealOrInconclusive() {
        assertEquals(PadVerdict.REAL, PadPolicy.decide(listOf(0.55f, 0.5f, 0.45f), 0, w))
        assertEquals(PadVerdict.REAL, PadPolicy.decide(listOf(0.65f, 0.62f, 0.6f), 0, w))
        assertEquals(PadVerdict.INCONCLUSIVE, PadPolicy.decide(listOf(0.45f, 0.42f, 0.38f), 0, w))
    }

    @Test fun wideScaleGatesRealAndCatchesScreenPhoto() {
        assertEquals(PadVerdict.REAL, PadPolicy.decide(listOf(0.9f, 0.9f, 0.9f), 0, w, listOf(0.9f, 0.9f, 0.9f)))
        assertEquals(PadVerdict.SPOOF, PadPolicy.decide(listOf(0.9f, 0.9f, 0.9f), 0, w, listOf(0.05f, 0.05f, 0.05f)))
        assertEquals(PadVerdict.SPOOF, PadPolicy.decide(listOf(0.6f, 0.5f, 0.55f), 0, w, listOf(0.1f, 0.2f, 0.15f)))
        assertEquals(PadVerdict.INCONCLUSIVE, PadPolicy.decide(listOf(0.3f, 0.29f, 0.28f), 0, w, listOf(0.9f, 0.9f, 0.9f)))
    }

    @Test fun insufficientObservations() {
        assertEquals(PadVerdict.INCONCLUSIVE, PadPolicy.decide(emptyList(), 0, w))
        assertEquals(PadVerdict.ERROR, PadPolicy.decide(emptyList(), 2, w))
        assertEquals(PadVerdict.INCONCLUSIVE, PadPolicy.decide(listOf(0.9f), 0, w))
    }

    @Test fun oneValidObservationWithErrorsIsError() {
        assertEquals(PadVerdict.ERROR, PadPolicy.decide(listOf(0.9f), 1, w))
    }

    @Test fun invalidObservationsAreIgnored() {
        assertEquals(PadVerdict.REAL, PadPolicy.decide(listOf(Float.NaN, 0.9f, 2.0f, 0.95f, 0.9f, -0.5f), 0, w))
        // NaN/out-of-range alone leave no valid observation
        assertEquals(PadVerdict.INCONCLUSIVE, PadPolicy.decide(listOf(Float.NaN, 2.0f, -0.1f), 0, w))
        assertEquals(PadVerdict.ERROR, PadPolicy.decide(listOf(Float.NaN, 2.0f, -0.1f), 1, w))
        // [0.1,0.15,0.2,0.9] with invalid entries filtered still spoofs
        assertEquals(PadVerdict.SPOOF, PadPolicy.decide(listOf(Float.NaN, 0.1f, 0.15f, 2.0f, 0.2f, 0.9f), 0, w))
        // Sparse invalid with enough real values still real
        assertEquals(PadVerdict.REAL, PadPolicy.decide(listOf(0.2f, Float.NaN, 0.95f, 0.9f), 0, w))
    }

    @Test fun boundaryValues() {
        assertEquals(PadVerdict.REAL, PadPolicy.decide(listOf(0.5f, 0.5f), 0, w))
        assertEquals(PadVerdict.SPOOF, PadPolicy.decide(listOf(0.2f, 0.2f, 0.2f), 0, w))
        assertEquals(PadVerdict.INCONCLUSIVE, PadPolicy.decide(listOf(0.34f, 0.34f, 0.34f), 0, w))
        assertEquals(PadVerdict.INCONCLUSIVE, PadPolicy.decide(listOf(0.39f, 0.39f, 0.39f), 0, w))
        assertEquals(PadVerdict.REAL, PadPolicy.decide(listOf(1.0f, 1.0f), 0, w))
        assertEquals(PadVerdict.SPOOF, PadPolicy.decide(listOf(0.0f, 0.0f), 0, w))
    }

    @Test fun constantsMatchContract() {
        assertEquals(2000L, PadPolicy.WINDOW_MS)
        assertEquals(6000L, PadPolicy.MAX_WAIT_MS)
        assertEquals(0.46, PadPolicy.REAL_MEAN_MIN.toDouble(), 0.0)
        assertEquals(0.40, PadPolicy.REAL_FLOOR_MEAN.toDouble(), 0.0)
        assertEquals(0.28, PadPolicy.REAL_MEDIAN_MIN.toDouble(), 0.0)
        assertEquals(0.35, PadPolicy.SPOOF_MEAN_MAX.toDouble(), 0.0)
        assertEquals(0.28, PadPolicy.SPOOF_MEDIAN_MAX.toDouble(), 0.0)
        assertEquals(0.35, PadPolicy.WIDE_REAL_MEDIAN_MIN.toDouble(), 0.0)
        assertEquals(0.25, PadPolicy.WIDE_SPOOF_MEDIAN_MAX.toDouble(), 0.0)
        assertEquals(2, PadPolicy.MIN_OBSERVATIONS)
    }
}
