import express from 'express';
import crypto from 'node:crypto';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import selfsigned from 'selfsigned';
import db from './db.js';
import adminRouter from './phase2/adminRoutes.js';
import deviceRouter from './phase2/deviceRoutes.js';
import { requireAdmin } from './phase2/auth.js';
import { scheduleAutoFraudCheck, ensureFraudModelFresh } from './phase2/fraudService.js';
import { scheduleAutoLocalAiCheck, startLocalAiWatcher } from './phase2/localAiService.js';
import { validateAttendanceSubmission } from './validation/attendanceValidator.js';

ensureFraudModelFresh();
if (process.env.NODE_ENV !== 'test') startLocalAiWatcher();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const app = express();
const PORT = Number(process.env.PORT || 8081);
const HOST = process.env.HOST || '0.0.0.0';
// Browser hanya mengizinkan kamera di secure context; HTTPS dipakai untuk dashboard admin.
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 8443);
const HTTPS_ENABLED =
  !['0', 'false', 'off'].includes(String(process.env.HTTPS_ENABLED ?? '1').toLowerCase()) && HTTPS_PORT > 0;
let httpsAvailable = false;

app.use(express.json({ limit: '15mb', verify: (req, _res, buf) => { req.rawBody = buf.toString('utf8'); } }));

// Izinkan aplikasi Android (Capacitor, origin https://localhost) memanggil API LAN.
app.use('/api', (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Alihkan dashboard admin HTTP ke HTTPS agar getUserMedia (kamera) diizinkan browser.
app.use((req, res, next) => {
  if (!httpsAvailable || req.secure) return next();
  if (req.path === '/admin' || req.path.startsWith('/admin/')) {
    const hostHeader = String(req.headers.host || '');
    const hostname = hostHeader.startsWith('[')
      ? hostHeader.slice(0, hostHeader.indexOf(']') + 1)
      : hostHeader.split(':')[0] || 'localhost';
    const portSuffix = HTTPS_PORT === 443 ? '' : `:${HTTPS_PORT}`;
    return res.redirect(302, `https://${hostname}${portSuffix}${req.originalUrl}`);
  }
  next();
});

function tlsAltNames() {
  const hosts = new Set(['localhost', 'ubuntu.local', os.hostname()].filter(Boolean));
  const ips = new Set(['192.168.1.123', '127.0.0.1']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const info of list || []) {
      if (info?.family === 'IPv4' && !info.internal) ips.add(info.address);
    }
  }
  return [
    ...[...hosts].map((value) => ({ type: 2, value })),
    ...[...ips].map((ip) => ({ type: 7, ip })),
  ];
}

async function ensureTlsCertificate() {
  const certDir = process.env.TLS_CERT_DIR || path.join(rootDir, 'data', 'certs');
  const keyPath = path.join(certDir, 'server.key');
  const certPath = path.join(certDir, 'server.crt');
  if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
  }
  fs.mkdirSync(certDir, { recursive: true });
  const now = Date.now();
  const pems = await selfsigned.generate([{ name: 'commonName', value: 'Absensi Karyamas' }], {
    keySize: 2048,
    algorithm: 'sha256',
    notBeforeDate: new Date(now - 24 * 60 * 60 * 1000),
    notAfterDate: new Date(now + 825 * 24 * 60 * 60 * 1000),
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames: tlsAltNames() },
    ],
  });
  fs.writeFileSync(keyPath, pems.private, { mode: 0o600 });
  fs.writeFileSync(certPath, pems.cert);
  return { key: pems.private, cert: pems.cert };
}

function hashPassword(password, salt) {
  return crypto.createHash('sha256').update(`${salt}${password}`).digest('hex');
}

