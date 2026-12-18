import express from 'express';
import crypto from 'node:crypto';
import db from '../db.js';
import { logAudit } from './audit.js';
import { getOfflineTtlHours, ensureLatestPackage, getPackageSince, ensurePackageKeys } from './packageService.js';

const router = express.Router();
const now = () => new Date().toISOString();
const TIMESTAMP_WINDOW_MS = Math.max(10, Number(process.env.DEVICE_TIMESTAMP_WINDOW_MS || 300000));

function sha256hex(value) {
  return crypto.createHash('sha256').update(value || '').digest('hex');
}

export function normalizeDevicePublicKey(input) {
  const raw = String(input || '').trim();
  if (!raw) throw new Error('publicKey wajib diisi');
  let key;
  if (raw.includes('BEGIN PUBLIC KEY')) {
    key = crypto.createPublicKey(raw);
  } else {
    const der = Buffer.from(raw, 'base64');
    key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
  }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('publicKey harus ECDSA P-256 (prime256v1)');
  }
  return key.export({ type: 'spki', format: 'pem' });
}

export function deviceCanonicalString(req) {
  return [
    req.method.toUpperCase(),
    req.originalUrl,
    String(req.headers['x-device-timestamp'] || ''),
    String(req.headers['x-device-nonce'] || ''),
    sha256hex(req.rawBody || ''),
  ].join('\n');
}

export function requireDevice(req, res, next) {
  try {
    const deviceId = String(req.headers['x-device-id'] || '').trim();
    const timestamp = String(req.headers['x-device-timestamp'] || '').trim();
    const nonce = String(req.headers['x-device-nonce'] || '').trim();
    const signature = String(req.headers['x-device-signature'] || '').trim();
    if (!deviceId || !timestamp || !nonce || !signature) {
      return res.status(401).json({ error: 'Header autentikasi perangkat tidak lengkap' });
    }
    const ts = Number(timestamp);
    if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > TIMESTAMP_WINDOW_MS) {
      return res.status(401).json({ error: 'Timestamp perangkat di luar jendela yang diizinkan' });
    }
    if (nonce.length < 8 || nonce.length > 128) return res.status(401).json({ error: 'Nonce perangkat tidak valid' });
    const device = db.prepare('SELECT * FROM devices WHERE id = ?').get(deviceId);
    if (!device) return res.status(401).json({ error: 'Perangkat tidak terdaftar' });
    if (device.status === 'revoked') {
      logAudit({ actorType: 'device', actorId: deviceId, action: 'device.request.revoked', targetType: 'device', targetId: deviceId, req });
      return res.status(403).json({ error: 'device_revoked' });
    }
    if (device.status !== 'approved') return res.status(403).json({ error: 'device_pending_approval' });
    const canonical = deviceCanonicalString(req);
    const ok = crypto.verify('sha256', Buffer.from(canonical, 'utf8'), { key: device.public_key, dsaEncoding: 'der' }, Buffer.from(signature, 'base64'));
    if (!ok) return res.status(401).json({ error: 'Signature perangkat tidak valid' });
    try {
      db.prepare('INSERT INTO device_nonces (device_id, nonce, seen_at) VALUES (?, ?, ?)').run(deviceId, nonce, now());
    } catch {
      return res.status(401).json({ error: 'Nonce replay terdeteksi' });
    }
    db.prepare("DELETE FROM device_nonces WHERE seen_at < ?").run(new Date(Date.now() - Math.max(TIMESTAMP_WINDOW_MS * 2, 600000)).toISOString());
    db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(now(), deviceId);
    req.device = device;
    next();
  } catch (err) {
    res.status(401).json({ error: err.message || 'Autentikasi perangkat gagal' });
  }
}

