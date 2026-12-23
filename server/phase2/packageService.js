import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import db from '../db.js';
import { logAudit } from './audit.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..', '..');
const dataDir = process.env.ABSENSI_DATA_DIR || path.join(rootDir, 'data');
const keyDir = path.join(dataDir, 'keys');
const privPath = path.join(keyDir, 'template-package-ed25519.key');
const pubPath = path.join(keyDir, 'template-package-ed25519.pub');

export function ensurePackageKeys() {
  fs.mkdirSync(keyDir, { recursive: true });
  if (!fs.existsSync(privPath) || !fs.existsSync(pubPath)) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    fs.writeFileSync(privPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    fs.writeFileSync(pubPath, publicKey.export({ type: 'spki', format: 'pem' }));
  }
  return {
    privateKeyPem: fs.readFileSync(privPath, 'utf8'),
    publicKeyPem: fs.readFileSync(pubPath, 'utf8'),
  };
}

export function signManifest(manifestJson) {
  const { privateKeyPem, publicKeyPem } = ensurePackageKeys();
  const signature = crypto.sign(null, Buffer.from(manifestJson, 'utf8'), crypto.createPrivateKey(privateKeyPem)).toString('base64');
  return { signature, publicKeyPem, signAlgorithm: 'ed25519' };
}

export function verifyManifestSignature(manifestJson, signatureBase64, publicKeyPem) {
  return crypto.verify(null, Buffer.from(manifestJson, 'utf8'), crypto.createPublicKey(publicKeyPem), Buffer.from(signatureBase64, 'base64'));
}

export function getSetting(key, fallback) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(key, value) {
  const now = new Date().toISOString();
  db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .run(key, String(value), now);
  return String(value);
}

export function getOfflineTtlHours(deviceRow = null) {
  const raw = deviceRow?.offline_ttl_hours ?? getSetting('offline_ttl_hours', '72');
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 72;
}

function buildSnapshotManifest(packageVersion) {
  const modelRows = db.prepare('SELECT * FROM biometric_models ORDER BY id').all();
  const userRows = db.prepare('SELECT * FROM users ORDER BY id').all();
  const templateRows = db.prepare(
    `SELECT t.*, u.employee_id AS employee_code FROM biometric_templates t
     JOIN users u ON u.id = t.employee_id
     WHERE t.status = 'approved' AND u.active = 1
     ORDER BY t.id`
  ).all();
  const revokedRows = db.prepare(
    `SELECT t.*, u.employee_id AS employee_code FROM biometric_templates t
     LEFT JOIN users u ON u.id = t.employee_id
     WHERE t.status = 'revoked'
     ORDER BY t.revoked_at`
  ).all();
  const safeParse = (raw, fallback) => { try { return JSON.parse(raw); } catch { return fallback; } };
  return {
    schema: 1,
    packageVersion,
    generatedAt: new Date().toISOString(),
    modelRegistry: modelRows.map((m) => ({
      id: m.id,
      role: m.role,
      displayName: m.display_name,
      dimension: m.dimension,
      licenseStatus: m.license_status,
      productionEnabled: Boolean(m.production_enabled),
    })),
    employees: userRows.map((u) => ({
      id: u.id,
      employeeId: u.employee_id || u.username,
      name: u.name,
      department: u.department || '',
      position: u.position || '',
      kemandoran: u.kemandoran || '',
      active: Boolean(u.active),
      enrollmentStatus: u.enrollment_status || 'not_enrolled',
      currentTemplateVersion: u.current_template_version || 0,
      updatedAt: u.updated_at,
    })),
    templates: templateRows.map((t) => ({
      templateId: t.id,
      employeeId: t.employee_id,
      employeeCode: t.employee_code,
      templateVersion: t.template_version,
      modelId: t.model_id,
      dimension: t.dimension,
      embeddings: safeParse(t.embedding, []),
      qualityScore: t.quality_score,
      approvedAt: t.approved_at,
    })),
    tombstones: revokedRows.map((t) => ({
      templateId: t.id,
      employeeId: t.employee_id,
      employeeCode: t.employee_code || '',
      templateVersion: t.template_version,
      revokedAt: t.revoked_at,
      reason: t.revoke_reason || '',
    })),
  };
}

