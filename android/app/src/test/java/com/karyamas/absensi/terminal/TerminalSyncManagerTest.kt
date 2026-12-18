package com.karyamas.absensi.terminal

import org.junit.Assert.*
import org.junit.Test

private class SyncFakeStore(initial: List<LocalAttendanceEvent>) : LocalAttendanceStore {
    val events = initial.toMutableList()
    val config = HashMap<String, String>()
    var revalidations = 0
    var failures = 0
    override fun getConfig(key: String, default: String): String = config[key] ?: default
    override fun setConfig(key: String, value: String) { config[key] = value }
    override fun employeeActive(employeeId: String): Boolean = true
    override fun insertAttendanceEvent(event: LocalAttendanceEvent, batchUuid: String): Boolean { events.add(event); return true }
    override fun listEvents(): List<LocalAttendanceEvent> = events.toList()
    override fun pendingEvents(): List<LocalAttendanceEvent> = events.filter { it.syncStatus == "pending" }
    override fun markOfflineTtlExpired(nowMs: Long) { config["gate_mode"] = TerminalMode.EXPIRED_LOCKED.name }
    override fun applyServerRevalidation(serverVerifiedAtMs: Long, ttlHours: Double) { revalidations++; config["gate_mode"] = TerminalMode.ACTIVE.name; config["last_server_verified_at_ms"] = serverVerifiedAtMs.toString() }
    override fun applyVerifiedDeviceRevocation(nowMs: Long) { config["gate_mode"] = TerminalMode.REVOKED_LOCKED.name }
    override fun markEventAcked(eventUuid: String, serverStatus: String) {
        val i = events.indexOfFirst { it.eventUuid == eventUuid }
        if (i >= 0) events[i] = events[i].copy(syncStatus = "synced", provisional = false)
    }
    override fun markBatchFailed(batchUuid: String, error: String) { failures++ }
}

private class FakeTransport(private val failFirst: Boolean = false) : AttendanceSyncTransport {
    val calls = ArrayList<Pair<String, List<String>>>()
    var attempts = 0
    override fun uploadAttendanceBatch(deviceId: String, batchUuid: String, events: List<LocalAttendanceEvent>): SyncAck {
        attempts++
        calls.add(batchUuid to events.map { it.eventUuid })
        if (failFirst && attempts == 1) throw IllegalStateException("network down")
        return SyncAck(batchUuid, events.map { SyncAckItem(it.eventUuid, "accepted") }, serverTimeMs = 1_800_000_000_000L, offlineTtlHours = 72.0)
    }
}

class TerminalSyncManagerTest {
    private fun pending(uuid: String, batch: String) = LocalAttendanceEvent(uuid, "EMP-1", "in", "day:2026-12-18", 1_800_000_000_000L, true, "pending", batch)

    @Test fun groupsByBatchAndMarksSyncedAndRevalidates() {
        val store = SyncFakeStore(listOf(pending("e1", "b1"), pending("e2", "b1"), pending("e3", "b2")))
        val transport = FakeTransport()
        val outcome = TerminalSyncManager("dev-1", store, transport).syncPending()
        assertTrue(outcome is SyncOutcome.Synced)
        assertEquals(2, transport.calls.size)
        assertEquals(listOf("e1", "e2"), transport.calls[0].second)
        assertTrue(store.events.all { it.syncStatus == "synced" })
        assertEquals(2, store.revalidations)
        assertEquals("ACTIVE", store.config["gate_mode"])
    }

    @Test fun failureKeepsPendingAndRetryUsesSameBatchId() {
        val store = SyncFakeStore(listOf(pending("e1", "b1")))
        val transport = FakeTransport(failFirst = true)
        val manager = TerminalSyncManager("dev-1", store, transport)
        val first = manager.syncPending()
        assertTrue(first is SyncOutcome.PartialFailure)
        assertEquals("pending", store.events[0].syncStatus)
        assertEquals(1, store.failures)
        val second = manager.syncPending()
        assertTrue(second is SyncOutcome.Synced)
        assertEquals("b1", transport.calls[0].first)
        assertEquals("b1", transport.calls[1].first)
        assertEquals("synced", store.events[0].syncStatus)
    }

    @Test fun ttlExpiredAllowsSafeSyncRecoveryButRevokedBlocksSync() {
        val expired = SyncFakeStore(listOf(pending("e1", "b1"))).apply { config["gate_mode"] = TerminalMode.EXPIRED_LOCKED.name }
        val outcome = TerminalSyncManager("dev-1", expired, FakeTransport()).syncPending()
        assertTrue(outcome is SyncOutcome.Synced)
        assertEquals("ACTIVE", expired.config["gate_mode"])
        val revoked = SyncFakeStore(listOf(pending("e1", "b1"))).apply { config["gate_mode"] = TerminalMode.REVOKED_LOCKED.name }
        val blocked = TerminalSyncManager("dev-1", revoked, FakeTransport()).syncPending()
        assertTrue(blocked is SyncOutcome.Blocked)
    }

    @Test fun nothingToSync() {
        assertTrue(TerminalSyncManager("d", SyncFakeStore(emptyList()), FakeTransport()).syncPending() is SyncOutcome.NothingToSync)
    }
}
