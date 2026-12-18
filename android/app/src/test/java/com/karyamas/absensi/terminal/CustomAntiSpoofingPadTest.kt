package com.karyamas.absensi.terminal.biometric

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CustomAntiSpoofingPadTest {
    @Test fun classOrderIndexZeroIsReal() {
        // Verified class ordering: softmax index 0 = REAL, index 1 = FAKE.
        assertEquals(0.880797, CustomPadMath.realProbability(floatArrayOf(2f, 0f))!!, 1e-5)
        assertEquals(0.119203, CustomPadMath.realProbability(floatArrayOf(0f, 2f))!!, 1e-5)
        assertEquals(0.9999, CustomPadMath.realProbability(floatArrayOf(10f, -10f))!!, 1e-3)
    }

    @Test fun invalidOrMalformedLogitsReturnNullNotFake() {
        assertNull(CustomPadMath.realProbability(null))
        assertNull(CustomPadMath.realProbability(floatArrayOf(1f)))
        assertNull(CustomPadMath.realProbability(floatArrayOf(1f, 2f, 3f)))
        assertNull(CustomPadMath.realProbability(floatArrayOf(Float.NaN, 0f)))
        assertNull(CustomPadMath.realProbability(floatArrayOf(Float.POSITIVE_INFINITY, 0f)))
    }

    @Test fun cropRectMatchesUpstreamGeometry() {
        val box = DetectionBox(50f, 40f, 100f, 80f)
        val rect = CustomPadMath.faceCropRect(box, 1.5f)
        assertEquals(25, rect.x)
        assertEquals(5, rect.y)
        assertEquals(150, rect.size)

        val second = CustomPadMath.faceCropRect(DetectionBox(100f, 50f, 40f, 60f), 1.3f)
        assertEquals(81, second.x)
        assertEquals(41, second.y)
        assertEquals(78, second.size)
    }

    @Test fun averageUsesOnlyValidProbabilities() {
        assertEquals(0.75, CustomPadMath.average(listOf(0.5, 1.0, Double.NaN, -0.1, 1.2))!!, 1e-6)
        assertNull(CustomPadMath.average(listOf(Double.NaN, -1.0)))
    }
}