function storePackage(manifest, actor = 'system') {
  const manifestJson = JSON.stringify(manifest);
  const signed = signManifest(manifestJson);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO template_packages (package_version, kind, model_id, manifest_json, signature, sign_algorithm, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(manifest.packageVersion, 'full', 'multi', manifestJson, signed.signature, signed.signAlgorithm, actor, now);
  setSetting('template_package_version', manifest.packageVersion);
  return {
    packageVersion: manifest.packageVersion,
    manifest,
    manifestJson,
    signature: signed.signature,
    signAlgorithm: signed.signAlgorithm,
    publicKeyPem: signed.publicKeyPem,
  };
}

export function buildNewPackage(actor = 'system') {
  const current = Number(getSetting('template_package_version', '0')) || 0;
  const maxRow = db.prepare('SELECT COALESCE(MAX(package_version), 0) AS v FROM template_packages').get();
  const nextVersion = Math.max(current, Number(maxRow.v) || 0) + 1;
  const manifest = buildSnapshotManifest(nextVersion);
  return storePackage(manifest, actor);
}

export function ensureLatestPackage(actor = 'system') {
  const latest = db.prepare('SELECT * FROM template_packages ORDER BY package_version DESC LIMIT 1').get();
  if (latest) {
    return {
      packageVersion: latest.package_version,
      kind: latest.kind,
      manifest: JSON.parse(latest.manifest_json),
      manifestJson: latest.manifest_json,
      signature: latest.signature,
      signAlgorithm: latest.sign_algorithm,
      publicKeyPem: ensurePackageKeys().publicKeyPem,
    };
  }
  return buildNewPackage(actor);
}

export function getPackageSince(sinceVersion, actor = 'system') {
  const latest = ensureLatestPackage(actor);
  const since = Number(sinceVersion || 0);
  if (!since) return { upToDate: false, fullSnapshot: true, ...latest };
  if (since >= latest.packageVersion) {
    return { upToDate: true, packageVersion: latest.packageVersion };
  }
  const oldRow = db.prepare('SELECT * FROM template_packages WHERE package_version = ?').get(since);
  if (!oldRow) return { upToDate: false, fullSnapshot: true, ...latest };
  const oldManifest = JSON.parse(oldRow.manifest_json);
  const latestManifest = latest.manifest;
  const oldEmployees = new Map(oldManifest.employees.map((e) => [e.id, e]));
  const oldTemplates = new Map((oldManifest.templates || []).map((t) => [t.templateId, t]));
  const changedEmployees = latestManifest.employees.filter((e) => JSON.stringify(oldEmployees.get(e.id)) !== JSON.stringify(e));
  const changedTemplates = latestManifest.templates.filter((t) => JSON.stringify(oldTemplates.get(t.templateId)) !== JSON.stringify(t));
  const delta = {
    schema: 1,
    packageVersion: latest.packageVersion,
    baseVersion: since,
    kind: 'delta',
    generatedAt: new Date().toISOString(),
    modelRegistry: latestManifest.modelRegistry,
    employees: changedEmployees,
    templates: changedTemplates,
    tombstones: latestManifest.tombstones,
  };
  const manifestJson = JSON.stringify(delta);
  const signed = signManifest(manifestJson);
  return {
    upToDate: false,
    fullSnapshot: false,
    packageVersion: latest.packageVersion,
    kind: 'delta',
    manifest: delta,
    manifestJson,
    signature: signed.signature,
    signAlgorithm: signed.signAlgorithm,
    publicKeyPem: signed.publicKeyPem,
  };
}

export function touchPackageAfterMutation(actor = 'system') {
  try {
    return buildNewPackage(actor);
  } catch (err) {
    console.error('package rebuild failed:', err.message);
    return null;
  }
}