function resolveFaceDescriptors(row) {
  // Sumber kebenaran adalah tabel enrollment terbaru: hanya template berstatus
  // approved yang dipublikasikan ke mobile. Data face_descriptors lama yang
  // tidak punya template approved (mis. user berstatus Belum terdaftar di
  // dashboard) tidak boleh terbawa ke mobile.
  if (!row?.employee_id && row?.id == null) return [];
  try {
    // biometric_templates.employee_id merujuk ke users.id (dipakai dashboard),
    // jadi cocokkan lewat id dulu lalu employee_id sebagai fallback.
    let tpl = row.id != null
      ? db
          .prepare(
            "SELECT embedding FROM biometric_templates WHERE employee_id = ? AND status = 'approved' ORDER BY template_version DESC LIMIT 1",
          )
          .get(row.id)
      : null;
    if (!tpl && row.employee_id) {
      tpl = db
        .prepare(
          "SELECT embedding FROM biometric_templates WHERE employee_id = ? AND status = 'approved' ORDER BY template_version DESC LIMIT 1",
        )
        .get(row.employee_id);
    }
    const embedding = tpl ? safeJson(tpl.embedding, []) : [];
    return Array.isArray(embedding) ? embedding : [];
  } catch {
    // Tabel template belum tersedia pada DB lama.
    return [];
  }
}

function publicUser(row) {
  const faceDescriptors = resolveFaceDescriptors(row);
  return {
    id: row.id,
    name: row.name,
    username: row.username,
    role: row.role,
    nip: row.nip,
    department: row.department,
    position: row.position,
    kemandoran: row.kemandoran || '',
    pattern: row.pattern || '',
    avatar: row.avatar || '',
    hasFace: Array.isArray(faceDescriptors) && faceDescriptors.length > 0,
    faceCount: Array.isArray(faceDescriptors) ? faceDescriptors.length : 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function syncUser(row) {
  return {
    ...publicUser(row),
    passwordHash: row.password_hash,
    passwordSalt: row.password_salt,
    faceDescriptors: resolveFaceDescriptors(row),
  };
}

function safeJson(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function timestamp() {
  return new Date().toISOString();
}

function validateDescriptors(faceDescriptors) {
  if (faceDescriptors == null) return [];
  if (!Array.isArray(faceDescriptors)) throw new Error('faceDescriptors harus berupa array');
  return faceDescriptors.map((d) => {
    if (!Array.isArray(d) || d.length !== 128 || d.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
      throw new Error('Setiap face descriptor harus terdiri dari 128 angka');
    }
    return d;
  });
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, time: timestamp(), service: 'absensi-face-recognition' });
});

