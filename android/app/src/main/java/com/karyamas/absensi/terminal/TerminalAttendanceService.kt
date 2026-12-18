package com.karyamas.absensi.terminal

import java.util.UUID

interface LocalAttendanceStore {
    fun getConfig(key: String, default: String = ""): String
    fun setConfig(key: String, value: String)
    fun employeeActive(employeeId: String): Boolean
    fun insertAttendanceEvent(event: LocalAttendanceEvent, batchUuid: String): Boolean
    fun listEvents(): List<LocalAttendanceEvent>
    fun pendingEvents(): List<LocalAttendanceEvent>
    fun markOfflineTtlExpired(nowMs: Long = System.currentTimeMillis())
    fun applyServerRevalidation(serverVerifiedAtMs: Long, ttlHours: Double)
    fun applyVerifiedDeviceRevocation(nowMs: Long = System.currentTimeMillis())
    fun markEventAcked(eventUuid: String, serverStatus: String)
    fun markBatchFailed(batchUuid: String, error: String)
}

sealed class ScanResult {
    data class Recorded(val eventUuid: String, val employeeId: String, val type: String, val shiftKey: String, val provisional: Boolean, val batchUuid: String) : ScanResult()
    data class Blocked(val reason: String) : ScanResult()
    data class Rejected(val reason: String) : ScanResult()
    data class Duplicate(val reason: String) : ScanResult()
    data class UnknownEmployee(val reason: String) : ScanResult()
}

class TerminalAttendanceService(
    private val store: LocalAttendanceStore,
    private val stateMachine: AttendanceStateMachine,
    private val ttlPolicy: OfflineTtlPolicy = OfflineTtlPolicy(),
    private val clock: () -> Long = { System.currentTimeMillis() },
    private val uuidProvider: () -> String = { UUID.randomUUID().toString() },
) {
    fun gateState(nowMs: Long = clock()): TerminalGateState {
        val storedMode = runCatching { TerminalMode.valueOf(store.getConfig("gate_mode", TerminalMode.ACTIVE.name)) }.getOrDefault(TerminalMode.ACTIVE)
        val lastVerified = store.getConfig("last_server_verified_at_ms", "").toLongOrNull()
        val ttlHours = store.getConfig("offline_ttl_hours", "72").toDoubleOrNull() ?: 72.0
        if (storedMode == TerminalMode.REVOKED_LOCKED) {
            return TerminalGateState(TerminalMode.REVOKED_LOCKED, lastVerified, ttlHours, "device_revoked")
        }
        val eval = ttlPolicy.evaluate(lastVerified, ttlHours, nowMs)
        if (eval.expired) {
            return TerminalGateState(TerminalMode.EXPIRED_LOCKED, lastVerified, ttlHours, if (lastVerified == null) "not_server_verified" else "offline_ttl_expired")
        }
        return TerminalGateState(TerminalMode.ACTIVE, lastVerified, ttlHours, "")
    }

    fun recordScan(employeeId: String?, eventAtMs: Long = clock(), nowMs: Long = clock()): ScanResult {
        val gate = gateState(nowMs)
        if (gate.mode != TerminalMode.ACTIVE) {
            if (gate.mode == TerminalMode.EXPIRED_LOCKED) store.markOfflineTtlExpired(nowMs)
            return ScanResult.Blocked(if (gate.mode == TerminalMode.REVOKED_LOCKED) "device_revoked" else gate.reason.ifBlank { "offline_ttl_expired" })
        }
        val active = employeeId != null && store.employeeActive(employeeId)
        val decision = stateMachine.evaluate(employeeId, active, eventAtMs, store.listEvents())
        return when (decision) {
            is AttendanceDecision.Accepted -> {
                val uuid = uuidProvider()
                val batchUuid = uuidProvider()
                val event = LocalAttendanceEvent(
                    eventUuid = uuid, employeeId = employeeId!!, type = decision.type,
                    shiftKey = decision.shiftKey, eventAtMs = eventAtMs,
                    provisional = true, syncStatus = "pending", batchUuid = batchUuid,
                )
                if (store.insertAttendanceEvent(event, batchUuid)) {
                    ScanResult.Recorded(uuid, employeeId, decision.type, decision.shiftKey, true, batchUuid)
                } else ScanResult.Duplicate("Event UUID duplikat")
            }
            is AttendanceDecision.Duplicate -> ScanResult.Duplicate(decision.reason)
            is AttendanceDecision.OutsideSchedule -> ScanResult.Rejected(decision.reason)
            is AttendanceDecision.ShiftCompleted -> ScanResult.Rejected(decision.reason)
            is AttendanceDecision.UnknownEmployee -> ScanResult.UnknownEmployee(decision.reason)
        }
    }

    fun onServerVerified(serverVerifiedAtMs: Long, ttlHours: Double) {
        store.applyServerRevalidation(serverVerifiedAtMs, ttlHours)
    }

    /** Must only be called after cryptographically verified device revocation. */
    fun onVerifiedDeviceRevocation(nowMs: Long = clock()) {
        store.applyVerifiedDeviceRevocation(nowMs)
    }

    fun canDeleteEncryptionKeys(): Boolean = ttlPolicy.mayDeleteEncryptionKeys(gateState())
}