router.post('/register', (req, res) => {
  try {
    const deviceId = String(req.body?.deviceId || '').trim();
    const name = String(req.body?.name || '').trim();
    const ownerType = String(req.body?.ownerType || 'personal');
    const ownerLabel = String(req.body?.ownerLabel || '').trim();
    if (!/^[A-Za-z0-9_.:-]{8,80}$/.test(deviceId)) return res.status(422).json({ error: 'deviceId tidak valid' });
    if (!name || name.length > 80) return res.status(422).json({ error: 'Nama perangkat wajib diisi (maks 80 karakter)' });
    if (!['company', 'personal'].includes(ownerType)) return res.status(422).json({ error: 'ownerType harus company atau personal' });
    const publicKey = normalizeDevicePublicKey(req.body?.publicKey);
    const platformInfo = JSON.stringify(req.body?.platformInfo || {});
    const appVersion = String(req.body?.appVersion || '').trim();
    const existing = db.prepare('SELECT * FROM devices WHERE id = ?').get(deviceId);
    if (existing) {
      if (existing.public_key === publicKey) {
        return res.status(200).json({ device: { id: existing.id, status: existing.status, name: existing.name, ownerType: existing.owner_type } });
      }
      return res.status(409).json({ error: 'deviceId sudah terdaftar dengan kunci berbeda' });
    }
    const ts = now();
    db.prepare(
      `INSERT INTO devices (id, name, owner_type, owner_label, public_key, key_algorithm, platform_info, app_version, status, registered_at)
       VALUES (?, ?, ?, ?, ?, 'ECDSA_P256_SHA256', ?, ?, 'pending_approval', ?)`
    ).run(deviceId, name, ownerType, ownerLabel, publicKey, platformInfo, appVersion, ts);
    logAudit({ actorType: 'device', actorId: deviceId, action: 'device.register', targetType: 'device', targetId: deviceId, details: { ownerType }, req });
    res.status(201).json({ device: { id: deviceId, status: 'pending_approval', name, ownerType } });
  } catch (err) {
    res.status(422).json({ error: err.message || 'Registrasi perangkat gagal' });
  }
});

router.get('/package-public-key', (_req, res) => {
  const keys = ensurePackageKeys();
  res.json({ signAlgorithm: 'ed25519', publicKeyPem: keys.publicKeyPem });
});

router.get('/config', requireDevice, (req, res) => {
  const pkg = ensureLatestPackage(`device:${req.device.id}`);
  const models = ensureLatestPackage().manifest.modelRegistry;
  res.json({
    serverTime: now(),
    device: {
      id: req.device.id,
      name: req.device.name,
      ownerType: req.device.owner_type,
      status: req.device.status,
      offlineTtlHours: getOfflineTtlHours(req.device),
    },
    compliance: {
      offlineTtlHours: getOfflineTtlHours(req.device),
      offlineExpiryBehavior: 'lock_identification_preserve_pending_attendance_require_revalidation',
      kioskModeRequired: false,
    },
    packageVersion: pkg.packageVersion,
    modelRegistry: models,
  });
});

router.get('/template-package', requireDevice, (req, res) => {
  const since = req.query.since != null ? Number(req.query.since) : 0;
  if (!Number.isFinite(since) || since < 0) return res.status(422).json({ error: 'since harus angka >= 0' });
  const pkg = getPackageSince(since, `device:${req.device.id}`);
  db.prepare('UPDATE devices SET last_sync_at = ? WHERE id = ?').run(now(), req.device.id);
  if (!pkg.upToDate) {
    logAudit({ actorType: 'device', actorId: req.device.id, action: 'device.template_package.fetch', targetType: 'template_package', targetId: pkg.packageVersion, details: { since, fullSnapshot: Boolean(pkg.fullSnapshot) }, req });
  }
  res.json(pkg);
});

