import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'absensi-phase2-'));
process.env.NODE_ENV = 'test';
process.env.ABSENSI_DATA_DIR = tmpDir;
process.env.HTTPS_ENABLED = '0';
process.env.ADMIN_COOKIE_SECURE = 'false';
process.env.BIOMETRIC_ENROLLMENT_ENABLED = 'true';
process.env.ADMIN_SESSION_TTL_SECONDS = '3600';

const { app } = await import('../../server/index.js');
const { createOrUpdateAdmin } = await import('../../server/phase2/auth.js');
const db = (await import('../../server/db.js')).default;

createOrUpdateAdmin({ email: 'super@test.local', password: 'SuperPass123!', role: 'super_admin' });
createOrUpdateAdmin({ email: 'operator@test.local', password: 'OperPass123!', role: 'operator' });
createOrUpdateAdmin({ email: 'auditor@test.local', password: 'AuditPass123!', role: 'auditor' });

const server = await new Promise((resolve) => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => { server.close(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

async function login(email, password) {
  const res = await fetch(`${base}/api/admin/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  const setCookie = res.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];
  return { cookie, csrf: body.csrfToken, setCookie, admin: body.admin };
}

function authHeaders(session, extra = {}) {
  return { cookie: session.cookie, 'x-csrf-token': session.csrf, ...extra };
}

test('admin auth cookie flags, session, logout, CSRF and expiry config', async () => {
  const unauth = await fetch(`${base}/api/admin/employees`);
  assert.equal(unauth.status, 401);
  const legacy = await fetch(`${base}/api/users`);
  assert.equal(legacy.status, 401);

  const bad = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'super@test.local', password: 'wrong' }) });
  assert.equal(bad.status, 401);

  const s = await login('super@test.local', 'SuperPass123!');
  assert.match(s.setCookie, /HttpOnly/i);
  assert.match(s.setCookie, /SameSite=Strict/i);
  assert.ok(s.admin.permissions.includes('employees.write'));
  assert.ok(!s.admin.permissions.some((p) => /export/i.test(p)));

  const info = await fetch(`${base}/api/admin/session`, { headers: { cookie: s.cookie } });
  assert.equal(info.status, 200);
  const infoBody = await info.json();
  assert.equal(infoBody.csrfToken, s.csrf);

  // mutation without CSRF must fail
  const noCsrf = await fetch(`${base}/api/admin/departments`, { method: 'POST', headers: { cookie: s.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'NoCSRF' }) });
  assert.equal(noCsrf.status, 403);

  const logout = await fetch(`${base}/api/admin/logout`, { method: 'POST', headers: authHeaders(s) });
  assert.equal(logout.status, 200);
  const after = await fetch(`${base}/api/admin/session`, { headers: { cookie: s.cookie } });
  assert.equal(after.status, 401);
});

test('RBAC enforced on backend by role', async () => {
  const op = await login('operator@test.local', 'OperPass123!');
  const audit = await login('auditor@test.local', 'AuditPass123!');
  const superS = await login('super@test.local', 'SuperPass123!');

  assert.equal((await fetch(`${base}/api/admin/devices`, { headers: { cookie: op.cookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/admin/audit-logs`, { headers: { cookie: op.cookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/admin/audit-logs`, { headers: { cookie: audit.cookie } })).status, 200);
  assert.equal((await fetch(`${base}/api/admin/employees`, { headers: { cookie: audit.cookie } })).status, 200);
  const auditCreate = await fetch(`${base}/api/admin/employees`, { method: 'POST', headers: authHeaders(audit, { 'content-type': 'application/json' }), body: JSON.stringify({ name: 'Nope', employeeId: 'NOPE01' }) });
  assert.equal(auditCreate.status, 403);
  assert.equal((await fetch(`${base}/api/admin/devices`, { headers: { cookie: superS.cookie } })).status, 200);
});

let operatorSession;
let employee;

test('employee lifecycle + consent + supervised enrollment + template versioning', async () => {
  operatorSession = await login('operator@test.local', 'OperPass123!');
  const create = await fetch(`${base}/api/admin/employees`, {
    method: 'POST', headers: authHeaders(operatorSession, { 'content-type': 'application/json' }),
    body: JSON.stringify({ name: 'Budi Test', employeeId: 'EMP-TEST-001', department: 'IT', nip: '12345' }),
  });
  const createBody = await create.json();
  assert.equal(create.status, 201, JSON.stringify(createBody));
  employee = createBody.employee;
  assert.equal(employee.active, true);
  assert.equal(employee.enrollmentStatus, 'not_enrolled');
  assert.equal(employee.department, 'IT');

  const config = await fetch(`${base}/api/admin/enrollment/config`, { headers: { cookie: operatorSession.cookie } });
  const cfg = await config.json();
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.rawPhotosStored, false);
  assert.deepEqual(cfg.poses, ['front', 'left', 'right']);
  assert.equal(cfg.contractCompatible, true);
  assert.equal(cfg.embeddingContract.modelId, 'experimental-browser-faceapi-128');
  assert.equal(cfg.embeddingContract.dimension, 128);

  // enrollment without consent must fail
  const noConsent = await fetch(`${base}/api/admin/enrollment/sessions`, {
    method: 'POST', headers: authHeaders(operatorSession, { 'content-type': 'application/json' }),
    body: JSON.stringify({ employeeId: employee.id, consentRecordId: 1 }),
  });
  assert.equal(noConsent.status, 422);

  const consent = await fetch(`${base}/api/admin/employees/${employee.id}/consent`, {
    method: 'POST', headers: authHeaders(operatorSession, { 'content-type': 'application/json' }),
    body: JSON.stringify({ consentVersion: 'consent_v1', notes: 'Test synthetic consent' }),
  });
  const consentBody = await consent.json();
  assert.equal(consent.status, 201);
  assert.equal(consentBody.consentRecord.status, 'granted');

  const sessRes = await fetch(`${base}/api/admin/enrollment/sessions`, {
    method: 'POST', headers: authHeaders(operatorSession, { 'content-type': 'application/json' }),
    body: JSON.stringify({ employeeId: employee.id, consentRecordId: consentBody.consentRecord.id }),
  });
  const sessBody = await sessRes.json();
  assert.equal(sessRes.status, 201, JSON.stringify(sessBody));
  const sid = sessBody.session.id;
  assert.equal(sessBody.session.status, 'capturing');

  const makeDescriptor = (seed) => Array.from({ length: 128 }, (_, i) => Math.sin(seed + i * 0.01));
  // invalid dimension rejected
  const badDim = await fetch(`${base}/api/admin/enrollment/sessions/${sid}/captures`, {
    method: 'POST', headers: authHeaders(operatorSession, { 'content-type': 'application/json' }),
    body: JSON.stringify({ pose: 'front', qualityScore: 88, passed: true, descriptor: [1, 2, 3] }),
  });
  assert.equal(badDim.status, 422);

  // rejected quality pose transitions to quality_failed
  const failed = await fetch(`${base}/api/admin/enrollment/sessions/${sid}/captures`, {
    method: 'POST', headers: authHeaders(operatorSession, { 'content-type': 'application/json' }),
    body: JSON.stringify({ pose: 'left', qualityScore: 20, passed: false, failureReason: 'too_dark' }),
  });
  assert.equal((await failed.json()).session.status, 'quality_failed');

  for (const [i, pose] of ['front', 'left', 'right'].entries()) {
    const r = await fetch(`${base}/api/admin/enrollment/sessions/${sid}/captures`, {
      method: 'POST', headers: authHeaders(operatorSession, { 'content-type': 'application/json' }),
      body: JSON.stringify({ pose, qualityScore: 90 + i, passed: true, descriptor: makeDescriptor(i + 1), image: 'data:image/jpeg;base64,SHOULD_NOT_STORE' }),
    });
    assert.equal(r.status, 201, await r.text());
  }
  const detail = await (await fetch(`${base}/api/admin/enrollment/sessions/${sid}`, { headers: { cookie: operatorSession.cookie } })).json();
  assert.equal(detail.session.status, 'ready_for_review');
  assert.equal(detail.session.captures.length, 3);
  assert.ok(detail.session.captures.every((c) => c.hasDescriptor === true && !('descriptor' in c)));

  const approve = await fetch(`${base}/api/admin/enrollment/sessions/${sid}/review`, {
    method: 'POST', headers: authHeaders(operatorSession, { 'content-type': 'application/json' }),
    body: JSON.stringify({ decision: 'approve', notes: 'Synthetic approval' }),
  });
  const approveBody = await approve.json();
  assert.equal(approve.status, 200, JSON.stringify(approveBody));
  assert.equal(approveBody.template.templateVersion, 1);
  assert.equal(approveBody.session.status, 'approved');

  const empAfter = await (await fetch(`${base}/api/admin/employees/${employee.id}`, { headers: { cookie: operatorSession.cookie } })).json();
  assert.equal(empAfter.employee.enrollmentStatus, 'approved');
  assert.equal(empAfter.employee.currentTemplateVersion, 1);
  const syncAfterApprove = await (await fetch(`${base}/api/sync`)).json();
  assert.equal(syncAfterApprove.embedding.modelId, 'experimental-browser-faceapi-128');
  assert.equal(syncAfterApprove.embedding.dimension, 128);
  const syncedEmployee = syncAfterApprove.users.find((u) => u.name === 'Budi Test');
  assert.equal(syncedEmployee.faceDescriptors.length, 3);
  assert.ok(syncedEmployee.faceDescriptors.every((d) => Array.isArray(d) && d.length === 128));
  assert.deepEqual(syncedEmployee.faceDescriptors[0], makeDescriptor(1));

  // ensure raw image was never stored and descriptors not exposed by template list
  const captures = db.prepare('SELECT descriptor FROM enrollment_captures WHERE session_id = ?').all(sid);
  assert.ok(captures.every((c) => c.descriptor === null));
  const templates = await (await fetch(`${base}/api/admin/employees/${employee.id}/templates`, { headers: { cookie: operatorSession.cookie } })).json();
  assert.equal(templates.templates.length, 1);
  assert.ok(!JSON.stringify(templates).includes('embedding'));

  // second enrollment approval creates v2 and revokes v1
  const consent2 = await (await fetch(`${base}/api/admin/employees/${employee.id}/consent`, {
    method: 'POST', headers: authHeaders(operatorSession, { 'content-type': 'application/json' }), body: JSON.stringify({ consentVersion: 'consent_v1' }),
  })).json();
  const s2 = await (await fetch(`${base}/api/admin/enrollment/sessions`, {
    method: 'POST', headers: authHeaders(operatorSession, { 'content-type': 'application/json' }),
    body: JSON.stringify({ employeeId: employee.id, consentRecordId: consent2.consentRecord.id }),
  })).json();
  for (const [i, pose] of ['front', 'left', 'right'].entries()) {
    await fetch(`${base}/api/admin/enrollment/sessions/${s2.session.id}/captures`, {
      method: 'POST', headers: authHeaders(operatorSession, { 'content-type': 'application/json' }),
      body: JSON.stringify({ pose, qualityScore: 92, passed: true, descriptor: makeDescriptor(i + 10) }),
    });
  }
  const approve2 = await (await fetch(`${base}/api/admin/enrollment/sessions/${s2.session.id}/review`, {
    method: 'POST', headers: authHeaders(operatorSession, { 'content-type': 'application/json' }), body: JSON.stringify({ decision: 'approve' }),
  })).json();
  assert.equal(approve2.template.templateVersion, 2);
  const history = await (await fetch(`${base}/api/admin/employees/${employee.id}/history`, { headers: { cookie: operatorSession.cookie } })).json();
  assert.equal(history.templates.length, 2);
  assert.equal(history.templates.find((t) => t.templateVersion === 1).status, 'revoked');
  assert.equal(history.templates.find((t) => t.templateVersion === 2).status, 'approved');
});

async function signedDeviceRequest(deviceId, privateKey, method, urlPath, body = undefined) {
  const rawBody = body === undefined ? '' : JSON.stringify(body);
  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(12).toString('hex');
  const bodyHash = crypto.createHash('sha256').update(rawBody).digest('hex');
  const canonical = [method.toUpperCase(), urlPath, timestamp, nonce, bodyHash].join('\n');
  const signature = crypto.sign('sha256', Buffer.from(canonical), { key: privateKey, dsaEncoding: 'der' }).toString('base64');
  const headers = {
    'x-device-id': deviceId, 'x-device-timestamp': timestamp, 'x-device-nonce': nonce, 'x-device-signature': signature,
  };
  if (rawBody) headers['content-type'] = 'application/json';
  return { fetch: () => fetch(`${base}${urlPath}`, { method, headers, body: rawBody || undefined }), rawBody };
}

test('device registration, approval, signed config/package, revocation and replay protection', async () => {
  const superS = await login('super@test.local', 'SuperPass123!');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
  const deviceId = 'device-test-0001';
  const reg = await fetch(`${base}/api/device/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deviceId, name: 'Test Phone', ownerType: 'personal', publicKey: publicKeyPem, appVersion: '0.1.48' }),
  });
  assert.equal(reg.status, 201, await reg.text());

  // pending device cannot fetch config
  const pendingReq = await signedDeviceRequest(deviceId, privateKey, 'GET', '/api/device/config');
  const pending = await pendingReq.fetch();
  assert.equal(pending.status, 403);
  assert.equal((await pending.json()).error, 'device_pending_approval');

  const approve = await fetch(`${base}/api/admin/devices/${deviceId}/approve`, { method: 'POST', headers: authHeaders(superS) });
  assert.equal(approve.status, 200);

  const cfgReq = await signedDeviceRequest(deviceId, privateKey, 'GET', '/api/device/config');
  const cfgRes = await cfgReq.fetch();
  const cfg = await cfgRes.json();
  assert.equal(cfgRes.status, 200, JSON.stringify(cfg));
  assert.equal(cfg.compliance.offlineTtlHours, 72);
  assert.equal(cfg.compliance.kioskModeRequired, false);
  assert.ok(Array.isArray(cfg.modelRegistry));

  // package signature verify
  const pkgReq = await signedDeviceRequest(deviceId, privateKey, 'GET', '/api/device/template-package?since=0');
  const pkgRes = await pkgReq.fetch();
  const pkg = await pkgRes.json();
  assert.equal(pkgRes.status, 200);
  assert.equal(pkg.fullSnapshot, true);
  const verified = crypto.verify(null, Buffer.from(pkg.manifestJson), crypto.createPublicKey(pkg.publicKeyPem), Buffer.from(pkg.signature, 'base64'));
  assert.equal(verified, true);
  assert.ok(pkg.manifest.employees.some((e) => e.employeeId === 'EMP-TEST-001'));
  const tpl = pkg.manifest.templates.find((t) => t.employeeCode === 'EMP-TEST-001');
  assert.ok(tpl && tpl.embeddings.length === 3 && tpl.embeddings[0].length === 128);
  assert.ok(!JSON.stringify(pkg.manifest).includes('data:image'));

  // up-to-date package
  const upReq = await signedDeviceRequest(deviceId, privateKey, 'GET', `/api/device/template-package?since=${pkg.packageVersion}`);
  const up = await upReq.fetch();
  const upBody = await up.json();
  assert.equal(upBody.upToDate, true);

  // admin revoke
  const revoke = await fetch(`${base}/api/admin/devices/${deviceId}/revoke`, {
    method: 'POST', headers: authHeaders(superS, { 'content-type': 'application/json' }), body: JSON.stringify({ reason: 'test revoke' }),
  });
  assert.equal(revoke.status, 200);
  const afterRev = await (await signedDeviceRequest(deviceId, privateKey, 'GET', '/api/device/config')).fetch();
  assert.equal(afterRev.status, 403);
  assert.equal((await afterRev.json()).error, 'device_revoked');
});

test('template revoke clears face descriptors from mobile sync', async () => {
  const superS = await login('super@test.local', 'SuperPass123!');
  const templates = await (await fetch(`${base}/api/admin/employees/${employee.id}/templates`, { headers: { cookie: superS.cookie } })).json();
  const approved = templates.templates.find((t) => t.status === 'approved');
  assert.ok(approved);
  const rv = await fetch(`${base}/api/admin/templates/${approved.id}/revoke`, {
    method: 'POST', headers: authHeaders(superS, { 'content-type': 'application/json' }), body: JSON.stringify({ reason: 'test revoke template' }),
  });
  assert.equal(rv.status, 200);
  const syncAfterRevoke = await (await fetch(`${base}/api/sync`)).json();
  assert.equal(syncAfterRevoke.users.find((u) => u.name === 'Budi Test').faceDescriptors.length, 0);
});

test('signed request replay nonce and tampered signature rejected', async () => {
  const superS = await login('super@test.local', 'SuperPass123!');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const deviceId = 'device-test-0002';
  await fetch(`${base}/api/device/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deviceId, name: 'Second Phone', ownerType: 'company', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }),
  });
  await fetch(`${base}/api/admin/devices/${deviceId}/approve`, { method: 'POST', headers: authHeaders(superS) });

  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(12).toString('hex');
  const bodyHash = crypto.createHash('sha256').update('').digest('hex');
  const canonical = ['GET', '/api/device/config', timestamp, nonce, bodyHash].join('\n');
  const signature = crypto.sign('sha256', Buffer.from(canonical), { key: privateKey, dsaEncoding: 'der' }).toString('base64');
  const headers = { 'x-device-id': deviceId, 'x-device-timestamp': timestamp, 'x-device-nonce': nonce, 'x-device-signature': signature };
  assert.equal((await fetch(`${base}/api/device/config`, { headers })).status, 200);
  const replay = await fetch(`${base}/api/device/config`, { headers });
  assert.equal(replay.status, 401);
  assert.match((await replay.json()).error, /replay/i);

  const badHeaders = { ...headers, 'x-device-nonce': crypto.randomBytes(12).toString('hex'), 'x-device-signature': Buffer.from('bad').toString('base64') };
  assert.equal((await fetch(`${base}/api/device/config`, { headers: badHeaders })).status, 401);
});

test('attendance batch: idempotency, duplicate event, conflict preserved, pending device rejected', async () => {
  const superS = await login('super@test.local', 'SuperPass123!');
  async function makeApprovedDevice(deviceId) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    await fetch(`${base}/api/device/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, name: deviceId, ownerType: 'company', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }),
    });
    await fetch(`${base}/api/admin/devices/${deviceId}/approve`, { method: 'POST', headers: authHeaders(superS) });
    return privateKey;
  }
  const keyA = await makeApprovedDevice('device-att-0001');
  const keyB = await makeApprovedDevice('device-att-0002');
  const batchA = {
    clientBatchId: 'batch-0001-aaaa',
    events: [{ eventUuid: 'evt-0001-aaaa', employeeId: 'EMP-TEST-001', type: 'in', eventAt: '2026-12-18T01:00:00.000Z' }],
  };
  const reqA = await signedDeviceRequest('device-att-0001', keyA, 'POST', '/api/device/attendance/batch', batchA);
  const resA = await reqA.fetch();
  const ackA = await resA.json();
  assert.equal(resA.status, 201, JSON.stringify(ackA));
  assert.equal(ackA.results[0].status, 'accepted');

  // replay same event in new batch -> duplicate event ack, no duplicate row
  const dupBatch = {
    clientBatchId: 'batch-0002-aaaa',
    events: [{ eventUuid: 'evt-0001-aaaa', employeeId: 'EMP-TEST-001', type: 'in', eventAt: '2026-12-18T01:00:00.000Z' }],
  };
  const dupAck = await (await (await signedDeviceRequest('device-att-0001', keyA, 'POST', '/api/device/attendance/batch', dupBatch)).fetch()).json();
  assert.equal(dupAck.results[0].status, 'duplicate');

  // same batch uuid replay returns identical ack with idempotentReplay true
  const reqAgain = await signedDeviceRequest('device-att-0001', keyA, 'POST', '/api/device/attendance/batch', batchA);
  const again = await reqAgain.fetch();
  const againBody = await again.json();
  assert.equal(again.status, 200);
  assert.equal(againBody.idempotentReplay, true);
  assert.equal(againBody.results[0].attendanceId, ackA.results[0].attendanceId);

  // Device B offline second check-in same employee/type/date -> conflict event preserved for review
  const batchB = {
    clientBatchId: 'batch-0003-bbbb',
    events: [{ eventUuid: 'evt-0002-bbbb', employeeId: 'EMP-TEST-001', type: 'in', eventAt: '2026-12-18T01:05:00.000Z' }],
  };
  const ackB = await (await (await signedDeviceRequest('device-att-0002', keyB, 'POST', '/api/device/attendance/batch', batchB)).fetch()).json();
  assert.equal(ackB.results[0].status, 'conflict_pending_review');
  const rows = db.prepare("SELECT * FROM attendance WHERE user_id = ? ORDER BY id").all(employee.id);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].resolution_status, 'conflict_pending_review');
  const attList = await (await fetch(`${base}/api/admin/attendance`, { headers: { cookie: superS.cookie } })).json();
  assert.ok(attList.attendance.some((a) => a.eventUuid === 'evt-0002-bbbb' && a.resolutionStatus === 'conflict_pending_review'));
});

test('offline TTL setting is configurable, not hardcoded, and audit logs recorded', async () => {
  const superS = await login('super@test.local', 'SuperPass123!');
  const getCfg = await (await fetch(`${base}/api/admin/settings`, { headers: { cookie: superS.cookie } })).json();
  assert.equal(getCfg.configuredOfflineTtlHours, 72);
  const put = await fetch(`${base}/api/admin/settings`, {
    method: 'PUT', headers: authHeaders(superS, { 'content-type': 'application/json' }), body: JSON.stringify({ offlineTtlHours: 48 }),
  });
  assert.equal(put.status, 200);
  const getCfg2 = await (await fetch(`${base}/api/admin/settings`, { headers: { cookie: superS.cookie } })).json();
  assert.equal(getCfg2.configuredOfflineTtlHours, 48);
  const logs = await (await fetch(`${base}/api/admin/audit-logs`, { headers: { cookie: superS.cookie } })).json();
  assert.ok(logs.logs.some((l) => l.action === 'settings.update'));
  assert.ok(logs.logs.some((l) => l.action === 'admin.login.success'));
  assert.ok(logs.logs.some((l) => l.action === 'employee.create'));
});
