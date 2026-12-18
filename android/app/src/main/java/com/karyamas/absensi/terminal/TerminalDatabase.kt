package com.karyamas.absensi.terminal

import android.content.ContentValues
import android.content.Context
import net.zetetic.database.sqlcipher.SQLiteDatabase
import org.json.JSONArray
import org.json.JSONObject
import java.io.Closeable
import java.io.File

data class SyncedEmployee(val employeeId: String, val name: String, val department: String, val active: Boolean)
data class SyncedTemplate(
    val templateId: Int,
    val employeeId: String,
    val templateVersion: Int,
    val modelId: String,
    val dimension: Int,
    val embeddings: List<FloatArray>,
    val qualityScore: Double,
)

/**
 * SQLCipher-encrypted local database. Passphrase is obtained from Android Keystore
 * via SecureKeyManager; raw keys are never stored in the database or prefs.
 * Pending attendance events are preserved by policy; TTL expiry never deletes data/keys.
 */
class TerminalDatabase(
    context: Context,
    passphrase: ByteArray,
    dbName: String = "terminal-encrypted.db",
) : Closeable, LocalAttendanceStore {
    private val appContext = context.applicationContext
    private val databaseFile: File = appContext.getDatabasePath(dbName)
    private val db: SQLiteDatabase

    init {
        System.loadLibrary("sqlcipher")
        databaseFile.parentFile?.mkdirs()
        db = SQLiteDatabase.openOrCreateDatabase(databaseFile, passphrase, null, null)
            ?: throw IllegalStateException("Gagal membuka database terenkripsi")
        createSchema()
    }

    private fun createSchema() {
        db.execSQL("PRAGMA foreign_keys = ON")
        db.execSQL("""
            CREATE TABLE IF NOT EXISTS employees (
                employee_id TEXT PRIMARY KEY,
                name TEXT NOT NULL DEFAULT '',
                department TEXT NOT NULL DEFAULT '',
                active INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT NOT NULL DEFAULT ''
            )
        """.trimIndent())
        db.execSQL("""
            CREATE TABLE IF NOT EXISTS face_templates (
                template_id INTEGER PRIMARY KEY,
                employee_id TEXT NOT NULL,
                template_version INTEGER NOT NULL,
                model_id TEXT NOT NULL,
                dimension INTEGER NOT NULL,
                embeddings_json TEXT NOT NULL,
                quality_score REAL NOT NULL DEFAULT 0,
                revoked INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL DEFAULT ''
            )
        """.trimIndent())
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_templates_employee ON face_templates(employee_id)")
        db.execSQL("""
            CREATE TABLE IF NOT EXISTS schedules (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL DEFAULT '',
                start_minute INTEGER NOT NULL,
                end_minute INTEGER NOT NULL,
                crosses_midnight INTEGER NOT NULL DEFAULT 0,
                grace_in_minutes INTEGER NOT NULL DEFAULT 15,
                grace_out_minutes INTEGER NOT NULL DEFAULT 15,
                active INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT NOT NULL DEFAULT ''
            )
        """.trimIndent())
        db.execSQL("""
            CREATE TABLE IF NOT EXISTS attendance_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_uuid TEXT NOT NULL UNIQUE,
                employee_id TEXT NOT NULL,
                type TEXT NOT NULL CHECK (type IN ('in','out')),
                shift_key TEXT NOT NULL DEFAULT '',
                event_at_ms INTEGER NOT NULL,
                created_at_ms INTEGER NOT NULL,
                provisional INTEGER NOT NULL DEFAULT 1,
                sync_status TEXT NOT NULL DEFAULT 'pending',
                server_status TEXT NOT NULL DEFAULT '',
                batch_uuid TEXT NOT NULL DEFAULT '',
                conflict_note TEXT NOT NULL DEFAULT ''
            )
        """.trimIndent())
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_events_sync ON attendance_events(sync_status)")
        db.execSQL("""
            CREATE TABLE IF NOT EXISTS sync_queue (
                event_uuid TEXT PRIMARY KEY,
                batch_uuid TEXT NOT NULL,
                queued_at_ms INTEGER NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0,
                last_error TEXT NOT NULL DEFAULT '',
                FOREIGN KEY(event_uuid) REFERENCES attendance_events(event_uuid)
            )
        """.trimIndent())
        db.execSQL("""
            CREATE TABLE IF NOT EXISTS device_config (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at_ms INTEGER NOT NULL
            )
        """.trimIndent())
        db.execSQL("""
            CREATE TABLE IF NOT EXISTS model_registry (
                id TEXT PRIMARY KEY,
                config_json TEXT NOT NULL,
                updated_at_ms INTEGER NOT NULL
            )
        """.trimIndent())
        // Idempotent migration for legacy terminal DBs.
        try { db.execSQL("ALTER TABLE attendance_events ADD COLUMN batch_uuid TEXT NOT NULL DEFAULT ''") } catch (_: Throwable) { }
    }

    fun rawDatabase(): SQLiteDatabase = db

    override fun setConfig(key: String, value: String) {
        db.execSQL("INSERT OR REPLACE INTO device_config (key, value, updated_at_ms) VALUES (?, ?, ?)", arrayOf<Any?>(key, value, System.currentTimeMillis()))
    }

    override fun getConfig(key: String, default: String): String {
        db.rawQuery("SELECT value FROM device_config WHERE key = ?", arrayOf(key)).use { c ->
            return if (c.moveToFirst()) c.getString(0) else default
        }
    }

    fun saveModelRegistryJson(json: String, id: String = "active") {
        db.execSQL("INSERT OR REPLACE INTO model_registry (id, config_json, updated_at_ms) VALUES (?, ?, ?)", arrayOf<Any?>(id, json, System.currentTimeMillis()))
    }

    fun applyTemplateSnapshot(
        employees: List<SyncedEmployee>,
        templates: List<SyncedTemplate>,
        packageVersion: Int? = null,
        fullSnapshot: Boolean = true,
        revokedTemplateIds: List<Int> = emptyList(),
    ) {
        val now = System.currentTimeMillis()
        db.beginTransaction()
        try {
            for (e in employees) {
                db.execSQL(
                    "INSERT OR REPLACE INTO employees (employee_id, name, department, active, updated_at) VALUES (?, ?, ?, ?, ?)",
                    arrayOf<Any?>(e.employeeId, e.name, e.department, if (e.active) 1 else 0, now.toString())
                )
            }
            if (fullSnapshot) {
                val activeTemplateIds = templates.map { it.templateId }
                if (activeTemplateIds.isNotEmpty()) {
                    val placeholders = activeTemplateIds.joinToString(",") { "?" }
                    db.execSQL("UPDATE face_templates SET revoked = 1 WHERE template_id NOT IN ($placeholders)", activeTemplateIds.map { it as Any? }.toTypedArray())
                } else {
                    db.execSQL("UPDATE face_templates SET revoked = 1")
                }
            } else {
                for (revokedId in revokedTemplateIds) {
                    db.execSQL("UPDATE face_templates SET revoked = 1 WHERE template_id = ?", arrayOf<Any?>(revokedId))
                }
            }
            for (t in templates) {
                val embeddingsJson = JSONArray().apply {
                    for (v in t.embeddings) {
                        put(JSONArray().apply { for (x in v) put(x.toDouble()) })
                    }
                }.toString()
                db.execSQL(
                    "INSERT OR REPLACE INTO face_templates (template_id, employee_id, template_version, model_id, dimension, embeddings_json, quality_score, revoked, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)",
                    arrayOf<Any?>(t.templateId, t.employeeId, t.templateVersion, t.modelId, t.dimension, embeddingsJson, t.qualityScore, now.toString())
                )
            }
            if (packageVersion != null) setConfig("package_version", packageVersion.toString())
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    fun loadTemplates(modelId: String? = null): List<com.karyamas.absensi.terminal.biometric.EmployeeTemplate> {
        val sql = StringBuilder(
            "SELECT t.template_id, t.employee_id, t.template_version, t.model_id, t.dimension, t.embeddings_json, e.name, e.department " +
            "FROM face_templates t JOIN employees e ON e.employee_id = t.employee_id " +
            "WHERE t.revoked = 0 AND e.active = 1"
        )
        val args = ArrayList<String>()
        if (modelId != null) { sql.append(" AND t.model_id = ?"); args.add(modelId) }
        val result = ArrayList<com.karyamas.absensi.terminal.biometric.EmployeeTemplate>()
        db.rawQuery(sql.toString(), args.toTypedArray()).use { c ->
            while (c.moveToNext()) {
                val empId = c.getString(1)
                val version = c.getInt(2)
                val mid = c.getString(3)
                val embeddingsJson = c.getString(5)
                val vectors = ArrayList<FloatArray>()
                runCatching {
                    val arr = JSONArray(embeddingsJson)
                    for (i in 0 until arr.length()) {
                        val row = arr.getJSONArray(i)
                        val v = FloatArray(row.length()) { idx -> row.getDouble(idx).toFloat() }
                        vectors.add(v)
                    }
                }
                val existing = result.find { it.employeeId == empId && it.templateVersion == version && it.modelId == mid }
                if (existing == null) {
                    result.add(
                        com.karyamas.absensi.terminal.biometric.EmployeeTemplate(
                            employeeId = empId, name = c.getString(6), department = c.getString(7),
                            templateVersion = version, modelId = mid, embeddings = vectors
                        )
                    )
                }
            }
        }
        return result
    }

    override fun employeeActive(employeeId: String): Boolean {
        db.rawQuery("SELECT active FROM employees WHERE employee_id = ?", arrayOf(employeeId)).use { c ->
            return c.moveToFirst() && c.getInt(0) == 1
        }
    }

    override fun insertAttendanceEvent(event: LocalAttendanceEvent, batchUuid: String): Boolean {
        val now = System.currentTimeMillis()
        var inserted = false
        db.beginTransaction()
        try {
            db.execSQL(
                "INSERT OR IGNORE INTO attendance_events (event_uuid, employee_id, type, shift_key, event_at_ms, created_at_ms, provisional, sync_status, batch_uuid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                arrayOf<Any?>(event.eventUuid, event.employeeId, event.type, event.shiftKey, event.eventAtMs, now, if (event.provisional) 1 else 0, "pending", batchUuid)
            )
            db.rawQuery("SELECT changes()", null).use { c -> if (c.moveToFirst()) inserted = c.getLong(0) > 0 }
            if (inserted) {
                db.execSQL("INSERT OR IGNORE INTO sync_queue (event_uuid, batch_uuid, queued_at_ms) VALUES (?, ?, ?)", arrayOf<Any?>(event.eventUuid, batchUuid, now))
            }
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
        return inserted
    }

    override fun listEvents(): List<LocalAttendanceEvent> = queryEvents("SELECT event_uuid, employee_id, type, shift_key, event_at_ms, provisional, sync_status, batch_uuid FROM attendance_events ORDER BY id")

    override fun pendingEvents(): List<LocalAttendanceEvent> = queryEvents("SELECT event_uuid, employee_id, type, shift_key, event_at_ms, provisional, sync_status, batch_uuid FROM attendance_events WHERE sync_status = 'pending' ORDER BY id")

    fun pendingCount(): Int = db.rawQuery("SELECT COUNT(*) FROM attendance_events WHERE sync_status = 'pending'", null).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }

    private fun queryEvents(sql: String): List<LocalAttendanceEvent> {
        val list = ArrayList<LocalAttendanceEvent>()
        db.rawQuery(sql, null).use { c ->
            while (c.moveToNext()) {
                list.add(LocalAttendanceEvent(
                    eventUuid = c.getString(0), employeeId = c.getString(1), type = c.getString(2),
                    shiftKey = c.getString(3), eventAtMs = c.getLong(4),
                    provisional = c.getInt(5) == 1, syncStatus = c.getString(6), batchUuid = c.getString(7)
                ))
            }
        }
        return list
    }

    override fun markEventAcked(eventUuid: String, serverStatus: String) {
        db.execSQL(
            "UPDATE attendance_events SET sync_status = 'synced', server_status = ?, provisional = 0 WHERE event_uuid = ?",
            arrayOf<Any?>(serverStatus, eventUuid)
        )
        db.execSQL("DELETE FROM sync_queue WHERE event_uuid = ?", arrayOf<Any?>(eventUuid))
    }

    override fun markBatchFailed(batchUuid: String, error: String) {
        db.execSQL("UPDATE sync_queue SET attempts = attempts + 1, last_error = ? WHERE batch_uuid = ?", arrayOf<Any?>(error, batchUuid))
    }

    // --- TTL / revocation policies ---
    /** TTL expiry locks new attendance but preserves pending events and encryption keys. */
    override fun markOfflineTtlExpired(nowMs: Long) {
        setConfig("gate_mode", TerminalMode.EXPIRED_LOCKED.name)
        setConfig("ttl_expired_at_ms", nowMs.toString())
        // Intentionally no DELETE of attendance_events/sync_queue and no key deletion.
    }

    /** Server revalidation unlocks terminal; pending events remain intact and queued. */
    override fun applyServerRevalidation(serverVerifiedAtMs: Long, ttlHours: Double) {
        setConfig("gate_mode", TerminalMode.ACTIVE.name)
        setConfig("last_server_verified_at_ms", serverVerifiedAtMs.toString())
        setConfig("offline_ttl_hours", ttlHours.toString())
        setConfig("ttl_expired_at_ms", "")
    }

    /**
     * Called ONLY after a cryptographically verified server revocation response.
     * Removes local biometric templates/employees but keeps pending attendance
     * events, sync queue, database, and encryption key intact for recovery.
     */
    override fun applyVerifiedDeviceRevocation(nowMs: Long) {
        db.beginTransaction()
        try {
            setConfig("gate_mode", TerminalMode.REVOKED_LOCKED.name)
            setConfig("revoked_at_ms", nowMs.toString())
            db.execSQL("DELETE FROM face_templates")
            db.execSQL("DELETE FROM employees")
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    override fun close() {
        try { db.close() } catch (_: Throwable) { }
    }
}
