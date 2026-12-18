# Phase 2 Android Test Results (local verification)

Timestamp: 2026-12-18 (local dev environment)

## JVM unit tests (`:app:testDebugUnitTest`)
- Command: `cd android && ./gradlew :app:testDebugUnitTest --no-daemon`
- Result: BUILD SUCCESSFUL; 30 tests (Matcher, AttendanceStateMachine, OfflineTtlPolicy/TerminalAttendanceService, TerminalSyncManager, PipelineAndRegistry/PAD, CameraLifecycle, PluginContract).
- Scope: pure logic with synthetic vectors/fixtures. No real employee biometric data.
- Limitation: unit tests run on host JVM with Android stubs; they do not claim physical camera/model accuracy.

## Instrumented SQLCipher test (`TerminalDatabaseInstrumentedTest`)
- Device: AVD `Pixel_API_34` (Android 14 x86_64 emulator; NOT physical hardware).
- Command: `adb shell am instrument -w -e class com.karyamas.absensi.terminal.TerminalDatabaseInstrumentedTest com.karyamas.absensi.test/androidx.test.runner.AndroidJUnitRunner`
- Result: `OK (1 test)`, Time: 2.156s
- Verified: SQLCipher database creation, plaintext SQLite header absent, duplicate event UUID rejected, TTL expiry preserves pending attendance/templates/key, server revalidation restores ACTIVE, wrong passphrase fails, verified revocation removes templates/employees while preserving pending events and gate REVOKED_LOCKED.
- Limit: emulator crypto/Keystore backend differs from physical StrongBox/TEE devices; physical validation pending.

## Existing production app compilation
- `:app:assembleDebug` and `:app:assembleDebugAndroidTest` succeeded with new native plugin.
- Debug APK size ~171 MB (all ABIs ORT/SQLCipher + existing assets); release packaging/ABI split remains a Phase 3 decision.
