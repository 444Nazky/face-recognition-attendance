import express from 'express';
import crypto from 'node:crypto';
import db from '../db.js';
import { logAudit } from './audit.js';
import { loginAdmin, logoutAdmin, requireAdmin, requireCsrf, requirePermission, sessionInfo, publicAdmin } from './auth.js';
import { getOfflineTtlHours, setSetting, ensureLatestPackage, buildNewPackage, getSetting, touchPackageAfterMutation } from './packageService.js';
import { decodeImageDataUrl, inferFraudPadScores } from '../validation/antispoof.js';
import { computeDHash, hammingDistanceHex, evaluateFraudCheck, DHASH_NEAR_MAX } from '../validation/fraudCheck.js';
import { isDescriptorValid, cosineSimilarity, scoreFromSimilarity } from '../validation/faceRecognition.js';

const router = express.Router();
const now = () => new Date().toISOString();
const POSES = ['front', 'left', 'right'];
const safeJson = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };

function enrollmentEnabled() {
  const raw = process.env.BIOMETRIC_ENROLLMENT_ENABLED;
  if (raw != null) return !['0', 'false', 'off'].includes(String(raw).toLowerCase());
  return process.env.NODE_ENV !== 'production';
}
function configuredEnrollmentModel() {
  return process.env.BIOMETRIC_ENROLLMENT_MODEL || 'experimental-browser-faceapi-128';
}

