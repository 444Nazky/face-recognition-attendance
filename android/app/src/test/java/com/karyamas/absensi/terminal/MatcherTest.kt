package com.karyamas.absensi.terminal

import com.karyamas.absensi.terminal.biometric.EmployeeTemplate
import com.karyamas.absensi.terminal.biometric.FaceMatcher1toN
import com.karyamas.absensi.terminal.biometric.IdentifyOutcome
import com.karyamas.absensi.terminal.biometric.MatcherOptions
import org.junit.Assert.*
import org.junit.Test

class MatcherTest {
    private val matcher = FaceMatcher1toN()
    private fun v(x: Float, y: Float): FloatArray = floatArrayOf(x, y, 0f, 0f)
    private fun emp(id: String, vec: FloatArray) = EmployeeTemplate(id, id, "IT", 1, "model-a", listOf(vec))

    @Test fun matchesBestEmployeeWithTop2AndMargin() {
        val out = matcher.identify(floatArrayOf(1f, 0f, 0f, 0f), listOf(emp("A", v(0.9f, 0.1f)), emp("B", v(0f, 1f))), MatcherOptions(0.8f, 0.1f))
        assertTrue(out is IdentifyOutcome.Matched)
        out as IdentifyOutcome.Matched
        assertEquals("A", out.employeeId)
        assertNotNull(out.top2)
        assertTrue(out.margin > 0.1f)
    }

    @Test fun ambiguousWhenTopTwoWithinMargin() {
        val out = matcher.identify(floatArrayOf(1f, 0f, 0f, 0f), listOf(emp("A", v(1f, 0f)), emp("B", v(0.999f, 0.001f))), MatcherOptions(0.5f, 0.1f))
        assertTrue(out is IdentifyOutcome.Ambiguous)
    }

    @Test fun unknownBelowThreshold() {
        val out = matcher.identify(floatArrayOf(1f, 0f, 0f, 0f), listOf(emp("A", v(0f, 1f))), MatcherOptions(0.9f, 0.1f))
        assertTrue(out is IdentifyOutcome.Unknown)
    }

    @Test fun usesBestEmbeddingPerEmployee() {
        val multi = EmployeeTemplate("A", "A", "IT", 1, "m", listOf(floatArrayOf(0f, 1f, 0f, 0f), floatArrayOf(1f, 0f, 0f, 0f)))
        val out = matcher.identify(floatArrayOf(1f, 0f, 0f, 0f), listOf(multi), MatcherOptions(0.9f, 0.05f))
        assertTrue(out is IdentifyOutcome.Matched)
        assertEquals("A", (out as IdentifyOutcome.Matched).employeeId)
    }

    @Test fun emptyGalleryOrZeroVectorIsUnknown() {
        assertTrue(matcher.identify(floatArrayOf(1f, 0f, 0f, 0f), emptyList()) is IdentifyOutcome.Unknown)
        assertTrue(matcher.identify(floatArrayOf(0f, 0f, 0f, 0f), listOf(emp("A", v(1f, 0f)))) is IdentifyOutcome.Unknown)
    }
}
