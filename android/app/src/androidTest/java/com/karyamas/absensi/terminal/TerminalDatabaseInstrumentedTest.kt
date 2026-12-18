package com.karyamas.absensi.terminal

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.FileInputStream

@RunWith(AndroidJUnit4::class)
class TerminalDatabaseInstrumentedTest {
    private lateinit var context: Context
    private val dbName = "terminal-instrumented-test.db"
    private val dbFile: File get() = context.getDatabasePath(dbName)

    @Before fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        context.deleteDatabase(dbName)
        context.getSharedPreferences("absensi_secure_keys", Context.MODE_PRIVATE).edit().clear().commit()
    }
    @After fun tearDown() {
        context.deleteDatabase(dbName)
    }

    @Test fun sqlcipherEncryptionWrongKeyAndTtlPolicyPreservesPendingAttendance() {
        val km = SecureKeyManager(context)
        val pass = km.getOrCreateDatabasePassphrase()
        assertEquals(32, pass.size)
        val wrapped = context.getSharedPreferences("absensi_secure_keys", Context.MODE_PRIVATE).getString("wrapped_dek_v1", null)
        assertNotNull(wrapped)
        assertFalse(wrapped!!.contains(String(java.util.Base64.getEncoder().encode(pass))))

        val db = TerminalDatabase(context, pass, dbName)
        db.applyTemplateSnapshot(
            employees = listOf(SyncedEmployee("EMP-1", "Budi", "IT", true)),
            templates = listOf(SyncedTemplate(101, "EMP-1", 1, "model-x", 2, listOf(floatArrayOf(0.25f, 0.75f)), 92.5)),
            packageVersion = 1,
        )
        assertEquals(1, db.loadTemplates("model-x").size)
        val event = LocalAttendanceEvent("evt-uuid-0001", "EMP-1", "in", "day:2026-12-18", 1_800_000_000_000L, true, "pending", "batch-uuid-0001")
        assertTrue(db.insertAttendanceEvent(event, event.batchUuid))
        assertFalse(db.insertAttendanceEvent(event, event.batchUuid))
        assertEquals(1, db.pendingCount())

        val header = ByteArray(16)
        FileInputStream(dbFile).use { it.read(header) }
        assertNotEquals("SQLite format 3\u0000", String(header, Charsets.ISO_8859_1))

        // TTL expiry: block new attendance, preserve pending events + templates + key (no destructive wipe)
        db.markOfflineTtlExpired(1_800_000_001_000L)
        assertEquals("EXPIRED_LOCKED", db.getConfig("gate_mode", ""))
        assertEquals(1, db.pendingCount())
        assertEquals(1, db.loadTemplates("model-x").size)
        assertArrayEquals(pass, km.getOrCreateDatabasePassphrase())

        db.applyServerRevalidation(1_800_000_002_000L, 72.0)
        assertEquals("ACTIVE", db.getConfig("gate_mode", ""))
        db.close()

        var wrongKeyFailed = false
        try {
            val bad = TerminalDatabase(context, ByteArray(32) { 7 }, dbName)
            bad.close()
        } catch (_: Throwable) { wrongKeyFailed = true }
        assertTrue("Database should fail to open with wrong passphrase", wrongKeyFailed)

        val reopened = TerminalDatabase(context, pass, dbName)
        reopened.applyVerifiedDeviceRevocation(1_800_000_003_000L)
        assertEquals(0, reopened.loadTemplates().size)
        assertEquals(1, reopened.pendingCount())
        assertEquals("REVOKED_LOCKED", reopened.getConfig("gate_mode", ""))
        reopened.close()
    }
}
