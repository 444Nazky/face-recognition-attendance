package com.karyamas.absensi.terminal

import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

class AttendanceStateMachineTest {
    private val dayShift = ShiftRule("day", "Day", 8 * 60, 17 * 60, crossesMidnight = false, graceInMinutes = 15, graceOutMinutes = 15)
    private val nightShift = ShiftRule("night", "Night", 22 * 60, 6 * 60, crossesMidnight = true, graceInMinutes = 15, graceOutMinutes = 15)
    private val sm = AttendanceStateMachine(listOf(dayShift, nightShift), dedupeWindowMs = 60_000)
    private fun ts(iso: String) = Instant.parse(iso).toEpochMilli()

    @Test fun checkInThenCheckOutThenShiftCompleted() {
        val tIn = ts("2026-12-18T08:05:00Z")
        val d1 = sm.evaluate("EMP-1", true, tIn, emptyList())
        assertTrue(d1 is AttendanceDecision.Accepted && d1.type == "in")
        val inEvent = LocalAttendanceEvent("u1", "EMP-1", "in", (d1 as AttendanceDecision.Accepted).shiftKey, tIn)
        val d2 = sm.evaluate("EMP-1", true, ts("2026-12-18T12:00:00Z"), listOf(inEvent))
        assertTrue(d2 is AttendanceDecision.Accepted && d2.type == "out")
        val outEvent = LocalAttendanceEvent("u2", "EMP-1", "out", (d2 as AttendanceDecision.Accepted).shiftKey, ts("2026-12-18T12:00:00Z"))
        val d3 = sm.evaluate("EMP-1", true, ts("2026-12-18T13:00:00Z"), listOf(inEvent, outEvent))
        assertTrue(d3 is AttendanceDecision.ShiftCompleted)
    }

    @Test fun duplicateScanWithinDedupeWindowRejected() {
        val tIn = ts("2026-12-18T08:05:00Z")
        val inDecision = sm.evaluate("EMP-1", true, tIn, emptyList()) as AttendanceDecision.Accepted
        val inEvent = LocalAttendanceEvent("u1", "EMP-1", "in", inDecision.shiftKey, tIn)
        val dup = sm.evaluate("EMP-1", true, tIn + 30_000, listOf(inEvent))
        assertTrue(dup is AttendanceDecision.Duplicate)
    }

    @Test fun checkInAfterGraceRejected() {
        val d = sm.evaluate("EMP-1", true, ts("2026-12-18T08:20:01Z"), emptyList())
        assertTrue(d is AttendanceDecision.OutsideSchedule)
    }

    @Test fun checkOutAfterGraceRejected() {
        val tIn = ts("2026-12-18T08:05:00Z")
        val inDecision = sm.evaluate("EMP-1", true, tIn, emptyList()) as AttendanceDecision.Accepted
        val inEvent = LocalAttendanceEvent("u1", "EMP-1", "in", inDecision.shiftKey, tIn)
        val d = sm.evaluate("EMP-1", true, ts("2026-12-18T17:16:00Z"), listOf(inEvent))
        assertTrue(d is AttendanceDecision.OutsideSchedule)
    }

    @Test fun overnightShiftCheckInOutSpansMidnight() {
        val tIn = ts("2026-12-18T22:05:00Z")
        val inDecision = sm.evaluate("EMP-2", true, tIn, emptyList()) as AttendanceDecision.Accepted
        assertEquals("in", inDecision.type)
        val inEvent = LocalAttendanceEvent("u1", "EMP-2", "in", inDecision.shiftKey, tIn)
        val dOut = sm.evaluate("EMP-2", true, ts("2026-12-19T06:05:00Z"), listOf(inEvent))
        assertTrue(dOut is AttendanceDecision.Accepted && dOut.type == "out")
        val outEvent = LocalAttendanceEvent("u2", "EMP-2", "out", (dOut as AttendanceDecision.Accepted).shiftKey, ts("2026-12-19T06:05:00Z"))
        val repeated = sm.evaluate("EMP-2", true, ts("2026-12-19T06:10:00Z"), listOf(inEvent, outEvent))
        assertTrue(repeated is AttendanceDecision.ShiftCompleted)
        val tooLate = sm.evaluate("EMP-2", true, ts("2026-12-19T06:21:00Z"), listOf(inEvent, outEvent))
        assertTrue(tooLate is AttendanceDecision.OutsideSchedule)
    }

    @Test fun unknownOrInactiveEmployeeRejected() {
        val t = ts("2026-12-18T08:05:00Z")
        assertTrue(sm.evaluate("NOPE", false, t, emptyList()) is AttendanceDecision.UnknownEmployee)
        assertTrue(sm.evaluate("EMP-1", false, t, emptyList()) is AttendanceDecision.UnknownEmployee)
        assertTrue(sm.evaluate(null, true, t, emptyList()) is AttendanceDecision.UnknownEmployee)
    }
}
