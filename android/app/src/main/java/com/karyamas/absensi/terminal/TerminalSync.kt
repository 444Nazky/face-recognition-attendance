package com.karyamas.absensi.terminal

import java.time.Instant

data class SyncAckItem(val eventUuid: String, val status: String, val reason: String = "")
data class SyncAck(
    val batchUuid: String,
    val results: List<SyncAckItem>,
    val serverTimeMs: Long? = null,
    val offlineTtlHours: Double? = null,
    val idempotentReplay: Boolean = false,
)

interface AttendanceSyncTransport {
    fun uploadAttendanceBatch(deviceId: String, batchUuid: String, events: List<LocalAttendanceEvent>): SyncAck
}

sealed class SyncOutcome {
    data class Synced(val batches: Int, val accepted: Int, val rejected: Int, val duplicate: Int) : SyncOutcome()
    data class PartialFailure(val message: String, val syncedBatches: Int) : SyncOutcome()
    data class Blocked(val reason: String) : SyncOutcome()
    object NothingToSync : SyncOutcome()
}

class TerminalSyncManager(
    private val deviceId: String,
    private val store: LocalAttendanceStore,
    private val transport: AttendanceSyncTransport,
) {
    fun syncPending(): SyncOutcome {
        val mode = runCatching { TerminalMode.valueOf(store.getConfig("gate_mode", TerminalMode.ACTIVE.name)) }.getOrDefault(TerminalMode.ACTIVE)
        if (mode == TerminalMode.REVOKED_LOCKED) return SyncOutcome.Blocked("device_revoked")
        val pending = store.pendingEvents()
        if (pending.isEmpty()) return SyncOutcome.NothingToSync
        val grouped = pending.groupBy { it.batchUuid.ifBlank { it.eventUuid } }
        var batches = 0
        var accepted = 0
        var rejected = 0
        var duplicate = 0
        for ((batchUuid, events) in grouped) {
            try {
                val ack = transport.uploadAttendanceBatch(deviceId, batchUuid, events)
                // Duplicate/replayed ack is handled idempotently: marking already-acked event is a no-op.
                val ackMap = ack.results.associateBy { it.eventUuid }
                for (ev in events) {
                    val item = ackMap[ev.eventUuid]
                    if (item == null) {
                        store.markBatchFailed(batchUuid, "missing_ack")
                        rejected += 1
                    } else {
                        store.markEventAcked(ev.eventUuid, item.status)
                        when (item.status) {
                            "accepted", "conflict_pending_review" -> accepted += 1
                            "duplicate" -> duplicate += 1
                            else -> rejected += 1
                        }
                    }
                }
                if (ack.serverTimeMs != null) {
                    val ttl = ack.offlineTtlHours ?: store.getConfig("offline_ttl_hours", "72").toDoubleOrNull() ?: 72.0
                    store.applyServerRevalidation(ack.serverTimeMs, ttl)
                }
                batches += 1
            } catch (err: Throwable) {
                store.markBatchFailed(batchUuid, err.message ?: "sync_error")
                return SyncOutcome.PartialFailure("Sync gagal: ${err.message}", batches)
            }
        }
        return SyncOutcome.Synced(batches, accepted, rejected, duplicate)
    }

    companion object {
        fun parseIsoToMillis(value: String?): Long? = try {
            if (value.isNullOrBlank()) null else Instant.parse(value).toEpochMilli()
        } catch (_: Throwable) { null }
    }
}

data class TemplatePackagePayload(
    val packageVersion: Int,
    val manifestJson: String,
    val signature: String,
    val signAlgorithm: String,
    val publicKeyPem: String = "",
    val fullSnapshot: Boolean = true,
)

/**
 * Local employee/template synchronization interface. Signature verification and
 * atomic DB apply are intentionally explicit; no unverified package may be applied.
 */
interface TemplatePackageSyncClient {
    fun fetchTemplatePackage(sinceVersion: Int): TemplatePackagePayload?
    fun verifySignature(payload: TemplatePackagePayload): Boolean
    fun applyVerifiedPackage(payload: TemplatePackagePayload): Boolean
}
