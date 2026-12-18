# Development Setup — Phase 2 (Local Only, Jangan Deploy Production)

Prasyarat: Node 26+, Java 21/Android SDK, PHP 8.2+ dengan ekstensi `intl`, `mysqli`/`pdo_mysql`, `openssl` (di mesin ini: `php -d extension=intl.so`), MySQL 8/MariaDB untuk CI4, Android device/emulator untuk instrumentation.

## 1. Web + Express Existing
```bash
npm install
npm run typecheck       # tsc --noEmit (TS incremental + JS allowJs)
npm run test:unit       # vitest: enrollmentState, adminApi
npm run test:server     # node:test: auth, RBAC, enrollment, template versioning, device signed, batch
npm run build
```
Seed admin dev (gunakan password kuat; jangan commit):
```bash
ADMIN_EMAIL='qnazky@proton.me' ADMIN_PASSWORD='<password-anda>' ADMIN_ROLE=super_admin node scripts/create-admin.mjs
npm start               # Express port 8081, /admin dashboard
```
Catatan dev: `BIOMETRIC_ENROLLMENT_ENABLED` default ON jika `NODE_ENV != production`; set `false` untuk mematikan enrollment. Endpoint admin lama sekarang butuh login cookie (login di `/admin`).

## 2. CodeIgniter 4 + MySQL (parallel, belum traffic produksi)
```bash
cd backend-ci4
# butuh php -d extension=intl.so jika modul intl belum di php.ini
cp .env.example .env    # sesuaikan host/port/database MySQL 8
php -d extension=intl.so spark migrate --all
ADMIN_EMAIL='qnazky@proton.me' ADMIN_PASSWORD='<password-anda>' ADMIN_ROLE=super_admin \
  php -d extension=intl.so spark admin:create
# sample local built-in server (produksi nanti nginx/php-fpm HTTPS)
php -d extension=intl.so -S 127.0.0.1:8082 -t public public/index.php
```
Smoke test CI4 (server harus jalan & admin tersedia):
```bash
CI4_BASE=http://127.0.0.1:8082 ADMIN_EMAIL='qnazky@proton.me' ADMIN_PASSWORD='<password-anda>' \
  node ../tests/phase2/ci4-smoke.mjs
```
Header routing CI4: gunakan `public/index.php` router di dev. Jangan arahkan `/api/admin` produksi Express ke CI4 sebelum Phase 3 approval. File `.env` dan `vendor/` tidak di-commit. Signing key Ed25519 dibuat otomatis di `writable/keys/` (di-ignore).

## 3. Android Native Plugin & Tests
```bash
cd android
./gradlew :app:testDebugUnitTest --no-daemon          # 30 JVM tests
./gradlew :app:assembleDebug :app:assembleDebugAndroidTest --no-daemon
# install ke emulator/device lalu:
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb shell am instrument -w -e class com.karyamas.absensi.terminal.TerminalDatabaseInstrumentedTest \
  com.karyamas.absensi.test/androidx.test.runner.AndroidJUnitRunner
```
Model registry default berada di app `filesDir/model_registry.json`; bila tidak ada → feature flag OFF (aman). Untuk menguji registry tanpa production flag, salin contoh di `docs/attendance/NATIVE-PLUGIN.md` ke file tersebut via `adb push`/`run-as`. Jangan mengaktifkan model eksperimental di build produksi.

## 4. CI4 Key/Env
- `.env` lokal: contoh di `backend-ci4/.env.example`; MySQL test lokal memakai port 3307 (bebas disesuaikan).
- Hapus/rotasi DB test tidak memengaruhi data produksi; Phase 2 tidak melakukan migrasi destruktif data lama.
- Untuk mereplikasi MySQL lokal tanpa sudo (opsional):
```bash
mariadb-install-db --datadir=/tmp/phase2-mysqldata --auth-root-authentication-method=normal --skip-test-db
mariadbd --datadir=/tmp/phase2-mysqldata --socket=/tmp/phase2-mysql.sock --port=3307 --bind-address=127.0.0.1 &
```
