import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.ABSENSI_DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(path.join(dataDir, 'absensi.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'personal',
    nip TEXT DEFAULT '',
    department TEXT DEFAULT '',
    position TEXT DEFAULT '',
    pattern TEXT DEFAULT '',
    avatar TEXT DEFAULT '',
    face_descriptors TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS attendance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    username TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('in','out')),
    date TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    match_score REAL,
    device TEXT DEFAULT '',
    photo TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance(date);
  CREATE INDEX IF NOT EXISTS idx_attendance_username ON attendance(username);
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS locations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    radius REAL NOT NULL DEFAULT 100,
    note TEXT DEFAULT '',
    active INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );
`);

// Migrasi database lama: simpan foto selfie wajah yang terverifikasi saat absensi.
const attendanceColumns = db.prepare('PRAGMA table_info(attendance)').all();
if (!attendanceColumns.some((column) => column.name === 'photo')) {
  db.exec("ALTER TABLE attendance ADD COLUMN photo TEXT NOT NULL DEFAULT ''");
}
// Migrasi database lama: simpan posisi GPS & hasil pemeriksaan geofence saat absensi.
for (const [name, ddl] of [
  ['lat', 'REAL'],
  ['lng', 'REAL'],
  ['accuracy', 'REAL'],
  ['geofence', "TEXT NOT NULL DEFAULT ''"],
]) {
  if (!attendanceColumns.some((column) => column.name === name)) {
    db.exec(`ALTER TABLE attendance ADD COLUMN ${name} ${ddl}`);
  }
}

// Phase 2 tables (non-destructive: all CREATE TABLE IF NOT EXISTS / ALTER ADD COLUMN).
db.exec(`
  CREATE TABLE IF NOT EXISTS departments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS admin_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('super_admin','operator','auditor')),
    active INTEGER NOT NULL DEFAULT 1,
    must_change_password INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_login_at TEXT
  );
  CREATE TABLE IF NOT EXISTS admin_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_id INTEGER NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    csrf_token TEXT NOT NULL,
    ip TEXT DEFAULT '',
    user_agent TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_admin_sessions_admin ON admin_sessions(admin_id);
  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_type TEXT NOT NULL,
    actor_id TEXT DEFAULT '',
    action TEXT NOT NULL,
    target_type TEXT DEFAULT '',
    target_id TEXT DEFAULT '',
    details_json TEXT DEFAULT '{}',
    ip TEXT DEFAULT '',
    user_agent TEXT DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);
  CREATE TABLE IF NOT EXISTS consent_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL,
    consent_version TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('granted','withdrawn')),
    granted_at TEXT NOT NULL,
    withdrawn_at TEXT,
    recorded_by_admin_id INTEGER,
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_consent_employee ON consent_records(employee_id);
  CREATE TABLE IF NOT EXISTS enrollment_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL,
    created_by_admin_id INTEGER NOT NULL,
    consent_record_id INTEGER NOT NULL,
    model_id TEXT NOT NULL,
    dimension INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('draft','capturing','quality_failed','ready_for_review','approved','rejected','cancelled')),
    review_notes TEXT DEFAULT '',
    rejection_reason TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    reviewed_by_admin_id INTEGER,
    reviewed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_enrollment_employee ON enrollment_sessions(employee_id);
  CREATE TABLE IF NOT EXISTS enrollment_captures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL,
    pose TEXT NOT NULL CHECK (pose IN ('front','left','right')),
    quality_score REAL NOT NULL DEFAULT 0,
    passed INTEGER NOT NULL DEFAULT 0,
    failure_reason TEXT DEFAULT '',
    descriptor TEXT,
    captured_at TEXT NOT NULL,
    UNIQUE(session_id, pose)
  );
  CREATE TABLE IF NOT EXISTS biometric_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL,
    template_version INTEGER NOT NULL,
    model_id TEXT NOT NULL,
    dimension INTEGER NOT NULL,
    embedding TEXT NOT NULL,
    quality_score REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('approved','revoked')),
    created_by_admin_id INTEGER,
    approved_by_admin_id INTEGER,
    consent_record_id INTEGER,
    created_at TEXT NOT NULL,
    approved_at TEXT,
    revoked_at TEXT,
    revoke_reason TEXT DEFAULT '',
    UNIQUE(employee_id, template_version)
  );
  CREATE INDEX IF NOT EXISTS idx_templates_employee ON biometric_templates(employee_id, status);
  CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner_type TEXT NOT NULL CHECK (owner_type IN ('company','personal')),
    owner_label TEXT DEFAULT '',
    public_key TEXT NOT NULL,
    key_algorithm TEXT NOT NULL DEFAULT 'ECDSA_P256_SHA256',
    platform_info TEXT DEFAULT '{}',
    app_version TEXT DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('pending_approval','approved','revoked')),
    offline_ttl_hours REAL,
    registered_at TEXT NOT NULL,
    approved_at TEXT,
    approved_by_admin_id INTEGER,
    revoked_at TEXT,
    revoked_by_admin_id INTEGER,
    revoke_reason TEXT DEFAULT '',
    last_seen_at TEXT,
    last_sync_at TEXT
  );
  CREATE TABLE IF NOT EXISTS device_nonces (
    device_id TEXT NOT NULL,
    nonce TEXT NOT NULL,
    seen_at TEXT NOT NULL,
    PRIMARY KEY (device_id, nonce)
  );
  CREATE TABLE IF NOT EXISTS template_packages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    package_version INTEGER NOT NULL UNIQUE,
    kind TEXT NOT NULL DEFAULT 'full',
    model_id TEXT NOT NULL DEFAULT '',
    manifest_json TEXT NOT NULL,
    signature TEXT NOT NULL,
    sign_algorithm TEXT NOT NULL DEFAULT 'ed25519',
    created_by TEXT DEFAULT 'system',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS attendance_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_uuid TEXT NOT NULL UNIQUE,
    device_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'processed',
    event_count INTEGER NOT NULL DEFAULT 0,
    ack_json TEXT NOT NULL,
    received_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS attendance_fraud_checks (
    attendance_id INTEGER PRIMARY KEY,
    verdict TEXT NOT NULL CHECK (verdict IN ('valid','suspect','fraud')),
    score INTEGER NOT NULL DEFAULT 0,
    identity_score REAL,
    pad_score REAL,
    pad_wide REAL,
    face_count INTEGER,
    duplicate_of TEXT NOT NULL DEFAULT '',
    reasons_json TEXT NOT NULL DEFAULT '[]',
    metrics_json TEXT NOT NULL DEFAULT '{}',
    checked_at TEXT NOT NULL,
    checked_by_admin_id INTEGER
  );
  CREATE TABLE IF NOT EXISTS attendance_local_ai_checks (
    attendance_id INTEGER PRIMARY KEY,
    model_id TEXT NOT NULL DEFAULT '',
    verdict TEXT NOT NULL CHECK (verdict IN ('valid','fraud_suspected','manual_review')),
    confidence REAL NOT NULL DEFAULT 0,
    spoof_score REAL,
    reasons_json TEXT NOT NULL DEFAULT '[]',
    metrics_json TEXT NOT NULL DEFAULT '{}',
    vlm_json TEXT NOT NULL DEFAULT 'null',
    annotation_json TEXT NOT NULL DEFAULT '{}',
    evaluation_mode INTEGER NOT NULL DEFAULT 1,
    latency_ms REAL,
    checked_at TEXT NOT NULL,
    checked_by_admin_id INTEGER
  );
  CREATE TABLE IF NOT EXISTS biometric_models (
    id TEXT PRIMARY KEY,
    role TEXT NOT NULL CHECK (role IN ('detection','embedding','pad')),
    display_name TEXT NOT NULL,
    dimension INTEGER DEFAULT NULL,
    license_status TEXT DEFAULT 'unverified',
    production_enabled INTEGER NOT NULL DEFAULT 0,
    notes TEXT DEFAULT ''
  );