router.post('/attendance/batch', requireDevice, (req, res) => {
  try {
    const clientBatchId = String(req.body?.clientBatchId || '').trim();
    if (!/^[A-Za-z0-9_.:-]{8,80}$/.test(clientBatchId)) return res.status(422).json({ error: 'clientBatchId tidak valid' });
    const events = req.body?.events;
    if (!Array.isArray(events) || events.length === 0 || events.length > 500) return res.status(422).json({ error: 'events harus array 1-500 event' });
    const existing = db.prepare('SELECT * FROM attendance_batches WHERE batch_uuid = ?').get(clientBatchId);
    if (existing) {
      if (existing.device_id !== req.device.id) return res.status(409).json({ error: 'clientBatchId sudah dipakai perangkat lain' });
      return res.status(200).json({ ...JSON.parse(existing.ack_json), idempotentReplay: true });
    }
    const ts = now();
    const results = [];
    db.exec('BEGIN');
    let batchId;
    try {
      const bi = db.prepare("INSERT INTO attendance_batches (batch_uuid, device_id, status, event_count, ack_json, received_at) VALUES (?, ?, 'processing', ?, '{}', ?)").run(clientBatchId, req.device.id, events.length, ts);
      batchId = bi.lastInsertRowid;
      for (const ev of events) {
        const eventUuid = String(ev?.eventUuid || '').trim();
        if (!/^[A-Za-z0-9_.:-]{8,80}$/.test(eventUuid)) { results.push({ eventUuid, status: 'rejected', reason: 'invalid_event_uuid' }); continue; }
        const type = String(ev?.type || '');
        if (!['in', 'out'].includes(type)) { results.push({ eventUuid, status: 'rejected', reason: 'invalid_type' }); continue; }
        const eventAt = String(ev?.eventAt || '');
        const parsed = Date.parse(eventAt);
        if (!Number.isFinite(parsed)) { results.push({ eventUuid, status: 'rejected', reason: 'invalid_event_at' }); continue; }
        const employeeCode = String(ev?.employeeId || '').trim();
        const user = db.prepare('SELECT * FROM users WHERE employee_id = ?').get(employeeCode);
        if (!user) { results.push({ eventUuid, status: 'rejected', reason: 'employee_not_found' }); continue; }
        if (!user.active) { results.push({ eventUuid, status: 'rejected', reason: 'employee_inactive' }); continue; }
        const dup = db.prepare('SELECT * FROM attendance WHERE event_uuid = ?').get(eventUuid);
        if (dup) {
          results.push({ eventUuid, status: 'duplicate', attendanceId: dup.id, resolutionStatus: dup.resolution_status || 'legacy' });
          continue;
        }
        const iso = new Date(parsed).toISOString();
        const date = iso.slice(0, 10);
        const conflict = db.prepare(
          "SELECT id, event_uuid, device_id FROM attendance WHERE user_id = ? AND date = ? AND type = ? AND COALESCE(resolution_status,'legacy') != 'rejected' ORDER BY id LIMIT 1"
        ).get(user.id, date, type);
        const resolutionStatus = conflict ? 'conflict_pending_review' : 'accepted';
        const note = conflict ? `conflicting event ${conflict.event_uuid || 'legacy#' + conflict.id} from device ${conflict.device_id || 'legacy'}` : '';
        const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);
        const info = db.prepare(
          `INSERT INTO attendance (user_id, username, name, type, date, timestamp, match_score, device, photo, lat, lng, accuracy, geofence, created_at, event_uuid, device_id, client_event_at, batch_id, resolution_status, conflict_note)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          user.id, user.username, user.name, type, date, iso, num(ev?.matchScore), String(ev?.device || req.device.name || ''),
          num(ev?.lat), num(ev?.lng), num(ev?.accuracy), ts, eventUuid, req.device.id, iso, batchId, resolutionStatus, note
        );
        results.push({ eventUuid, status: resolutionStatus, attendanceId: info.lastInsertRowid, resolutionStatus, ...(conflict ? { conflictWith: conflict.event_uuid || `legacy#${conflict.id}` } : {}) });
      }
      const ack = { clientBatchId, deviceId: req.device.id, serverTime: now(), results };
      db.prepare("UPDATE attendance_batches SET status = 'processed', ack_json = ? WHERE id = ?").run(JSON.stringify(ack), batchId);
      db.prepare('UPDATE devices SET last_sync_at = ? WHERE id = ?').run(now(), req.device.id);
      db.exec('COMMIT');
      logAudit({ actorType: 'device', actorId: req.device.id, action: 'device.attendance_batch.processed', targetType: 'attendance_batch', targetId: clientBatchId, details: { count: events.length, conflicts: results.filter((r) => r.status === 'conflict_pending_review').length, rejected: results.filter((r) => r.status === 'rejected').length }, req });
      res.status(201).json(ack);
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } catch (err) {
    res.status(422).json({ error: err.message || 'Batch attendance gagal diproses' });
  }
});

export default router;