router.post('/login', loginAdmin);
router.use(requireAdmin);
router.get('/session', sessionInfo);
router.post('/logout', requireCsrf, logoutAdmin);
router.use((req, res, next) => (['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? next() : requireCsrf(req, res, next)));

function employeePublic(row) {
  const tpl = db.prepare("SELECT * FROM biometric_templates WHERE employee_id = ? AND status = 'approved' ORDER BY template_version DESC LIMIT 1").get(row.id);
  return {
    id: row.id,
    employeeId: row.employee_id || row.nip || `EMP-${row.id}`,
    name: row.name,
    username: row.username,
    nip: row.nip || '',
    role: row.role,
    department: row.department || '',
    departmentId: row.department_id || null,
    position: row.position || '',
    kemandoran: row.kemandoran || '',
    position: row.position || '',
    active: Boolean(row.active),
    enrollmentStatus: row.enrollment_status || 'not_enrolled',
    currentTemplateVersion: row.current_template_version || 0,
    hasFace: Boolean(row.current_template_version) || (row.enrollment_status === 'approved'),
    templateVersion: tpl?.template_version || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function capturePublic(row) {
  return {
    pose: row.pose,
    qualityScore: row.quality_score,
    passed: Boolean(row.passed),
    failureReason: row.failure_reason || '',
    hasDescriptor: Boolean(row.descriptor),
    capturedAt: row.captured_at,
  };
}

function sessionPublic(row) {
  const captures = db.prepare('SELECT * FROM enrollment_captures WHERE session_id = ? ORDER BY CASE pose WHEN \'front\' THEN 1 WHEN \'left\' THEN 2 ELSE 3 END').all(row.id);
  return {
    id: row.id,
    employeeId: row.employee_id,
    createdByAdminId: row.created_by_admin_id,
    consentRecordId: row.consent_record_id,
    modelId: row.model_id,
    dimension: row.dimension,
    status: row.status,
    reviewNotes: row.review_notes || '',
    rejectionReason: row.rejection_reason || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    reviewedByAdminId: row.reviewed_by_admin_id,
    reviewedAt: row.reviewed_at,
    captures: captures.map(capturePublic),
  };
}

function buildEmployeePayload(body) {
  const name = String(body?.name || '').trim();
  if (!name) throw Object.assign(new Error('Nama karyawan wajib diisi'), { status: 422 });
  const employeeId = String(body?.employeeId || '').trim() || `EMP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  if (!/^[A-Za-z0-9_.-]{2,40}$/.test(employeeId)) throw Object.assign(new Error('Employee ID tidak valid'), { status: 422 });
  let departmentName = String(body?.department || '').trim();
  let departmentId = body?.departmentId != null && body.departmentId !== '' ? Number(body.departmentId) : null;
  if (departmentId != null) {
    if (!Number.isInteger(departmentId) || departmentId <= 0) throw Object.assign(new Error('Department ID tidak valid'), { status: 422 });
    const dept = db.prepare('SELECT * FROM departments WHERE id = ?').get(departmentId);
    if (!dept) throw Object.assign(new Error('Kebun/Divisi tidak ditemukan'), { status: 404 });
    departmentName = dept.name;
  } else if (departmentName) {
    let dept = db.prepare('SELECT * FROM departments WHERE name = ? COLLATE NOCASE').get(departmentName);
    if (!dept) {
      const info = db.prepare('INSERT INTO departments (name, created_at) VALUES (?, ?)').run(departmentName, now());
      dept = { id: info.lastInsertRowid, name: departmentName };
    }
    departmentId = dept.id;
    departmentName = dept.name;
  }
  return {
    name,
    employeeId,
    departmentName,
    departmentId,
    nip: String(body?.nip || '').trim(),
    position: String(body?.position || '').trim(),
    kemandoran: String(body?.kemandoran || '').trim(),
    active: body?.active === false ? 0 : 1,
  };
}

function usernameFor(name, excludeId = null) {
  const base = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '') || 'karyawan';
  let username = base;
  let suffix = 2;
  while (true) {
    const row = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (!row || row.id === excludeId) return username;
    username = `${base}.${suffix++}`;
  }
}

function sendError(res, err, fallback = 'Permintaan gagal') {
  const status = err?.status || 422;
  return res.status(status).json({ error: err?.message || fallback });
}

// --- Employees & departments ---
router.get('/departments', requirePermission('employees.read'), (_req, res) => {
  res.json({ departments: db.prepare('SELECT id, name, created_at AS createdAt FROM departments ORDER BY name').all() });
});
router.post('/departments', requirePermission('employees.write'), (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) throw Object.assign(new Error('Nama departemen wajib diisi'), { status: 422 });
    const existing = db.prepare('SELECT * FROM departments WHERE name = ? COLLATE NOCASE').get(name);
    if (existing) return res.status(200).json({ department: { id: existing.id, name: existing.name, createdAt: existing.created_at } });
    const info = db.prepare('INSERT INTO departments (name, created_at) VALUES (?, ?)').run(name, now());
    logAudit({ actorType: 'admin', actorId: req.admin.id, action: 'department.create', targetType: 'department', targetId: info.lastInsertRowid, details: { name }, req });
    res.status(201).json({ department: { id: info.lastInsertRowid, name, createdAt: now() } });
  } catch (err) { sendError(res, err); }
});

router.get('/employees', requirePermission('employees.read'), (req, res) => {
  const q = String(req.query.search || '').trim().toLowerCase();
  const rows = db.prepare('SELECT * FROM users ORDER BY id DESC').all();
  const filtered = q ? rows.filter((r) => [r.name, r.employee_id, r.nip, r.department, r.username, r.position, r.kemandoran].some((v) => String(v || '').toLowerCase().includes(q))) : rows;
  res.json({ employees: filtered.map(employeePublic) });
});

router.get('/employees/:id', requirePermission('employees.read'), (req, res) => {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Karyawan tidak ditemukan' });
  res.json({ employee: employeePublic(row) });
});

router.post('/employees', requirePermission('employees.write'), (req, res) => {
  try {
    const p = buildEmployeePayload(req.body);
    const dup = db.prepare('SELECT id FROM users WHERE employee_id = ?').get(p.employeeId);
    if (dup) throw Object.assign(new Error('Employee ID sudah dipakai'), { status: 409 });
    const username = usernameFor(p.name);
    const salt = crypto.randomBytes(16).toString('hex');
    const randomPw = crypto.randomBytes(18).toString('hex');
    const pwHash = crypto.createHash('sha256').update(`${salt}${randomPw}`).digest('hex');
    const ts = now();
    const info = db.prepare(
      `INSERT INTO users (name, username, password_hash, password_salt, role, nip, department, position, kemandoran, pattern, avatar, face_descriptors, created_at, updated_at, employee_id, active, department_id, enrollment_status, current_template_version)
       VALUES (?, ?, ?, ?, 'personal', ?, ?, ?, ?, '', '', '[]', ?, ?, ?, ?, ?, 'not_enrolled', 0)`
    ).run(p.name, username, pwHash, salt, p.nip, p.departmentName, p.position, p.kemandoran, ts, ts, p.employeeId, p.active, p.departmentId);
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
    logAudit({ actorType: 'admin', actorId: req.admin.id, action: 'employee.create', targetType: 'employee', targetId: row.id, details: { employeeId: p.employeeId, departmentId: p.departmentId, position: p.position, kemandoran: p.kemandoran }, req });
    res.status(201).json({ employee: employeePublic(row) });
  } catch (err) { sendError(res, err); }
});

router.put('/employees/:id', requirePermission('employees.write'), (req, res) => {
  try {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!row) return res.status(404).json({ error: 'Karyawan tidak ditemukan' });
    const body = req.body || {};
    const nextName = body.name != null ? String(body.name).trim() : row.name;
    if (!nextName) throw Object.assign(new Error('Nama karyawan wajib diisi'), { status: 422 });
    const nextEmployeeId = body.employeeId != null ? String(body.employeeId).trim() : row.employee_id;
    if (!/^[A-Za-z0-9_.-]{2,40}$/.test(nextEmployeeId)) throw Object.assign(new Error('Employee ID tidak valid'), { status: 422 });
    const dup = db.prepare('SELECT id FROM users WHERE employee_id = ? AND id != ?').get(nextEmployeeId, id);
    if (dup) throw Object.assign(new Error('Employee ID sudah dipakai'), { status: 409 });
    let deptName = body.department != null ? String(body.department).trim() : (row.department || '');
    let deptId = body.departmentId !== undefined ? (body.departmentId === null || body.departmentId === '' ? null : Number(body.departmentId)) : row.department_id;
    if (body.departmentId !== undefined && deptId != null) {
      const d = db.prepare('SELECT * FROM departments WHERE id = ?').get(deptId);
      if (!d) throw Object.assign(new Error('Kebun/Divisi tidak ditemukan'), { status: 404 });
      deptName = d.name;
    } else if (body.department != null && deptName) {
      let d = db.prepare('SELECT * FROM departments WHERE name = ? COLLATE NOCASE').get(deptName);
      if (!d) {
        const info = db.prepare('INSERT INTO departments (name, created_at) VALUES (?, ?)').run(deptName, now());
        d = { id: info.lastInsertRowid, name: deptName };
      }
      deptId = d.id; deptName = d.name;
    }
    const nextActive = body.active !== undefined ? (body.active ? 1 : 0) : row.active;
    const nextNip = body.nip !== undefined ? String(body.nip).trim() : (row.nip || '');
    const nextPosition = body.position !== undefined ? String(body.position).trim() : (row.position || '');
    const nextKemandoran = body.kemandoran !== undefined ? String(body.kemandoran).trim() : (row.kemandoran || '');
    db.prepare(`UPDATE users SET name = ?, employee_id = ?, nip = ?, department = ?, department_id = ?, position = ?, kemandoran = ?, active = ?, updated_at = ? WHERE id = ?`)
      .run(nextName, nextEmployeeId, nextNip, deptName, deptId, nextPosition, nextKemandoran, nextActive, now(), id);
    if (nextActive !== row.active) {
      logAudit({ actorType: 'admin', actorId: req.admin.id, action: nextActive ? 'employee.activate' : 'employee.deactivate', targetType: 'employee', targetId: id, details: { previous: Boolean(row.active), next: Boolean(nextActive) }, req });
      touchPackageAfterMutation(`admin:${req.admin.id}`);
    }
    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    res.json({ employee: employeePublic(updated) });
  } catch (err) { sendError(res, err); }
});

// Pendaftaran wajah langsung dari dashboard: simpan descriptor hasil capture
// kamera tanpa alur consent/sesi/review. Tidak ada consent yang dibuat-buat;
// kolom consent_record_id dibiarkan NULL bila belum ada consent tercatat.
router.post('/employees/:id/face', requirePermission('enrollment.write'), (req, res) => {
  try {
    const id = Number(req.params.id);
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!row) throw Object.assign(new Error('Karyawan tidak ditemukan'), { status: 404 });
    if (!row.active) throw Object.assign(new Error('Karyawan tidak aktif'), { status: 422 });
    const rawDescriptors = req.body?.descriptors;
    if (!Array.isArray(rawDescriptors) || rawDescriptors.length < 1) throw Object.assign(new Error('Descriptor wajah wajib dikirim'), { status: 422 });
    if (rawDescriptors.length > 8) throw Object.assign(new Error('Maksimal 8 centroid descriptor'), { status: 422 });
    const modelId = configuredEnrollmentModel();
    const model = db.prepare("SELECT * FROM biometric_models WHERE id = ? AND role = 'embedding'").get(modelId);
    const dimension = model?.dimension || 128;
    const descriptors = rawDescriptors.map((d) => validateDescriptor(d, dimension));
    const avatar = req.body?.avatar;
    if (avatar != null && (typeof avatar !== 'string' || !avatar.startsWith('data:image/') || avatar.length > 300000)) {
      throw Object.assign(new Error('Avatar tidak valid'), { status: 422 });
    }
    const quality = Number(req.body?.qualityScore);
    const qualityScore = Number.isFinite(quality) && quality >= 0 ? quality : 0;
    const ts = now();
    const maxVer = db.prepare('SELECT COALESCE(MAX(template_version), 0) AS v FROM biometric_templates WHERE employee_id = ?').get(id).v;
    const nextVersion = Number(maxVer) + 1;
    let templateId;
    db.exec('BEGIN');
    try {
      db.prepare("UPDATE biometric_templates SET status = 'revoked', revoked_at = ?, revoke_reason = ? WHERE employee_id = ? AND status = 'approved'")
        .run(ts, `superseded by template v${nextVersion}`, id);
      const info = db.prepare(
        `INSERT INTO biometric_templates (employee_id, template_version, model_id, dimension, embedding, quality_score, status, created_by_admin_id, approved_by_admin_id, consent_record_id, created_at, approved_at)
         VALUES (?, ?, ?, ?, ?, ?, 'approved', ?, ?, NULL, ?, ?)`
      ).run(id, nextVersion, modelId, dimension, JSON.stringify(descriptors), qualityScore, req.admin.id, req.admin.id, ts, ts);
      templateId = info.lastInsertRowid;
      db.prepare("UPDATE users SET enrollment_status = 'approved', current_template_version = ?, face_descriptors = ?, avatar = ?, updated_at = ? WHERE id = ?")
        .run(nextVersion, JSON.stringify(descriptors), avatar != null ? avatar : (row.avatar || ''), ts, id);
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    logAudit({ actorType: 'admin', actorId: req.admin.id, action: 'enrollment.direct', targetType: 'employee', targetId: id, details: { templateId, templateVersion: nextVersion, modelId, dimension, centroids: descriptors.length }, req });
    const pkg = touchPackageAfterMutation(`admin:${req.admin.id}`);
    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    res.json({
      employee: employeePublic(updated),
      template: { id: templateId, employeeId: id, templateVersion: nextVersion, modelId, dimension, status: 'approved' },
      packageVersion: pkg?.packageVersion || null,
    });
  } catch (err) { sendError(res, err); }
});

router.get('/employees/:id/history', requirePermission('enrollment.read'), (req, res) => {
  const id = Number(req.params.id);
  const employee = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!employee) return res.status(404).json({ error: 'Karyawan tidak ditemukan' });
  const consents = db.prepare('SELECT * FROM consent_records WHERE employee_id = ? ORDER BY id DESC').all(id);
  const sessions = db.prepare('SELECT * FROM enrollment_sessions WHERE employee_id = ? ORDER BY id DESC').all(id);
  const templates = db.prepare('SELECT id, employee_id, template_version, model_id, dimension, quality_score, status, created_at, approved_at, revoked_at, revoke_reason FROM biometric_templates WHERE employee_id = ? ORDER BY template_version DESC').all(id);
  res.json({
    consentRecords: consents.map((c) => ({ id: c.id, consentVersion: c.consent_version, status: c.status, grantedAt: c.granted_at, withdrawnAt: c.withdrawn_at, recordByAdminId: c.recorded_by_admin_id, notes: c.notes })),
    enrollmentSessions: sessions.map((s) => ({ id: s.id, status: s.status, modelId: s.model_id, dimension: s.dimension, createdAt: s.created_at, reviewedAt: s.reviewed_at, rejectionReason: s.rejection_reason })),
    templates: templates.map((t) => ({ id: t.id, templateVersion: t.template_version, modelId: t.model_id, dimension: t.dimension, qualityScore: t.quality_score, status: t.status, createdAt: t.created_at, approvedAt: t.approved_at, revokedAt: t.revoked_at, revokeReason: t.revoke_reason })),
  });
});

router.post('/employees/:id/consent', requirePermission('enrollment.write'), (req, res) => {
  try {
    const id = Number(req.params.id);
    const employee = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!employee) return res.status(404).json({ error: 'Karyawan tidak ditemukan' });
    const consentVersion = String(req.body?.consentVersion || '').trim();
    if (!consentVersion) throw Object.assign(new Error('Versi consent wajib diisi'), { status: 422 });
    if (String(req.body?.status || 'granted') !== 'granted') throw Object.assign(new Error('Status consent awal harus granted'), { status: 422 });
    const ts = now();
    const info = db.prepare('INSERT INTO consent_records (employee_id, consent_version, status, granted_at, recorded_by_admin_id, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, consentVersion, 'granted', ts, req.admin.id, String(req.body?.notes || ''), ts);
    logAudit({ actorType: 'admin', actorId: req.admin.id, action: 'consent.grant', targetType: 'employee', targetId: id, details: { consentRecordId: info.lastInsertRowid, consentVersion }, req });
    res.status(201).json({ consentRecord: { id: info.lastInsertRowid, employeeId: id, consentVersion, status: 'granted', grantedAt: ts } });
  } catch (err) { sendError(res, err); }
});

router.post('/consents/:id/withdraw', requirePermission('enrollment.write'), (req, res) => {
  try {
    const id = Number(req.params.id);
    const rec = db.prepare('SELECT * FROM consent_records WHERE id = ?').get(id);
    if (!rec) return res.status(404).json({ error: 'Consent record tidak ditemukan' });
    if (rec.status === 'withdrawn') return res.json({ consentRecord: { id: rec.id, status: 'withdrawn', withdrawnAt: rec.withdrawn_at } });
    const ts = now();
    db.prepare('UPDATE consent_records SET status = ?, withdrawn_at = ? WHERE id = ?').run('withdrawn', ts, id);
    logAudit({ actorType: 'admin', actorId: req.admin.id, action: 'consent.withdraw', targetType: 'employee', targetId: rec.employee_id, details: { consentRecordId: id }, req });
    res.json({ consentRecord: { id, employeeId: rec.employee_id, status: 'withdrawn', withdrawnAt: ts } });
  } catch (err) { sendError(res, err); }
});

// --- Enrollment ---
router.get('/enrollment/config', requirePermission('enrollment.read'), (_req, res) => {
  const modelId = configuredEnrollmentModel();
  const model = db.prepare('SELECT * FROM biometric_models WHERE id = ?').get(modelId);
  res.json({
    enabled: enrollmentEnabled() && Boolean(model),
    model: model ? {
      id: model.id, role: model.role, displayName: model.display_name, dimension: model.dimension,
      licenseStatus: model.license_status, productionEnabled: Boolean(model.production_enabled),
    } : { id: modelId, missing: true },
    poses: POSES,
    rawPhotosStored: false,
    notice: 'Experimental enrollment pipeline; not production biometric validated.',
  });
});

router.get('/enrollment/sessions', requirePermission('enrollment.read'), (req, res) => {
  const clauses = [];
  const params = [];
  if (req.query.employeeId) { clauses.push('employee_id = ?'); params.push(Number(req.query.employeeId)); }
  if (req.query.status) { clauses.push('status = ?'); params.push(String(req.query.status)); }
  let sql = 'SELECT * FROM enrollment_sessions';
  if (clauses.length) sql += ` WHERE ${clauses.join(' AND ')}`;
  sql += ' ORDER BY id DESC LIMIT 200';
  res.json({ sessions: db.prepare(sql).all(...params).map(sessionPublic) });
});

router.get('/enrollment/sessions/:id', requirePermission('enrollment.read'), (req, res) => {
  const row = db.prepare('SELECT * FROM enrollment_sessions WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Sesi enrollment tidak ditemukan' });
  res.json({ session: sessionPublic(row) });
});

router.post('/enrollment/sessions', requirePermission('enrollment.write'), (req, res) => {
  try {
    if (!enrollmentEnabled()) throw Object.assign(new Error('Enrollment biometrik dinonaktifkan oleh feature flag'), { status: 403 });
    const employeeId = Number(req.body?.employeeId);
    const employee = db.prepare('SELECT * FROM users WHERE id = ?').get(employeeId);
    if (!employee) throw Object.assign(new Error('Karyawan tidak ditemukan'), { status: 404 });
    if (!employee.active) throw Object.assign(new Error('Karyawan tidak aktif'), { status: 422 });
    const consentId = Number(req.body?.consentRecordId);
    const consent = db.prepare('SELECT * FROM consent_records WHERE id = ? AND employee_id = ?').get(consentId, employeeId);
    if (!consent || consent.status !== 'granted') throw Object.assign(new Error('Consent granted yang valid diperlukan sebelum enrollment'), { status: 422 });
    const modelId = String(req.body?.modelId || configuredEnrollmentModel());
    if (modelId !== configuredEnrollmentModel()) throw Object.assign(new Error('Model embedding tidak diizinkan oleh konfigurasi server'), { status: 422 });
    const model = db.prepare("SELECT * FROM biometric_models WHERE id = ? AND role = 'embedding'").get(modelId);
    if (!model) throw Object.assign(new Error('Model embedding tidak terdaftar'), { status: 422 });
    const ts = now();
    const info = db.prepare(
      `INSERT INTO enrollment_sessions (employee_id, created_by_admin_id, consent_record_id, model_id, dimension, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'capturing', ?, ?)`
    ).run(employeeId, req.admin.id, consentId, model.id, model.dimension, ts, ts);
    logAudit({ actorType: 'admin', actorId: req.admin.id, action: 'enrollment.session.create', targetType: 'enrollment_session', targetId: info.lastInsertRowid, details: { employeeId, modelId: model.id }, req });
    res.status(201).json({ session: sessionPublic(db.prepare('SELECT * FROM enrollment_sessions WHERE id = ?').get(info.lastInsertRowid)) });
  } catch (err) { sendError(res, err); }
});

function validateDescriptor(raw, dimension) {
  if (!Array.isArray(raw) || raw.length !== dimension) throw Object.assign(new Error(`Descriptor harus terdiri dari ${dimension} angka`), { status: 422 });
  if (raw.some((n) => typeof n !== 'number' || !Number.isFinite(n))) throw Object.assign(new Error('Descriptor mengandung nilai tidak valid'), { status: 422 });
  return raw.map((n) => Number(n));
}

function refreshSessionStatus(sessionId) {
  const captures = db.prepare('SELECT * FROM enrollment_captures WHERE session_id = ?').all(sessionId);
  const passedCount = captures.filter((c) => c.passed).length;
  const anyFailed = captures.some((c) => !c.passed);
  let status = 'capturing';
  if (passedCount === POSES.length && POSES.every((p) => captures.some((c) => c.pose === p && c.passed))) status = 'ready_for_review';
  else if (anyFailed) status = 'quality_failed';
  db.prepare('UPDATE enrollment_sessions SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), sessionId);
  return status;
}

router.post('/enrollment/sessions/:id/captures', requirePermission('enrollment.write'), (req, res) => {
  try {
    const id = Number(req.params.id);
    const session = db.prepare('SELECT * FROM enrollment_sessions WHERE id = ?').get(id);
    if (!session) return res.status(404).json({ error: 'Sesi enrollment tidak ditemukan' });
    if (!['capturing', 'quality_failed'].includes(session.status)) throw Object.assign(new Error(`Sesi berstatus ${session.status} tidak dapat menerima capture`), { status: 409 });
    const pose = String(req.body?.pose || '');
    if (!POSES.includes(pose)) throw Object.assign(new Error('Pose harus front, left, atau right'), { status: 422 });
    const passed = req.body?.passed === true;
    const qualityScore = Number(req.body?.qualityScore ?? 0);
    if (!Number.isFinite(qualityScore) || qualityScore < 0 || qualityScore > 100) throw Object.assign(new Error('qualityScore harus 0-100'), { status: 422 });
    let descriptorJson = null;
    if (passed) descriptorJson = JSON.stringify(validateDescriptor(req.body?.descriptor, session.dimension));
    const ts = now();
    const existing = db.prepare('SELECT id FROM enrollment_captures WHERE session_id = ? AND pose = ?').get(id, pose);
    if (existing) {
      db.prepare('UPDATE enrollment_captures SET quality_score = ?, passed = ?, failure_reason = ?, descriptor = ?, captured_at = ? WHERE id = ?')
        .run(qualityScore, passed ? 1 : 0, String(req.body?.failureReason || ''), descriptorJson, ts, existing.id);
    } else {
      db.prepare('INSERT INTO enrollment_captures (session_id, pose, quality_score, passed, failure_reason, descriptor, captured_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, pose, qualityScore, passed ? 1 : 0, String(req.body?.failureReason || ''), descriptorJson, ts);
    }
    const status = refreshSessionStatus(id);
    logAudit({ actorType: 'admin', actorId: req.admin.id, action: 'enrollment.capture', targetType: 'enrollment_session', targetId: id, details: { pose, passed, qualityScore, status }, req });
    res.status(201).json({ session: sessionPublic(db.prepare('SELECT * FROM enrollment_sessions WHERE id = ?').get(id)) });
  } catch (err) { sendError(res, err); }
});

router.post('/enrollment/sessions/:id/submit', requirePermission('enrollment.write'), (req, res) => {
  const id = Number(req.params.id);
  const session = db.prepare('SELECT * FROM enrollment_sessions WHERE id = ?').get(id);
  if (!session) return res.status(404).json({ error: 'Sesi enrollment tidak ditemukan' });
  if (!['capturing', 'quality_failed', 'ready_for_review'].includes(session.status)) return res.status(409).json({ error: 'Status sesi tidak mengizinkan submit' });
  const status = refreshSessionStatus(id);
  if (status !== 'ready_for_review') return res.status(422).json({ error: 'Ketiga pose (front, left, right) harus lolos kualitas sebelum review', session: sessionPublic(db.prepare('SELECT * FROM enrollment_sessions WHERE id = ?').get(id)) });
  res.json({ session: sessionPublic(db.prepare('SELECT * FROM enrollment_sessions WHERE id = ?').get(id)) });
});

router.post('/enrollment/sessions/:id/review', requirePermission('enrollment.approve'), (req, res) => {
  try {
    const id = Number(req.params.id);
    const session = db.prepare('SELECT * FROM enrollment_sessions WHERE id = ?').get(id);
    if (!session) return res.status(404).json({ error: 'Sesi enrollment tidak ditemukan' });
    if (session.status !== 'ready_for_review') throw Object.assign(new Error('Sesi belum siap untuk review'), { status: 409 });
    const decision = String(req.body?.decision || '');
    if (!['approve', 'reject'].includes(decision)) throw Object.assign(new Error('decision harus approve atau reject'), { status: 422 });
    const notes = String(req.body?.notes || '');
    const captures = db.prepare('SELECT * FROM enrollment_captures WHERE session_id = ?').all(id);
    if (POSES.some((pose) => !captures.some((c) => c.pose === pose && c.passed && c.descriptor))) {
      throw Object.assign(new Error('Capture lengkap untuk ketiga pose diperlukan'), { status: 422 });
    }
    const ts = now();
    const consent = db.prepare('SELECT * FROM consent_records WHERE id = ?').get(session.consent_record_id);
    if (decision === 'reject') {
      db.exec('BEGIN');
      try {
        db.prepare('UPDATE enrollment_sessions SET status = ?, rejection_reason = ?, review_notes = ?, reviewed_by_admin_id = ?, reviewed_at = ?, updated_at = ? WHERE id = ?')
          .run('rejected', String(req.body?.reason || notes || 'Ditolak operator'), notes, req.admin.id, ts, ts, id);
        db.prepare('UPDATE enrollment_captures SET descriptor = NULL WHERE session_id = ?').run(id);
        db.exec('COMMIT');
      } catch (err) { db.exec('ROLLBACK'); throw err; }
      logAudit({ actorType: 'admin', actorId: req.admin.id, action: 'enrollment.reject', targetType: 'enrollment_session', targetId: id, details: { reason: req.body?.reason || notes }, req });
      return res.json({ session: sessionPublic(db.prepare('SELECT * FROM enrollment_sessions WHERE id = ?').get(id)) });
    }
    if (!consent || consent.status !== 'granted') throw Object.assign(new Error('Consent tidak lagi berlaku'), { status: 422 });
    const embedding = POSES.map((pose) => JSON.parse(captures.find((c) => c.pose === pose).descriptor));
    const avgQuality = captures.filter((c) => c.passed).reduce((sum, c) => sum + c.quality_score, 0) / POSES.length;
    const maxVer = db.prepare('SELECT COALESCE(MAX(template_version), 0) AS v FROM biometric_templates WHERE employee_id = ?').get(session.employee_id).v;
    const nextVersion = Number(maxVer) + 1;
    db.exec('BEGIN');
    let templateId;
    try {
      db.prepare("UPDATE biometric_templates SET status = 'revoked', revoked_at = ?, revoke_reason = ? WHERE employee_id = ? AND status = 'approved'")
        .run(ts, `superseded by template v${nextVersion}`, session.employee_id);
      const info = db.prepare(
        `INSERT INTO biometric_templates (employee_id, template_version, model_id, dimension, embedding, quality_score, status, created_by_admin_id, approved_by_admin_id, consent_record_id, created_at, approved_at)
         VALUES (?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?)`
      ).run(session.employee_id, nextVersion, session.model_id, session.dimension, JSON.stringify(embedding), avgQuality, session.created_by_admin_id, req.admin.id, session.consent_record_id, ts, ts);
      templateId = info.lastInsertRowid;
      db.prepare("UPDATE users SET enrollment_status = 'approved', current_template_version = ?, face_descriptors = ?, updated_at = ? WHERE id = ?")
        .run(nextVersion, JSON.stringify(embedding), ts, session.employee_id);
      db.prepare('UPDATE enrollment_sessions SET status = ?, review_notes = ?, reviewed_by_admin_id = ?, reviewed_at = ?, updated_at = ? WHERE id = ?')
        .run('approved', notes, req.admin.id, ts, ts, id);
      db.prepare('UPDATE enrollment_captures SET descriptor = NULL WHERE session_id = ?').run(id);
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    logAudit({ actorType: 'admin', actorId: req.admin.id, action: 'enrollment.approve', targetType: 'enrollment_session', targetId: id, details: { employeeId: session.employee_id, templateId, templateVersion: nextVersion, modelId: session.model_id }, req });
    const pkg = touchPackageAfterMutation(`admin:${req.admin.id}`);
    res.json({ session: sessionPublic(db.prepare('SELECT * FROM enrollment_sessions WHERE id = ?').get(id)), template: { id: templateId, employeeId: session.employee_id, templateVersion: nextVersion, modelId: session.model_id, dimension: session.dimension, status: 'approved' }, packageVersion: pkg?.packageVersion || null });
  } catch (err) { sendError(res, err); }
});

router.post('/enrollment/sessions/:id/cancel', requirePermission('enrollment.write'), (req, res) => {
  try {
    const id = Number(req.params.id);
    const session = db.prepare('SELECT * FROM enrollment_sessions WHERE id = ?').get(id);
    if (!session) return res.status(404).json({ error: 'Sesi enrollment tidak ditemukan' });
    if (['approved', 'rejected', 'cancelled'].includes(session.status)) throw Object.assign(new Error('Sesi sudah final'), { status: 409 });
    db.exec('BEGIN');
    try {
      db.prepare("UPDATE enrollment_sessions SET status = 'cancelled', updated_at = ? WHERE id = ?").run(now(), id);
      db.prepare('UPDATE enrollment_captures SET descriptor = NULL WHERE session_id = ?').run(id);
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    logAudit({ actorType: 'admin', actorId: req.admin.id, action: 'enrollment.cancel', targetType: 'enrollment_session', targetId: id, req });
    res.json({ session: sessionPublic(db.prepare('SELECT * FROM enrollment_sessions WHERE id = ?').get(id)) });
  } catch (err) { sendError(res, err); }
});

router.get('/employees/:id/templates', requirePermission('enrollment.read'), (req, res) => {
  const id = Number(req.params.id);
  const rows = db.prepare('SELECT id, employee_id, template_version, model_id, dimension, quality_score, status, approved_at, revoked_at, revoke_reason FROM biometric_templates WHERE employee_id = ? ORDER BY template_version DESC').all(id);
  res.json({ templates: rows.map((t) => ({ id: t.id, employeeId: t.employee_id, templateVersion: t.template_version, modelId: t.model_id, dimension: t.dimension, qualityScore: t.quality_score, status: t.status, approvedAt: t.approved_at, revokedAt: t.revoked_at, revokeReason: t.revoke_reason })) });
});

router.post('/templates/:id/revoke', requirePermission('templates.revoke'), (req, res) => {
  try {
    const id = Number(req.params.id);
    const tpl = db.prepare('SELECT * FROM biometric_templates WHERE id = ?').get(id);
    if (!tpl) return res.status(404).json({ error: 'Template tidak ditemukan' });
    if (tpl.status === 'revoked') return res.json({ template: { id, status: 'revoked' } });
    const ts = now();
    db.exec('BEGIN');
    try {
      db.prepare("UPDATE biometric_templates SET status = 'revoked', revoked_at = ?, revoke_reason = ? WHERE id = ?").run(ts, String(req.body?.reason || 'revoked by admin'), id);
      const active = db.prepare("SELECT * FROM biometric_templates WHERE employee_id = ? AND status = 'approved' ORDER BY template_version DESC LIMIT 1").get(tpl.employee_id);
      if (!active) {
        db.prepare("UPDATE users SET enrollment_status = 'not_enrolled', current_template_version = 0, face_descriptors = '[]', updated_at = ? WHERE id = ?").run(ts, tpl.employee_id);
      } else {
        db.prepare('UPDATE users SET face_descriptors = ?, updated_at = ? WHERE id = ?').run(active.embedding || '[]', ts, tpl.employee_id);
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    logAudit({ actorType: 'admin', actorId: req.admin.id, action: 'template.revoke', targetType: 'biometric_template', targetId: id, details: { employeeId: tpl.employee_id, reason: req.body?.reason || '' }, req });
    touchPackageAfterMutation(`admin:${req.admin.id}`);
    res.json({ template: { id, status: 'revoked' } });
  } catch (err) { sendError(res, err); }
});

// --- Devices ---
router.get('/devices', requirePermission('devices.read'), (_req, res) => {
  const rows = db.prepare('SELECT * FROM devices ORDER BY registered_at DESC').all();
  res.json({ devices: rows.map((d) => ({
    id: d.id, name: d.name, ownerType: d.owner_type, ownerLabel: d.owner_label,
    status: d.status, keyAlgorithm: d.key_algorithm, offlineTtlHours: d.offline_ttl_hours,
    appVersion: d.app_version, registeredAt: d.registered_at, approvedAt: d.approved_at,
    revokedAt: d.revoked_at, revokeReason: d.revoke_reason, lastSeenAt: d.last_seen_at, lastSyncAt: d.last_sync_at,
  })) });
});
router.post('/devices/:id/approve', requirePermission('devices.manage'), (req, res) => {
  const id = String(req.params.id);
  const device = db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
  if (!device) return res.status(404).json({ error: 'Perangkat tidak ditemukan' });
  if (device.status === 'revoked') return res.status(409).json({ error: 'Perangkat revoked tidak dapat langsung di-approve' });
  const ts = now();
  db.prepare("UPDATE devices SET status = 'approved', approved_at = ?, approved_by_admin_id = ? WHERE id = ?").run(ts, req.admin.id, id);
  logAudit({ actorType: 'admin', actorId: req.admin.id, action: 'device.approve', targetType: 'device', targetId: id, req });
  res.json({ device: { id, status: 'approved', approvedAt: ts } });
});
router.post('/devices/:id/revoke', requirePermission('devices.manage'), (req, res) => {
  const id = String(req.params.id);
  const device = db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
  if (!device) return res.status(404).json({ error: 'Perangkat tidak ditemukan' });
  const ts = now();
  db.prepare("UPDATE devices SET status = 'revoked', revoked_at = ?, revoked_by_admin_id = ?, revoke_reason = ? WHERE id = ?").run(ts, req.admin.id, String(req.body?.reason || 'revoked by admin'), id);
  logAudit({ actorType: 'admin', actorId: req.admin.id, action: 'device.revoke', targetType: 'device', targetId: id, details: { reason: req.body?.reason || '' }, req });
  res.json({ device: { id, status: 'revoked', revokedAt: ts } });
});

// --- Template packages (admin metadata only; never raw export of embeddings) ---
router.get('/template-packages/latest', requirePermission('template_packages.read'), (_req, res) => {
  const p = ensureLatestPackage();
  res.json({ packageVersion: p.packageVersion, kind: p.kind, signAlgorithm: p.signAlgorithm, signature: p.signature, generatedAt: p.manifest.generatedAt, employeeCount: p.manifest.employees.filter((e) => e.active).length, templateCount: p.manifest.templates.length });
});
router.post('/template-packages/build', requirePermission('template_packages.read'), (req, res) => {
  const p = buildNewPackage(`admin:${req.admin.id}`);
  logAudit({ actorType: 'admin', actorId: req.admin.id, action: 'template_package.build', targetType: 'template_package', targetId: p.packageVersion, req });
  res.status(201).json({ packageVersion: p.packageVersion, signature: p.signature, signAlgorithm: p.signAlgorithm });
});

// --- Attendance / stats / settings / audit ---
router.get('/stats', requirePermission('attendance.read'), (_req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const users = db.prepare('SELECT COUNT(*) AS c FROM users WHERE active = 1').get().c;
  const withFace = db.prepare("SELECT COUNT(DISTINCT employee_id) AS c FROM biometric_templates WHERE status = 'approved'").get().c;
  const todayAttendance = db.prepare('SELECT COUNT(*) AS c FROM attendance WHERE date = ?').get(today).c;
  const totalAttendance = db.prepare('SELECT COUNT(*) AS c FROM attendance').get().c;
  res.json({ users, withFace, todayAttendance, totalAttendance });
});

router.get('/attendance', requirePermission('attendance.read'), (req, res) => {
  const max = Math.min(Number(req.query.limit || 200) || 200, 500);
  const rows = db.prepare(`SELECT * FROM attendance ORDER BY timestamp DESC LIMIT ${max}`).all();
  res.json({ attendance: rows.map((r) => ({
    id: r.id, userId: r.user_id, username: r.username, name: r.name, type: r.type, date: r.date,
    timestamp: r.timestamp, matchScore: r.match_score, device: r.device, photo: r.photo || '',
    lat: r.lat, lng: r.lng, accuracy: r.accuracy, geofence: r.geofence || '',
    eventUuid: r.event_uuid || null, deviceId: r.device_id || null, resolutionStatus: r.resolution_status || 'legacy',
    conflictNote: r.conflict_note || '',
  })) });
});

// --- Fraud check foto bukti absensi ---
function resolveUserFaceDescriptors(row) {
  const stored = safeJson(row?.face_descriptors, []);
  if (Array.isArray(stored) && stored.length > 0) return stored;
  if (row?.id) {
    try {
      const tpl = db
        .prepare("SELECT embedding FROM biometric_templates WHERE employee_id = ? AND status = 'approved' ORDER BY template_version DESC LIMIT 1")
        .get(row.id);
      const embedding = tpl ? safeJson(tpl.embedding, []) : [];
      if (Array.isArray(embedding) && embedding.length > 0) return embedding;
    } catch { /* tabel template mungkin belum tersedia */ }
  }
  return Array.isArray(stored) ? stored : [];
}

const photoHashCache = new Map();
function getPhotoMeta(row) {
  if (!row || !row.photo) return null;
  const cached = photoHashCache.get(row.id);
  if (cached && cached.photoLength === row.photo.length) return cached;
  const sha = crypto.createHash('sha256').update(row.photo).digest('hex');
  let dhash = '';
  try {
    dhash = computeDHash(decodeImageDataUrl(row.photo));
  } catch {
    dhash = '';
  }
  const meta = { sha, dhash, photoLength: row.photo.length };
  photoHashCache.set(row.id, meta);
  return meta;
}

function bestDescriptorScore(descriptor, descriptors) {
  if (!Array.isArray(descriptors) || descriptors.length === 0) return null;
  let best = null;
  for (const stored of descriptors) {
    if (!Array.isArray(stored) || stored.length !== descriptor.length) continue;
    const similarity = cosineSimilarity(descriptor, stored);
    const score = scoreFromSimilarity(similarity);
    if (!best || similarity > best.similarity) best = { similarity, score };
  }
  return best;
}

function fraudCheckPublic(row) {
  return {
    attendanceId: row.attendance_id,
    verdict: row.verdict,
    score: row.score,
    identityScore: row.identity_score,
    padScore: row.pad_score,
    padWide: row.pad_wide,
    faceCount: row.face_count,
    duplicateOf: String(row.duplicate_of || '').split(',').map((v) => Number(v)).filter((v) => Number.isInteger(v) && v > 0),
    reasons: safeJson(row.reasons_json, []),
    metrics: safeJson(row.metrics_json, {}),
    checkedAt: row.checked_at,
  };
}

router.get('/attendance/fraud-checks', requirePermission('attendance.read'), (req, res) => {
  const max = Math.min(Number(req.query.limit || 500) || 500, 1000);
  const rows = db.prepare(`SELECT * FROM attendance_fraud_checks ORDER BY checked_at DESC LIMIT ${max}`).all();
  res.json({ checks: rows.map(fraudCheckPublic) });
});

router.post('/attendance/fraud-check', requirePermission('attendance.read'), async (req, res) => {
  try {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    if (!items.length) throw Object.assign(new Error('Daftar foto yang akan diperiksa wajib diisi'), { status: 422 });
    if (items.length > 100) throw Object.assign(new Error('Maksimal 100 foto per pemeriksaan'), { status: 422 });

    const historyRows = db
      .prepare("SELECT id, username, name, date, timestamp, type, photo FROM attendance WHERE photo != '' ORDER BY id DESC LIMIT 2000")
      .all();
    const historyMeta = new Map();
    for (const r of historyRows) {
      const meta = getPhotoMeta(r);
      if (meta) historyMeta.set(r.id, { ...meta, row: r });
    }
    const users = db.prepare('SELECT * FROM users').all().map((u) => ({ ...u, faceDescriptors: resolveUserFaceDescriptors(u) }));

    const checks = [];
    for (const item of items) {
      const id = Number(item?.id);
      if (!Number.isInteger(id) || id <= 0) continue;
      const row = db.prepare('SELECT * FROM attendance WHERE id = ?').get(id);
      if (!row || !row.photo) continue;
      const meta = historyMeta.get(id) || getPhotoMeta(row);
      if (!meta) continue;

      const exactIds = [];
      let bestNear = null;
      for (const [otherId, other] of historyMeta) {
        if (otherId === id) continue;
        if (other.sha === meta.sha) {
          exactIds.push(otherId);
        } else if (meta.dhash && other.dhash) {
          const hamming = hammingDistanceHex(meta.dhash, other.dhash);
          if (hamming <= DHASH_NEAR_MAX && (!bestNear || hamming < bestNear.hamming)) {
            bestNear = { id: otherId, hamming };
          }
        }
      }
      let duplicate = null;
      if (exactIds.length) duplicate = { exact: true, ids: exactIds.slice(0, 5) };
      else if (bestNear) duplicate = { near: true, hamming: bestNear.hamming, ids: [bestNear.id] };

      const descriptor = Array.isArray(item?.descriptor) && isDescriptorValid(item.descriptor) ? item.descriptor.map(Number) : null;
      let identity = null;
      if (descriptor) {
        const targetUsername = String(row.username || '').toLowerCase();
        const target = users.find((u) => String(u.username || '').toLowerCase() === targetUsername);
        const own = bestDescriptorScore(descriptor, target?.faceDescriptors || []);
        let bestOther = null;
        for (const u of users) {
          if (String(u.username || '').toLowerCase() === targetUsername) continue;
          const match = bestDescriptorScore(descriptor, u.faceDescriptors || []);
          if (match && (!bestOther || match.score > bestOther.score)) {
            bestOther = { username: u.username, name: u.name, score: match.score };
          }
        }
        identity = {
          username: targetUsername,
          ownScore: own ? own.score : null,
          noMaster: !own,
          bestOther,
        };
      }

      let pad = null;
      let padError = '';
      const box = item?.box;
      if (box && [box.x, box.y, box.width, box.height].every((v) => Number.isFinite(Number(v))) && Number(box.width) > 0 && Number(box.height) > 0) {
        try {
          pad = await inferFraudPadScores({
            photo: row.photo,
            box: { x: Number(box.x), y: Number(box.y), width: Number(box.width), height: Number(box.height) },
          });
        } catch (err) {
          padError = String(err?.message || err).slice(0, 200);
        }
      }

      const faceCount = Number.isFinite(Number(item?.faceCount)) ? Number(item.faceCount) : null;
      const evaluated = evaluateFraudCheck({ faceCount, identity, pad, duplicate, padError });
      const ts = now();
      db.prepare(
        `INSERT INTO attendance_fraud_checks
         (attendance_id, verdict, score, identity_score, pad_score, pad_wide, face_count, duplicate_of, reasons_json, metrics_json, checked_at, checked_by_admin_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(attendance_id) DO UPDATE SET
           verdict = excluded.verdict, score = excluded.score, identity_score = excluded.identity_score,
           pad_score = excluded.pad_score, pad_wide = excluded.pad_wide, face_count = excluded.face_count,
           duplicate_of = excluded.duplicate_of, reasons_json = excluded.reasons_json, metrics_json = excluded.metrics_json,
           checked_at = excluded.checked_at, checked_by_admin_id = excluded.checked_by_admin_id`
      ).run(
        id,
        evaluated.verdict,
        evaluated.score,
        evaluated.metrics.identityScore,
        evaluated.metrics.padScore,
        evaluated.metrics.padWide,
        evaluated.metrics.faceCount,
        evaluated.duplicateOf.join(','),
        JSON.stringify(evaluated.reasons),
        JSON.stringify(evaluated.metrics),
        ts,
        req.admin.id
      );
      checks.push(fraudCheckPublic(db.prepare('SELECT * FROM attendance_fraud_checks WHERE attendance_id = ?').get(id)));
    }

    const counts = checks.reduce((acc, c) => ({ ...acc, [c.verdict]: (acc[c.verdict] || 0) + 1 }), {});
    logAudit({
      actorType: 'admin',
      actorId: req.admin.id,
      action: 'attendance.fraud_check',
      targetType: 'attendance',
      targetId: String(checks.length),
      details: { checked: checks.length, ...counts },
      req,
    });
    res.json({ checks });
  } catch (err) { sendError(res, err); }
});

router.get('/audit-logs', requirePermission('audit.read'), (req, res) => {
  const max = Math.min(Number(req.query.limit || 200) || 200, 500);
  const rows = db.prepare(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT ${max}`).all();
  res.json({ logs: rows.map((r) => ({
    id: r.id, actorType: r.actor_type, actorId: r.actor_id, action: r.action,
    targetType: r.target_type, targetId: r.target_id, details: safeJson(r.details_json, {}),
    ip: r.ip, userAgent: r.user_agent, createdAt: r.created_at,
  })) });
});

router.get('/settings', requireAdmin, (req, res) => {
  res.json({
    offlineTtlHours: getOfflineTtlHours(),
    biometricEnrollmentEnabled: enrollmentEnabled(),
    biometricEnrollmentModel: configuredEnrollmentModel(),
    configuredOfflineTtlHours: Number(getSetting('offline_ttl_hours', '72')),
  });
});

router.put('/settings', requirePermission('settings.manage'), (req, res) => {
  try {
    const ttl = Number(req.body?.offlineTtlHours);
    if (!Number.isFinite(ttl) || ttl < 1 || ttl > 720) throw Object.assign(new Error('offlineTtlHours harus antara 1 dan 720 jam'), { status: 422 });
    setSetting('offline_ttl_hours', ttl);
    logAudit({ actorType: 'admin', actorId: req.admin.id, action: 'settings.update', targetType: 'settings', targetId: 'offline_ttl_hours', details: { offlineTtlHours: ttl }, req });
    res.json({ offlineTtlHours: ttl });
  } catch (err) { sendError(res, err); }
});

// --- Locations / geofence compatibility for existing Sites page ---
router.get('/locations', requireAdmin, (_req, res) => {
  const rows = db.prepare('SELECT * FROM locations ORDER BY active DESC, name ASC').all();
  res.json({ locations: rows.map((r) => ({ id: r.id, name: r.name, lat: r.lat, lng: r.lng, radius: r.radius, note: r.note || '', active: Boolean(r.active) })) });
});
router.put('/locations', requirePermission('employees.write'), (req, res) => {
  try {
    const list = req.body?.locations;
    if (!Array.isArray(list)) throw Object.assign(new Error('locations harus berupa array'), { status: 422 });
    const clean = list.map((item) => {
      const id = String(item?.id || '').trim();
      const name = String(item?.name || '').trim();
      const lat = Number(item?.lat), lng = Number(item?.lng), radius = Number(item?.radius ?? 100);
      if (!id || !name) throw Object.assign(new Error('Setiap lokasi wajib punya id dan nama'), { status: 422 });
      if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lng) || Math.abs(lng) > 180) throw Object.assign(new Error(`Koordinat ${name} tidak valid`), { status: 422 });
      if (!Number.isFinite(radius) || radius <= 0) throw Object.assign(new Error(`Radius ${name} tidak valid`), { status: 422 });
      return { id, name, lat, lng, radius, note: String(item?.note || '').trim(), active: item?.active ? 1 : 0 };
    });
    const ts = now();
    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM locations').run();
      const ins = db.prepare('INSERT INTO locations (id, name, lat, lng, radius, note, active, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      for (const it of clean) ins.run(it.id, it.name, it.lat, it.lng, it.radius, it.note, it.active, ts);
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    logAudit({ actorType: 'admin', actorId: req.admin.id, action: 'locations.update', targetType: 'locations', targetId: 'all', details: { count: clean.length }, req });
    const rows = db.prepare('SELECT * FROM locations ORDER BY active DESC, name ASC').all();
    res.json({ locations: rows.map((r) => ({ id: r.id, name: r.name, lat: r.lat, lng: r.lng, radius: r.radius, note: r.note || '', active: Boolean(r.active) })) });
  } catch (err) { sendError(res, err); }
});
router.get('/geofence', requireAdmin, (_req, res) => res.json({ geofenceEnabled: getSetting('geofenceEnabled', 'true') !== 'false' }));
router.put('/geofence', requirePermission('employees.write'), (req, res) => {
  if (typeof req.body?.geofenceEnabled !== 'boolean') return res.status(422).json({ error: 'geofenceEnabled harus boolean' });
  setSetting('geofenceEnabled', req.body.geofenceEnabled ? 'true' : 'false');
  logAudit({ actorType: 'admin', actorId: req.admin.id, action: 'geofence.update', targetType: 'settings', targetId: 'geofenceEnabled', details: { geofenceEnabled: req.body.geofenceEnabled }, req });
  res.json({ geofenceEnabled: req.body.geofenceEnabled });
});

router.get('/models', requirePermission('enrollment.read'), (_req, res) => {
  res.json({ models: db.prepare('SELECT * FROM biometric_models ORDER BY role, id').all().map((m) => ({
    id: m.id, role: m.role, displayName: m.display_name, dimension: m.dimension,
    licenseStatus: m.license_status, productionEnabled: Boolean(m.production_enabled), notes: m.notes,
  })) });
});

export default router;
