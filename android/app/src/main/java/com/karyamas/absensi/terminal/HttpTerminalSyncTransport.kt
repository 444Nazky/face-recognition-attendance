package com.karyamas.absensi.terminal

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.time.Instant
import java.util.UUID

class DeviceRevokedException(message: String) : RuntimeException(message)
class DeviceNotApprovedException(message: String) : RuntimeException(message)

/**
 * Minimal signed batch upload transport foundation.
 * Canonical string matches backend contract:
 * METHOD + "\n" + originalUrl + "\n" + timestamp + "\n" + nonce + "\n" + sha256Hex(rawBody)
 */
class HttpTerminalSyncTransport(
    private val baseApiUrl: String,
    private val deviceId: String,
    private val identity: DeviceIdentity,
) : AttendanceSyncTransport {
    override fun uploadAttendanceBatch(deviceId: String, batchUuid: String, events: List<LocalAttendanceEvent>): SyncAck {
        val base = baseApiUrl.trimEnd('/')
        val url = URL("$base/device/attendance/batch")
        val pathWithQuery = url.path + (if (url.query != null) "?${url.query}" else "")
        val payload = JSONObject().apply {
            put("clientBatchId", batchUuid)
            put("events", JSONArray().apply {
                for (ev in events) put(JSONObject().apply {
                    put("eventUuid", ev.eventUuid)
                    put("employeeId", ev.employeeId)
                    put("type", ev.type)
                    put("eventAt", Instant.ofEpochMilli(ev.eventAtMs).toString())
                })
            })
        }
        val rawBody = payload.toString()
        val timestamp = System.currentTimeMillis().toString()
        val nonce = UUID.randomUUID().toString().replace("-", "")
        val bodyHash = sha256Hex(rawBody)
        val canonical = listOf("POST", pathWithQuery, timestamp, nonce, bodyHash).joinToString("\n")
        val signature = identity.signCanonicalBase64(canonical)
        val conn = url.openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 15000
            conn.readTimeout = 20000
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json")
            conn.setRequestProperty("X-Device-Id", deviceId)
            conn.setRequestProperty("X-Device-Timestamp", timestamp)
            conn.setRequestProperty("X-Device-Nonce", nonce)
            conn.setRequestProperty("X-Device-Signature", signature)
            conn.outputStream.use { it.write(rawBody.toByteArray(Charsets.UTF_8)) }
            val status = conn.responseCode
            val stream = if (status in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader()?.use(BufferedReader::readText) ?: ""
            val json = runCatching { JSONObject(text) }.getOrElse { JSONObject() }
            if (status == 403) {
                val err = json.optString("error")
                if (err == "device_revoked") throw DeviceRevokedException("device_revoked")
                throw DeviceNotApprovedException(err.ifBlank { "device_not_approved" })
            }
            if (status !in 200..299) throw IllegalStateException("HTTP $status: ${json.optString("error", text.take(120))}")
            val results = ArrayList<SyncAckItem>()
            val arr = json.optJSONArray("results") ?: JSONArray()
            for (i in 0 until arr.length()) {
                val item = arr.getJSONObject(i)
                results.add(SyncAckItem(item.optString("eventUuid"), item.optString("status"), item.optString("reason")))
            }
            return SyncAck(
                batchUuid = batchUuid,
                results = results,
                serverTimeMs = SyncManagerDate.parse(json.optString("serverTime")),
                offlineTtlHours = null,
                idempotentReplay = json.optBoolean("idempotentReplay", false),
            )
        } finally { conn.disconnect() }
    }

    private fun sha256Hex(value: String): String =
        MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
}

object SyncManagerDate {
    fun parse(iso: String?): Long? = try {
        if (iso.isNullOrBlank()) null else Instant.parse(iso).toEpochMilli()
    } catch (_: Throwable) { null }
}
