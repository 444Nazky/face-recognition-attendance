// CI4 smoke test. Requires CI4 server running + admin exists.
// Usage: CI4_BASE=http://127.0.0.1:8082 ADMIN_EMAIL=... ADMIN_PASSWORD=... node tests/phase2/ci4-smoke.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const base = process.env.CI4_BASE || 'http://127.0.0.1:8082';
const email = process.env.ADMIN_EMAIL;
const password = process.env.ADMIN_PASSWORD;
if (!email || !password) { console.error('ADMIN_EMAIL/ADMIN_PASSWORD required'); process.exit(1); }

async function call(path, { method = 'GET', body, cookie = '', csrf = '', headers = {} } = {}) {
  const h = { ...headers };
  if (body !== undefined) h['content-type'] = 'application/json';
  if (cookie) h.cookie = cookie;
  if (csrf) h['x-csrf-token'] = csrf;
  const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, headers: res.headers };
}
function cookieFrom(res) { return (res.headers.get('set-cookie') || '').split(';')[0]; }
function signed(deviceId, privKey, method, urlPath, body) {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const ts = String(Date.now());
  const nonce = crypto.randomBytes(12).toString('hex');
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  const canonical = [method, urlPath, ts, nonce, hash].join('\n');
  const sig = crypto.sign('sha256', Buffer.from(canonical), { key: privKey, dsaEncoding: 'der' }).toString('base64');
  const headers = { 'x-device-id': deviceId, 'x-device-timestamp': ts, 'x-device-nonce': nonce, 'x-device-signature': sig };
  if (raw) headers['content-type'] = 'application/json';
  return { headers, raw };
}

const suffix = crypto.randomBytes(4).toString('hex');
const login = await call('/api/admin/login', { method: 'POST', body: { email, password } });
assert.equal(login.status, 200, login.text);
const cookie = cookieFrom(login);
const csrf = login.json.csrfToken;
assert.ok(cookie.length > 10 && csrf.length > 10);

const empRes = await call('/api/admin/employees', { method: 'POST', cookie, csrf, body: { name: 'Smoke CI4', employeeId: 'CI4-' + suffix, department: 'IT' } });
assert.equal(empRes.status, 201, empRes.text);
const employee = empRes.json.employee;

const consent = await call(`/api/admin/employees/${employee.id}/consent`, { method: 'POST', cookie, csrf, body: { consentVersion: 'consent_v1' } });
assert.equal(consent.status, 201, consent.text);
const session = await call('/api/admin/enrollment/sessions', { method: 'POST', cookie, csrf, body: { employeeId: employee.id, consentRecordId: consent.json.consentRecord.id } });
assert.equal(session.status, 201, session.text);
const sid = session.json.session.id;
const desc = (n) => Array.from({ length: 128 }, (_, i) => Math.sin(n + i * 0.01));
for (const [i, pose] of ['front', 'left', 'right'].entries()) {
  const cap = await call(`/api/admin/enrollment/sessions/${sid}/captures`, { method: 'POST', cookie, csrf, body: { pose, qualityScore: 90 + i, passed: true, descriptor: desc(i + 1) } });
  assert.equal(cap.status, 201, cap.text);
}
const review = await call(`/api/admin/enrollment/sessions/${sid}/review`, { method: 'POST', cookie, csrf, body: { decision: 'approve', notes: 'smoke' } });
assert.equal(review.status, 200, review.text);
assert.equal(review.json.template.templateVersion, 1);

// Device signed flow
const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const deviceId = 'ci4-device-' + suffix;
const reg = await call('/api/device/register', { method: 'POST', body: { deviceId, name: 'CI4 Smoke Device', ownerType: 'personal', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) } });
assert.equal(reg.status, 201, reg.text);
const pending = signed(deviceId, privateKey, 'GET', '/api/device/config');
const pendingRes = await call('/api/device/config', { headers: pending.headers });
assert.equal(pendingRes.status, 403); assert.equal(pendingRes.json.error, 'device_pending_approval');

const approve = await call(`/api/admin/devices/${deviceId}/approve`, { method: 'POST', cookie, csrf });
assert.equal(approve.status, 200, approve.text);
const cfgSig = signed(deviceId, privateKey, 'GET', '/api/device/config');
const cfg = await call('/api/device/config', { headers: cfgSig.headers });
assert.equal(cfg.status, 200, cfg.text);
assert.equal(cfg.json.compliance.offlineTtlHours, 72);

const pkgSig = signed(deviceId, privateKey, 'GET', '/api/device/template-package?since=0');
const pkgRes = await call('/api/device/template-package?since=0', { headers: pkgSig.headers });
assert.equal(pkgRes.status, 200, pkgRes.text);
const pkg = pkgRes.json;
assert.equal(pkg.fullSnapshot, true);
const sigOk = crypto.verify(null, Buffer.from(pkg.manifestJson), crypto.createPublicKey(pkg.publicKeyPem), Buffer.from(pkg.signature, 'base64'));
assert.equal(sigOk, true, 'Ed25519 package signature must verify');
assert.ok(pkg.manifest.templates.some((t) => t.employeeCode === employee.employeeId));

const batchBody = { clientBatchId: 'ci4-batch-' + suffix, events: [{ eventUuid: 'ci4-evt-' + suffix, employeeId: employee.employeeId, type: 'in', eventAt: '2026-12-18T01:00:00.000Z' }] };
const bReq = signed(deviceId, privateKey, 'POST', '/api/device/attendance/batch', batchBody);
const batchRes = await call('/api/device/attendance/batch', { method: 'POST', headers: bReq.headers, body: batchBody });
assert.equal(batchRes.status, 201, batchRes.text);
assert.equal(batchRes.json.results[0].status, 'accepted');
const bReq2 = signed(deviceId, privateKey, 'POST', '/api/device/attendance/batch', batchBody);
const batchReplay = await call('/api/device/attendance/batch', { method: 'POST', headers: bReq2.headers, body: batchBody });
assert.equal(batchReplay.status, 200, batchReplay.text);
assert.equal(batchReplay.json.idempotentReplay, true);

const revoke = await call(`/api/admin/devices/${deviceId}/revoke`, { method: 'POST', cookie, csrf, body: { reason: 'smoke done' } });
assert.equal(revoke.status, 200, revoke.text);
const revokedSig = signed(deviceId, privateKey, 'GET', '/api/device/config');
const revokedRes = await call('/api/device/config', { headers: revokedSig.headers });
assert.equal(revokedRes.status, 403); assert.equal(revokedRes.json.error, 'device_revoked');

console.log(JSON.stringify({ ok: true, employeeId: employee.employeeId, packageVersion: pkg.packageVersion, verifiedSignature: sigOk }));