`);

function addColumnIfMissing(table, name, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
}

addColumnIfMissing('attendance_local_ai_checks', 'annotation_json', "TEXT NOT NULL DEFAULT '{}'");

// Existing users table extension: preserve legacy users/face_descriptors.
for (const [name, ddl] of [
  ['employee_id', 'TEXT'],
  ['active', 'INTEGER NOT NULL DEFAULT 1'],
  ['department_id', 'INTEGER'],
  ['kemandoran', "TEXT NOT NULL DEFAULT ''"],
  ['enrollment_status', "TEXT NOT NULL DEFAULT 'not_enrolled'"],
  ['current_template_version', 'INTEGER NOT NULL DEFAULT 0'],
]) addColumnIfMissing('users', name, ddl);
db.exec("UPDATE users SET employee_id = COALESCE(NULLIF(employee_id, ''), NULLIF(nip, ''), 'EMP-' || id) WHERE employee_id IS NULL OR employee_id = ''");
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_employee_id ON users(employee_id)');

// Existing attendance table extension: preserve legacy rows/photo column.
for (const [name, ddl] of [
  ['event_uuid', 'TEXT'],
  ['device_id', 'TEXT'],
  ['client_event_at', 'TEXT'],
  ['batch_id', 'INTEGER'],
  ['resolution_status', "TEXT NOT NULL DEFAULT 'legacy'"],
  ['conflict_note', "TEXT NOT NULL DEFAULT ''"],
]) addColumnIfMissing('attendance', name, ddl);
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_event_uuid ON attendance(event_uuid) WHERE event_uuid IS NOT NULL');
db.exec("CREATE INDEX IF NOT EXISTS idx_attendance_device ON attendance(device_id)");

// Model registry seed. Experimental models are disabled for production by default.
const nowSeed = new Date().toISOString();
const seedModel = db.prepare('INSERT OR IGNORE INTO biometric_models (id, role, display_name, dimension, license_status, production_enabled, notes) VALUES (?, ?, ?, ?, ?, ?, ?)');
seedModel.run('yunet-2023mar', 'detection', 'YuNet 2023Mar ONNX', null, 'mit-verified', 0, 'Phase 1 benchmark candidate; production enablement requires physical-device validation');
seedModel.run('auraface-v1-glintr100', 'embedding', 'AuraFace v1 glintr100 (experimental)', 512, 'apache-2.0-conditional', 0, 'Experimental candidate; large model; requires written legal confirmation and physical-device validation');
seedModel.run('minifasnet-v2', 'pad', 'MiniFASNetV2 (internal benchmark only)', null, 'legal-hold', 0, 'Commercial weight clearance unresolved (upstream issues #146/#150)');
seedModel.run('minifasnet-v1se', 'pad', 'MiniFASNetV1SE (internal benchmark only)', null, 'legal-hold', 0, 'Commercial weight clearance unresolved (upstream issues #146/#150)');
seedModel.run('experimental-browser-faceapi-128', 'embedding', 'Experimental Browser face-api 128-d', 128, 'experimental-unvalidated', 0, 'Phase 2 development-only enrollment provider; production disabled; requires replacement/validation');

db.prepare("INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('offline_ttl_hours', '72', ?)").run(nowSeed);

export default db;
