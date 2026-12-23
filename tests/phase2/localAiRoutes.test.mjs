import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import jpeg from 'jpeg-js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'absensi-local-ai-'));
process.env.NODE_ENV = 'test';
process.env.ABSENSI_DATA_DIR = tmpDir;
process.env.HTTPS_ENABLED = '0';
process.env.ADMIN_COOKIE_SECURE = 'false';
process.env.ADMIN_SESSION_TTL_SECONDS = '3600';

const { app } = await import('../../server/index.js');
const { createOrUpdateAdmin } = await import('../../server/phase2/auth.js');
const db = (await import('../../server/db.js')).default;
const { wibParts } = await import('../../server/validation/attendanceRules.js');
const { scanTodayLocalAiMissing } = await import('../../server/phase2/localAiService.js');
createOrUpdateAdmin({ email: 'super@test.local', password: 'SuperPass123!', role: 'super_admin' });

const server = await new Promise((resolve) => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => { server.close(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

async function login() {
  const res = await fetch(`${base}/api/admin/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'super@test.local', password: 'SuperPass123!' }),
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  return { cookie: (res.headers.get('set-cookie') || '').split(';')[0], csrf: body.csrfToken };
}

function tinyJpegDataUrl() {
  const width = 64; const height = 64;
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    data[i * 4] = 180; data[i * 4 + 1] = 140; data[i * 4 + 2] = 120; data[i * 4 + 3] = 255;
  }
  const jpg = jpeg.encode({ data, width, height }, 80).data;
  return `data:image/jpeg;base64,${jpg.toString('base64')}`;
}

test('Local AI endpoints berjalan terpisah, hanya hari ini, mode evaluasi, dan tidak mengubah data absensi', async () => {
  const today = wibParts(new Date()).date;
  const photo = tinyJpegDataUrl();
  const info = db.prepare(
    "INSERT INTO attendance (username, name, type, date, timestamp, match_score, photo, created_at) VALUES ('test', 'Test', 'in', ?, ?, 95, ?, ?)"
  ).run(today, `${today}T01:00:00.000Z`, photo, `${today}T01:00:00.000Z`);
  const id = Number(info.lastInsertRowid);
  const oldInfo = db.prepare(
    "INSERT INTO attendance (username, name, type, date, timestamp, match_score, photo, created_at) VALUES ('test', 'Test', 'in', '2020-01-01', '2020-01-01T01:00:00.000Z', 95, ?, '2020-01-01T01:00:00.000Z')"
  ).run(photo);
  const oldId = Number(oldInfo.lastInsertRowid);
  const hashBefore = crypto.createHash('sha256').update(JSON.stringify(db.prepare('SELECT * FROM attendance ORDER BY id').all())).digest('hex');
  const auth = await login();

  const statusRes = await fetch(`${base}/api/admin/attendance/local-ai-checks`, { headers: { cookie: auth.cookie } });
  assert.equal(statusRes.status, 200);
  const initial = await statusRes.json();
  assert.equal(initial.evaluationMode, true);
  assert.equal(initial.scope, 'today_only');
  assert.equal(initial.today, today);
  assert.equal(initial.model.available, true);
  assert.equal(Array.isArray(initial.checks), true);

  const postRes = await fetch(`${base}/api/admin/attendance/local-ai-check`, {
    method: 'POST',
    headers: { cookie: auth.cookie, 'content-type': 'application/json', 'x-csrf-token': auth.csrf },
    body: JSON.stringify({ items: [{ id }] }),
  });
  const postBody = await postRes.json();
  assert.equal(postRes.status, 200, JSON.stringify(postBody));
  assert.equal(postBody.evaluationMode, true);
  assert.equal(postBody.today, today);
  assert.equal(postBody.checks.length, 1);
  const check = postBody.checks[0];
  assert.equal(check.attendanceId, id);
  assert.ok(['valid', 'fraud_suspected', 'manual_review'].includes(check.verdict));
  assert.equal(check.evaluationMode, true);
  assert.ok(Array.isArray(check.reasons) && check.reasons.length > 0);
  assert.equal(typeof check.confidence, 'number');
  assert.match(check.modelId, /local-ai-mobilenetv3-small/);

  // Foto historis (bukan hari ini) wajib ditolak agar tidak scan seluruh riwayat.
  const oldRes = await fetch(`${base}/api/admin/attendance/local-ai-check`, {
    method: 'POST',
    headers: { cookie: auth.cookie, 'content-type': 'application/json', 'x-csrf-token': auth.csrf },
    body: JSON.stringify({ items: [{ id: oldId }] }),
  });
  assert.equal(oldRes.status, 422);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attendance_local_ai_checks WHERE attendance_id = ?').get(oldId).n, 0);

  const stored = db.prepare('SELECT * FROM attendance_local_ai_checks WHERE attendance_id = ?').get(id);
  assert.equal(stored.verdict, check.verdict);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attendance_fraud_checks').get().n, 0);
  const hashAfter = crypto.createHash('sha256').update(JSON.stringify(db.prepare('SELECT * FROM attendance ORDER BY id').all())).digest('hex');
  assert.equal(hashAfter, hashBefore);
});

test('watcher scanTodayLocalAiMissing memindai otomatis foto hari ini yang belum punya hasil', async () => {
  const today = wibParts(new Date()).date;
  const photo = tinyJpegDataUrl();
  const info = db.prepare(
    "INSERT INTO attendance (username, name, type, date, timestamp, match_score, photo, created_at) VALUES ('auto', 'Auto', 'in', ?, ?, 95, ?, ?)"
  ).run(today, `${today}T02:00:00.000Z`, photo, `${today}T02:00:00.000Z`);
  const id = Number(info.lastInsertRowid);
  const before = db.prepare('SELECT COUNT(*) AS n FROM attendance_local_ai_checks WHERE attendance_id = ?').get(id).n;
  assert.equal(before, 0);
  const res = await scanTodayLocalAiMissing({ limit: 50 });
  assert.ok(res.scanned >= 1);
  assert.equal(res.skipped, false);
  const stored = db.prepare('SELECT * FROM attendance_local_ai_checks WHERE attendance_id = ?').get(id);
  assert.ok(stored);
  assert.ok(['valid', 'fraud_suspected', 'manual_review'].includes(stored.verdict));
  const historical = db.prepare("SELECT COUNT(*) AS n FROM attendance_local_ai_checks c JOIN attendance a ON a.id = c.attendance_id WHERE a.date = '2020-01-01'").get().n;
  assert.equal(historical, 0);
});