function getSetting(key, fallback) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSetting(key, value) {
  db.prepare(
    'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  ).run(key, String(value), timestamp());
  return String(value);
}

function geofenceEnabled() {
  return getSetting('geofenceEnabled', 'true') !== 'false';
}

function publicLocation(row) {
  return {
    id: row.id,
    name: row.name,
    lat: row.lat,
    lng: row.lng,
    radius: row.radius,
    note: row.note || '',
    active: Boolean(row.active),
  };
}

// Tarik semua data untuk sinkronisasi manual aplikasi mobile
app.get('/api/sync', (_req, res) => {
  const rows = db.prepare('SELECT * FROM users ORDER BY id ASC').all();
  const locations = db.prepare('SELECT * FROM locations ORDER BY active DESC, name ASC').all();
  res.json({
    serverTime: timestamp(),
    users: rows.map(syncUser),
    locations: locations.map(publicLocation),
    settings: {
      geofenceEnabled: geofenceEnabled(),
    },
  });
});

app.get('/api/settings', requireAdmin, (_req, res) => {
  res.json({ geofenceEnabled: geofenceEnabled() });
});

app.put('/api/settings', requireAdmin, (req, res) => {
  const { geofenceEnabled: enabled } = req.body || {};
  if (typeof enabled !== 'boolean') {
    return res.status(422).json({ error: 'geofenceEnabled harus boolean' });
  }
  setSetting('geofenceEnabled', enabled ? 'true' : 'false');
  res.json({ geofenceEnabled: enabled });
});

app.get('/api/locations', requireAdmin, (_req, res) => {
  const rows = db.prepare('SELECT * FROM locations ORDER BY active DESC, name ASC').all();
  res.json({ locations: rows.map(publicLocation) });
});

// Dashboard admin mengirim seluruh daftar titik geofence sekaligus.
app.put('/api/locations', requireAdmin, (req, res) => {
  try {
    const list = req.body?.locations;
    if (!Array.isArray(list)) return res.status(422).json({ error: 'locations harus berupa array' });

    const clean = list.map((item) => {
      const id = String(item?.id || '').trim();
      const name = String(item?.name || '').trim();
      const lat = Number(item?.lat);
      const lng = Number(item?.lng);
      const radius = Number(item?.radius ?? 100);
      if (!id || !name) throw new Error('Setiap lokasi wajib punya id dan nama');
      if (!Number.isFinite(lat) || Math.abs(lat) > 90) throw new Error(`Latitude ${name} tidak valid`);
      if (!Number.isFinite(lng) || Math.abs(lng) > 180) throw new Error(`Longitude ${name} tidak valid`);
      if (!Number.isFinite(radius) || radius <= 0) throw new Error(`Radius ${name} tidak valid`);
      return {
        id,
        name,
        lat,
        lng,
        radius,
        note: String(item?.note || '').trim(),
        active: item?.active ? 1 : 0,
      };
    });

    const now = timestamp();
    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM locations').run();
      const insert = db.prepare(
        'INSERT INTO locations (id, name, lat, lng, radius, note, active, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      );
      for (const item of clean) {
        insert.run(item.id, item.name, item.lat, item.lng, item.radius, item.note, item.active, now);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const rows = db.prepare('SELECT * FROM locations ORDER BY active DESC, name ASC').all();
    res.json({ locations: rows.map(publicLocation) });
  } catch (err) {
    res.status(422).json({ error: err.message || 'Gagal menyimpan lokasi' });
  }
});

app.get('/api/users', requireAdmin, (_req, res) => {
  const rows = db.prepare('SELECT * FROM users ORDER BY id DESC').all();
  res.json({ users: rows.map(publicUser) });
});

app.post('/api/users', requireAdmin, (req, res) => {
  try {
    const {
      name,
      username,
      password,
      role = 'personal',
      nip = '',
      department = '',
      position = '',
      kemandoran = '',
      pattern = '',
      avatar = '',
      faceDescriptors = [],
    } = req.body || {};

    const rawName = String(name || '').trim();
    if (!rawName) return res.status(422).json({ error: 'Nama wajib diisi' });
    if (!['personal', 'petugas'].includes(role)) return res.status(422).json({ error: 'Role tidak valid' });

    // Username tidak lagi diisi dari dashboard: turunkan dari nama dan pastikan unik.
    let normalizedUsername = String(username || '').trim().toLowerCase();
    if (!normalizedUsername) {
      const base = rawName
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^a-z0-9]+/g, '.')
        .replace(/^\.+|\.+$/g, '') || 'karyawan';
      normalizedUsername = base;
      let suffix = 2;
      while (db.prepare('SELECT id FROM users WHERE username = ?').get(normalizedUsername)) {
        normalizedUsername = `${base}.${suffix}`;
        suffix += 1;
      }
    } else {
      const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(normalizedUsername);
      if (existing) return res.status(409).json({ error: 'Username sudah dipakai' });
    }

    // Password tidak dipakai untuk login lagi; bila tidak dikirim, buat acak agar kolom tetap valid.
    const plainPassword =
      password != null && String(password).length ? String(password) : crypto.randomBytes(18).toString('hex');
    if (plainPassword.length < 4) return res.status(422).json({ error: 'Password minimal 4 karakter' });

    const descriptors = validateDescriptors(faceDescriptors);
    const salt = crypto.randomBytes(16).toString('hex');
    const pwHash = hashPassword(plainPassword, salt);
    const now = timestamp();

    const info = db
      .prepare(
        `INSERT INTO users (name, username, password_hash, password_salt, role, nip, department, position, kemandoran, pattern, avatar, face_descriptors, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        rawName,
        normalizedUsername,
        pwHash,
        salt,
        role,
        String(nip || '').trim(),
        String(department || '').trim(),
        String(position || '').trim(),
        String(kemandoran || '').trim(),
        String(pattern || ''),
        String(avatar || ''),
        JSON.stringify(descriptors),
        now,
        now
      );

    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json({ user: publicUser(row) });
  } catch (err) {
    res.status(422).json({ error: err.message || 'Gagal menyimpan pengguna' });
  }
});

app.put('/api/users/:id', requireAdmin, (req, res) => {
  try {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!row) return res.status(404).json({ error: 'Pengguna tidak ditemukan' });

    const body = req.body || {};
    const now = timestamp();
    let username = row.username;
    if (body.username != null && String(body.username).trim()) {
      username = String(body.username).trim().toLowerCase();
      const dup = db.prepare('SELECT id FROM users WHERE username = ? AND id != ?').get(username, id);
      if (dup) return res.status(409).json({ error: 'Username sudah dipakai' });
    }

    const descriptors =
      body.faceDescriptors != null ? validateDescriptors(body.faceDescriptors) : safeJson(row.face_descriptors, []);

    let passwordHash = row.password_hash;
    let passwordSalt = row.password_salt;
    if (body.password != null && String(body.password).length > 0) {
      if (String(body.password).length < 4) return res.status(422).json({ error: 'Password minimal 4 karakter' });
      passwordSalt = crypto.randomBytes(16).toString('hex');
      passwordHash = hashPassword(String(body.password), passwordSalt);
    }

    db.prepare(
      `UPDATE users SET name = ?, username = ?, password_hash = ?, password_salt = ?, role = ?, nip = ?, department = ?,
       position = ?, kemandoran = ?, pattern = ?, avatar = ?, face_descriptors = ?, updated_at = ? WHERE id = ?`
    ).run(
      body.name != null ? String(body.name).trim() : row.name,
      username,
      passwordHash,
      passwordSalt,
      body.role != null && ['personal', 'petugas'].includes(body.role) ? body.role : row.role,
      body.nip != null ? String(body.nip).trim() : row.nip,
      body.department != null ? String(body.department).trim() : row.department,
      body.position != null ? String(body.position).trim() : row.position,
      body.kemandoran != null ? String(body.kemandoran).trim() : (row.kemandoran || ''),
      body.pattern != null ? String(body.pattern) : row.pattern,
      body.avatar != null ? String(body.avatar) : row.avatar,
      JSON.stringify(descriptors),
      now,
      id
    );

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    res.json({ user: publicUser(updated) });
  } catch (err) {
    res.status(422).json({ error: err.message || 'Gagal mengubah pengguna' });
  }
});

app.delete('/api/users/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Pengguna tidak ditemukan' });
  db.prepare('DELETE FROM attendance WHERE user_id = ?').run(id);
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  res.json({ ok: true });
});

app.get('/api/attendance', requireAdmin, (req, res) => {
  const { date, username, limit } = req.query;
  const clauses = [];
  const params = [];
  if (date) {
    clauses.push('date = ?');
    params.push(String(date));
  }
  if (username) {
    clauses.push('username = ?');
    params.push(String(username).trim().toLowerCase());
  }
  let sql = 'SELECT * FROM attendance';
  if (clauses.length) sql += ` WHERE ${clauses.join(' AND ')}`;
  sql += ' ORDER BY timestamp DESC';
  const max = Number(limit || 100);
  sql += ` LIMIT ${Number.isFinite(max) && max > 0 ? Math.min(max, 500) : 100}`;
  const rows = db.prepare(sql).all(...params);
  res.json({
    attendance: rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      username: r.username,
      name: r.name,
      type: r.type,
      date: r.date,
      timestamp: r.timestamp,
      matchScore: r.match_score,
      device: r.device,
      photo: r.photo || '',
      lat: r.lat,
      lng: r.lng,
      accuracy: r.accuracy,
      geofence: r.geofence || '',
    })),
  });
});

app.post('/api/attendance', async (req, res) => {
  try {
    const body = req.body || {};
    const { username, type } = body;
    if (!username) return res.status(422).json({ error: 'Username wajib diisi' });
    if (!['in', 'out'].includes(type)) return res.status(422).json({ error: 'Tipe absensi tidak valid' });
    const photo = typeof body.photo === 'string' ? body.photo.trim() : '';
    if (photo) {
      if (!/^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(photo)) {
        return res.status(422).json({ error: 'Format foto wajah absensi tidak valid' });
      }
      if (photo.length > 600000) {
        return res.status(422).json({ error: 'Foto wajah absensi terlalu besar' });
      }
    }

    const normalizedUsername = String(username).trim().toLowerCase();
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(normalizedUsername);
    const users = db.prepare('SELECT * FROM users').all().map((row) => ({
      ...row,
      faceDescriptors: resolveFaceDescriptors(row),
    }));
    const existingRows = db
      .prepare('SELECT id, event_uuid, username, date, type FROM attendance WHERE username = ? OR (event_uuid IS NOT NULL AND event_uuid = ?) ORDER BY id ASC')
      .all(normalizedUsername, String(body.eventUuid || ''));
    const locations = db.prepare('SELECT * FROM locations ORDER BY active DESC, name ASC').all();
    const now = new Date();
    const offlineTtlHours = Number(getSetting('offline_ttl_hours', '72'));
    const maxEventAgeMs = (Number.isFinite(offlineTtlHours) && offlineTtlHours > 0 ? offlineTtlHours : 72) * 3600 * 1000;

    const rawEventUuid = String(body.eventUuid || '').trim();
    if (rawEventUuid) {
      const existingEvent = db.prepare('SELECT * FROM attendance WHERE event_uuid = ?').get(rawEventUuid);
      if (existingEvent) {
        if (String(existingEvent.username || '').toLowerCase() !== normalizedUsername || existingEvent.type !== type) {
          return res.status(422).json({ error: 'eventUuid sudah digunakan untuk absensi lain.' });
        }
        return res.status(200).json({
          duplicate: true,
          attendance: {
            id: existingEvent.id,
            userId: existingEvent.user_id,
            username: existingEvent.username,
            name: existingEvent.name,
            type: existingEvent.type,
            date: existingEvent.date,
            timestamp: existingEvent.timestamp,
            matchScore: existingEvent.match_score,
            device: existingEvent.device || '',
            photo: existingEvent.photo || '',
            lat: existingEvent.lat,
            lng: existingEvent.lng,
            accuracy: existingEvent.accuracy,
            geofence: existingEvent.geofence || '',
          },
        });
      }
    }

    const result = await validateAttendanceSubmission({
      body,
      user,
      users,
      existingRows,
      locations,
      geofenceEnabled: geofenceEnabled(),
      now,
      maxEventAgeMs,
    });
    if (!result.ok) {
      const failed = Object.fromEntries(
        Object.entries(result.validations || {})
          .filter(([, value]) => value && value.ok === false)
          .map(([key, value]) => [key, value.reason || 'gagal']),
      );
      console.warn(`[attendance] rejected ${normalizedUsername} ${type}: ${result.error}`, JSON.stringify(failed));
      return res.status(422).json({
        error: result.error || 'Validasi absensi gagal',
        validations: result.validations,
      });
    }

    const normalized = result.normalized;
    const matchScore =
      Number.isFinite(Number(body.matchScore)) ? Number(body.matchScore) : result.validations.faceRecognition.score;
    const info = db
      .prepare(
        `INSERT INTO attendance
         (user_id, username, name, type, date, timestamp, match_score, device, photo, lat, lng, accuracy, geofence,
          event_uuid, device_id, client_event_at, resolution_status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'validated', ?)`
      )
      .run(
        user.id,
        user.username,
        user.name,
        type,
        normalized.date,
        normalized.timestamp,
        matchScore,
        String(body.device || ''),
        photo,
        normalized.lat,
        normalized.lng,
        normalized.accuracy,
        normalized.geofence,
        normalized.eventUuid,
        String(body.deviceId || body.device || ''),
        normalized.clientEventAt,
        timestamp()
      );

    const attendanceId = Number(info.lastInsertRowid);
    // Fraud check otomatis di latar belakang untuk absensi baru dari mobile:
    // kotak wajah diambil dari frame bukti, descriptor dari payload absensi.
    const evidenceFrames = Array.isArray(body.evidence) ? body.evidence : [];
    const hasFaceBox = evidenceFrames.some((frame) => frame?.box);
    if (hasFaceBox) {
      scheduleAutoFraudCheck({
        attendanceId,
        descriptor: Array.isArray(body.descriptor) ? body.descriptor : null,
        evidence: evidenceFrames,
        faceCount: 1,
      });
    }
    // Local AI selalu aktif: periksa foto absensi baru secara otomatis di
    // latar belakang (hanya untuk absensi hari ini).
    if (photo) scheduleAutoLocalAiCheck({ attendanceId });

    res.status(201).json({
      attendance: {
        id: info.lastInsertRowid,
        userId: user.id,
        username: user.username,
        name: user.name,
        type,
        date: normalized.date,
        timestamp: normalized.timestamp,
        matchScore,
        device: String(body.device || ''),
        photo,
        lat: normalized.lat,
        lng: normalized.lng,
        accuracy: normalized.accuracy,
        geofence: normalized.geofence,
      },
      validations: result.validations,
    });
  } catch (err) {
    res.status(422).json({ error: err.message || 'Gagal menyimpan absensi' });
  }
});

app.get('/api/stats', requireAdmin, (_req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const users = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  const withFace = db
    .prepare("SELECT COUNT(*) AS c FROM users WHERE face_descriptors IS NOT NULL AND face_descriptors != '[]'")
    .get().c;
  const todayCount = db.prepare('SELECT COUNT(*) AS c FROM attendance WHERE date = ?').get(today).c;
  const totalAttendance = db.prepare('SELECT COUNT(*) AS c FROM attendance').get().c;
  res.json({ users, withFace, todayAttendance: todayCount, totalAttendance });
});

app.use('/api/admin', adminRouter);
app.use('/api/device', deviceRouter);

const releaseDir = path.join(rootDir, 'release');
if (fs.existsSync(releaseDir)) {
  app.use('/release', express.static(releaseDir));
}

// Versi aplikasi terbaru yang tersedia untuk diunduh dari folder release.
app.get('/api/app-version', (_req, res) => {
  try {
    const files = fs.existsSync(releaseDir) ? fs.readdirSync(releaseDir) : [];
    const apks = files
      .map((file) => {
        const m = file.match(/^absensi-karyamas-(\d+\.\d+\.\d+)\.apk$/);
        return m ? { file, version: m[1] } : null;
      })
      .filter(Boolean)
      .sort((a, b) => {
        const pa = a.version.split('.').map(Number);
        const pb = b.version.split('.').map(Number);
        for (let i = 0; i < 3; i += 1) {
          if (pa[i] !== pb[i]) return pa[i] - pb[i];
        }
        return 0;
      });
    const latest = apks[apks.length - 1] || null;
    res.json({ latest: latest?.version || null, url: latest ? `/release/${latest.file}` : null });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get(/^\/(?!api\/).*/, (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res.status(503).send('Frontend belum dibuild. Jalankan "npm run build" terlebih dahulu.');
  });
}

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Endpoint tidak ditemukan' });
  res.status(404).send('Not found');
});

async function start() {
  if (HTTPS_ENABLED) {
    try {
      const creds = await ensureTlsCertificate();
      const httpsServer = https.createServer(creds, app);
      await new Promise((resolve, reject) => {
        httpsServer.once('error', reject);
        httpsServer.listen(HTTPS_PORT, HOST, () => {
          httpsAvailable = true;
          httpsServer.on('error', (err) => console.error(`HTTPS error: ${err.message}`));
          resolve();
        });
      });
      console.log(`Absensi HTTPS berjalan di https://${HOST}:${HTTPS_PORT}`);
    } catch (err) {
      console.error(`HTTPS gagal berjalan: ${err.message}`);
    }
  }
  return new Promise((resolve) => {
    const server = app.listen(PORT, HOST, () => {
      console.log(`Absensi server berjalan di http://${HOST}:${PORT}`);
      resolve(server);
    });
  });
}

export { app, start };

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  start().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
