package com.karyamas.absensi.terminal

enum class TerminalMode { ACTIVE, EXPIRED_LOCKED, REVOKED_LOCKED }

data class TerminalGateState(
    val mode: TerminalMode,
    val lastServerVerifiedAtMs: Long?,
    val offlineTtlHours: Double,
    val reason: String = "",
)

data class TtlEvaluation(
    val expired: Boolean,
    val remainingMs: Long,
    val lastServerVerifiedAtMs: Long?,
)

/**
 * Phase 2 offline TTL policy:
 * - TTL is configurable (default policy value comes from server/device config, e.g. 72h).
 * - Expiry blocks NEW identification/attendance events and requires revalidation.
 * - Expiry NEVER deletes pending attendance events or encryption keys.
 * - Revocation is a separate state transition.
 */
class OfflineTtlPolicy(
    private val defaultTtlHours: Double = 72.0,
    private val clock: () -> Long = { System.currentTimeMillis() },
) {
    fun evaluate(lastServerVerifiedAtMs: Long?, ttlHours: Double = defaultTtlHours, nowMs: Long = clock()): TtlEvaluation {
        val hours = if (ttlHours > 0.0) ttlHours else defaultTtlHours
        val ttlMs = (hours * 3_600_000.0).toLong()
        if (lastServerVerifiedAtMs == null) return TtlEvaluation(expired = true, remainingMs = 0, lastServerVerifiedAtMs = null)
        val remaining = (lastServerVerifiedAtMs + ttlMs) - nowMs
        return TtlEvaluation(expired = remaining <= 0, remainingMs = maxOf(0, remaining), lastServerVerifiedAtMs = lastServerVerifiedAtMs)
    }

    fun onTtlExpired(current: TerminalGateState, nowMs: Long = clock()): TerminalGateState =
        current.copy(mode = TerminalMode.EXPIRED_LOCKED, reason = "offline_ttl_expired_at_$nowMs")

    fun onServerRevalidation(current: TerminalGateState, serverVerifiedAtMs: Long, ttlHours: Double = defaultTtlHours): TerminalGateState =
        current.copy(
            mode = TerminalMode.ACTIVE,
            lastServerVerifiedAtMs = serverVerifiedAtMs,
            offlineTtlHours = ttlHours,
            reason = "",
        )

    fun onVerifiedRevocation(current: TerminalGateState, nowMs: Long = clock()): TerminalGateState =
        current.copy(mode = TerminalMode.REVOKED_LOCKED, reason = "device_revoked_at_$nowMs")

    fun canProcessNewAttendance(state: TerminalGateState): Boolean = state.mode == TerminalMode.ACTIVE
    fun canSyncAndRecover(state: TerminalGateState): Boolean = state.mode != TerminalMode.REVOKED_LOCKED
    fun mayDeleteEncryptionKeys(state: TerminalGateState): Boolean = false
}
