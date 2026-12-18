package com.karyamas.absensi.terminal

import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

private class FakeStore : LocalAttendanceStore {
    val config = HashMap<String, String>()
    val activeEmployees = HashSet<String>()
    val events = ArrayList<LocalAttendanceEvent>()
    var deletedTemplates = 0
    var ttlExpiredCalls = 0
    var revalidationCalls = 0
    var revocationCalls = 0
    override fun getConfig(key: String, default: String): String = config[key] ?: default
    override fun setConfig(key: String, value: String) { config[key] = value }
    override fun employeeActive(employeeId: String): Boolean = activeEmployees.contains(employeeId)
    override fun insertAttendanceEvent(event: LocalAttendanceEvent, batchUuid: String): Boolean {
        if (events.any { it.eventUuid == event.eventUuid }) return false
        events.add(event.copy(batchUuid = batchUuid))
        return true
    }
    override fun listEvents(): List<LocalAttendanceEvent> = events.toList()
    override fun pendingEvents(): List<LocalAttendanceEvent> = events.filter { it.syncStatus == "pending" }
    override fun markOfflineTtlExpired(nowMs: Long) { ttlExpiredCalls++; config["gate_mode"] = TerminalMode.EXPIRED_LOCKED.name }
    override fun applyServerRevalidation(serverVerifiedAtMs: Long, ttlHours: Double) { revalidationCalls++; config["gate_mode"] = TerminalMode.ACTIVE.name; config["last_server_verified_at_ms"] = serverVerifiedAtMs.toString(); config["offline_ttl_hours"] = ttlHours.toString() }
    override fun applyVerifiedDeviceRevocation(nowMs: Long) { revocationCalls++; config["gate_mode"] = TerminalMode.REVOKED_LOCKED.name; deletedTemplates++ }
    override fun markEventAcked(eventUuid: String, serverStatus: String) {
        val idx = events.indexOfFirst { it.eventUuid == eventUuid }
        if (idx >= 0) events[idx] = events[idx].copy(syncStatus = "synced", provisional = false)
    }
    override fun markBatchFailed(batchUuid: String, error: String) { config["last_error"] = error }
}

class OfflineTtlAndServiceTest {
    private val shift = ShiftRule("day", "Day", 8 * 60, 17 * 60, false, 15, 15)
    private val sm = AttendanceStateMachine(listOf(shift))
    private val policy = OfflineTtlPolicy(defaultTtlHours = 72.0)
    private fun ts(iso: String) = Instant.parse(iso).toEpochMilli()
    private val t800 = ts("2026-12-18T08:00:00Z")

    @Test fun defaultTtlIs72ButConfigurable() {
        val verification = t800
        val inside = policy.evaluate(verification, 72.0, verification + 71 * 3_600_000L)
        assertFalse(inside.expired)
        val outside = policy.evaluate(verification, 72.0, verification + 73 * 3_600_000L)
        assertTrue(outside.expired)
        val custom = policy.evaluate(verification, 12.0, verification + 13 * 3_600_000L)
        assertTrue(custom.expired)
    }

    @Test fun expiredTtlBlocksNewScanButPreservesPendingEventsAndKeys() {
        val store = FakeStore().apply {
            activeEmployees.add("EMP-1")
            events.add(LocalAttendanceEvent("pending-1", "EMP-1", "in", "day:2026-12-17", t800 - 86_400_000L, true, "pending", "batch-1"))
            config["last_server_verified_at_ms"] = t800.toString()
            config["offline_ttl_hours"] = "72"
        }
        val service = TerminalAttendanceService(store, sm, policy, clock = { t800 + 73 * 3_600_000L }, uuidProvider = { "new-uuid" })
        val result = service.recordScan("EMP-1", t800 + 73 * 3_600_000L)
        assertTrue(result is ScanResult.Blocked)
        assertTrue((result as ScanResult.Blocked).reason.contains("offline"))
        assertEquals(1, store.events.size)
        assertEquals("pending-1", store.events[0].eventUuid)
        assertEquals("pending", store.events[0].syncStatus)
        assertEquals(0, store.deletedTemplates)
        assertEquals(0, store.revocationCalls)
        assertFalse(service.canDeleteEncryptionKeys())
        assertFalse(policy.mayDeleteEncryptionKeys(service.gateState()))
    }

    @Test fun revalidationRestoresNormalAttendance() {
        val store = FakeStore().apply { activeEmployees.add("EMP-1"); config["last_server_verified_at_ms"] = t800.toString() }
        var now = t800 + 80 * 3_600_000L
        val uuids = ArrayDeque(listOf("u1", "b1", "u2", "b2"))
        val service = TerminalAttendanceService(store, sm, policy, clock = { now }, uuidProvider = { uuids.removeFirst() })
        assertTrue(service.recordScan("EMP-1", t800 + 8 * 60_000L) is ScanResult.Blocked)
        service.onServerVerified(t800 + 80 * 3_600_000L, 72.0)
        now = t800 + 8 * 60_000L
        val decided = service.recordScan("EMP-1", t800 + 8 * 60_000L)
        assertTrue(decided is ScanResult.Recorded)
        assertEquals(1, store.events.size)
        assertEquals(1, store.revalidationCalls)
    }

    @Test fun verifiedRevocationIsSeparateFromTtlAndPreservesPendingEvents() {
        val store = FakeStore().apply {
            activeEmployees.add("EMP-1")
            events.add(LocalAttendanceEvent("pending-1", "EMP-1", "in", "day:2026-12-17", t800, true, "pending", "b1"))
            config["last_server_verified_at_ms"] = t800.toString()
        }
        val service = TerminalAttendanceService(store, sm, policy, clock = { t800 })
        service.onVerifiedDeviceRevocation()
        assertEquals(1, store.revocationCalls)
        assertEquals(0, store.ttlExpiredCalls)
        assertEquals(1, store.events.size)
        assertEquals("pending", store.events[0].syncStatus)
        val scan = service.recordScan("EMP-1", t800 + 8 * 60_000L)
        assertTrue(scan is ScanResult.Blocked && scan.reason == "device_revoked")
        assertFalse(service.canDeleteEncryptionKeys())
    }

    @Test fun duplicateScanDoesNotInsertSecondEvent() {
        val store = FakeStore().apply { activeEmployees.add("EMP-1"); config["last_server_verified_at_ms"] = t800.toString() }
        val uuids = ArrayDeque(listOf("u1", "b1", "u2", "b2"))
        val service = TerminalAttendanceService(store, sm, policy, clock = { t800 }, uuidProvider = { uuids.removeFirst() })
        assertTrue(service.recordScan("EMP-1", t800 + 8 * 60_000L) is ScanResult.Recorded)
        val dup = service.recordScan("EMP-1", t800 + 8 * 60_000L + 20_000)
        assertTrue(dup is ScanResult.Duplicate)
        assertEquals(1, store.events.size)
    }
}
