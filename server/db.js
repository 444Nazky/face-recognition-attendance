import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(__dirname, '..', 'data');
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
`);

// Migrasi database lama: simpan foto selfie wajah yang terverifikasi saat absensi.
const attendanceColumns = db.prepare('PRAGMA table_info(attendance)').all();
if (!attendanceColumns.some((column) => column.name === 'photo')) {
  db.exec("ALTER TABLE attendance ADD COLUMN photo TEXT NOT NULL DEFAULT ''");
}

export default db;
