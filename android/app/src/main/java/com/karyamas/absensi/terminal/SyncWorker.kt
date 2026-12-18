package com.karyamas.absensi.terminal

import android.content.Context
import androidx.work.Worker
import androidx.work.WorkerParameters
import androidx.work.workDataOf

/**
 * WorkManager sync foundation. Requires an endpoint configured in DeviceIdentity
 * and server approval; without endpoint this exits cleanly (no fake sync).
 * Retries with WorkManager backoff on transient errors. Explicit 403 revocation
 * marks device revoked locally while preserving pending attendance.
 */
class SyncWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        val appContext = applicationContext
        val identity = DeviceIdentity(appContext)
        val endpoint = identity.endpoint()
        if (endpoint.isBlank()) {
            return Result.success(workDataOf("status" to "endpoint_not_configured"))
        }
        var db: TerminalDatabase? = null
        return try {
            val passphrase = SecureKeyManager(appContext).getOrCreateDatabasePassphrase()
            db = TerminalDatabase(appContext, passphrase)
            val deviceId = identity.getOrCreateDeviceId()
            val transport = HttpTerminalSyncTransport(endpoint, deviceId, identity)
            val manager = TerminalSyncManager(deviceId, db, transport)
            val outcome = manager.syncPending()
            when (outcome) {
                is SyncOutcome.Blocked -> Result.success(workDataOf("status" to "blocked", "reason" to outcome.reason))
                SyncOutcome.NothingToSync -> Result.success(workDataOf("status" to "nothing_to_sync"))
                is SyncOutcome.Synced -> Result.success(workDataOf("status" to "synced", "batches" to outcome.batches, "accepted" to outcome.accepted))
                is SyncOutcome.PartialFailure -> Result.retry()
            }
        } catch (_: DeviceRevokedException) {
            db?.applyVerifiedDeviceRevocation()
            Result.success(workDataOf("status" to "device_revoked"))
        } catch (_: DeviceNotApprovedException) {
            Result.retry()
        } catch (err: Throwable) {
            Result.retry()
        } finally {
            db?.close()
        }
    }
}
