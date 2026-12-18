package com.karyamas.absensi.terminal

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset

data class ShiftRule(
    val id: String,
    val name: String,
    val startMinuteOfDay: Int,
    val endMinuteOfDay: Int,
    val crossesMidnight: Boolean = endMinuteOfDay <= startMinuteOfDay,
    val graceInMinutes: Int = 15,
    val graceOutMinutes: Int = 15,
)

data class LocalAttendanceEvent(
    val eventUuid: String,
    val employeeId: String,
    val type: String,
    val shiftKey: String,
    val eventAtMs: Long,
    val provisional: Boolean = true,
    val syncStatus: String = "pending",
    val batchUuid: String = "",
)

sealed class AttendanceDecision {
    data class Accepted(val type: String, val shiftKey: String, val provisional: Boolean = true) : AttendanceDecision()
    data class Duplicate(val reason: String) : AttendanceDecision()
    data class OutsideSchedule(val reason: String) : AttendanceDecision()
    data class ShiftCompleted(val reason: String) : AttendanceDecision()
    data class UnknownEmployee(val reason: String) : AttendanceDecision()
}

class AttendanceStateMachine(
    private val shifts: List<ShiftRule>,
    private val dedupeWindowMs: Long = 60_000L,
) {
    fun evaluate(
        employeeId: String?,
        employeeActive: Boolean,
        eventAtMs: Long,
        existingEvents: List<LocalAttendanceEvent>,
    ): AttendanceDecision {
        if (employeeId.isNullOrBlank() || !employeeActive) {
            return AttendanceDecision.UnknownEmployee("Karyawan tidak dikenal atau tidak aktif")
        }
        val occurrence = findOccurrence(eventAtMs)
            ?: return AttendanceDecision.OutsideSchedule("Di luar jendela jadwal dan grace period")
        val mine = existingEvents
            .filter { it.employeeId == employeeId && it.shiftKey == occurrence.shiftKey }
            .sortedBy { it.eventAtMs }
        val last = mine.lastOrNull()
        if (last != null && last.type == "out") {
            return AttendanceDecision.ShiftCompleted("Shift ${occurrence.rule.id} sudah selesai (check-out tercatat)")
        }
        if (last == null) {
            val minIn = occurrence.startMs - 15 * 60_000L
            val maxIn = occurrence.startMs + occurrence.rule.graceInMinutes * 60_000L
            if (eventAtMs > maxIn) {
                return AttendanceDecision.OutsideSchedule("Check-in melewati grace period ${occurrence.rule.graceInMinutes} menit")
            }
            if (eventAtMs < minIn) return AttendanceDecision.OutsideSchedule("Belum masuk jendela check-in")
            return AttendanceDecision.Accepted("in", occurrence.shiftKey)
        }
        // Last event is "in"; next valid action is "out".
        if (eventAtMs - last.eventAtMs <= dedupeWindowMs) {
            return AttendanceDecision.Duplicate("Scan berulang dalam jendela dedupe")
        }
        if (eventAtMs < last.eventAtMs) return AttendanceDecision.Duplicate("Timestamp scan lebih awal dari event terakhir")
        val maxOut = occurrence.endMs + occurrence.rule.graceOutMinutes * 60_000L
        if (eventAtMs > maxOut) return AttendanceDecision.OutsideSchedule("Check-out melewati grace period pulang")
        return AttendanceDecision.Accepted("out", occurrence.shiftKey)
    }

    data class Occurrence(val rule: ShiftRule, val date: LocalDate, val shiftKey: String, val startMs: Long, val endMs: Long)

    private fun findOccurrence(eventAtMs: Long): Occurrence? {
        val instant = Instant.ofEpochMilli(eventAtMs)
        val baseDate = instant.atZone(ZoneOffset.UTC).toLocalDate()
        val candidates = listOf(baseDate.minusDays(1), baseDate, baseDate.plusDays(1))
        for (rule in shifts) {
            for (date in candidates) {
                val start = date.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli() + rule.startMinuteOfDay * 60_000L
                val endDate = if (rule.crossesMidnight) date.plusDays(1) else date
                val end = endDate.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli() + rule.endMinuteOfDay * 60_000L
                val graceStart = start - 15 * 60_000L
                val graceEnd = end + rule.graceOutMinutes * 60_000L
                if (eventAtMs in graceStart..graceEnd) {
                    return Occurrence(rule, date, "${rule.id}:$date", start, end)
                }
            }
        }
        return null
    }
}
