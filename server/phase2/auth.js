import crypto from 'node:crypto';
import db from '../db.js';
import { logAudit } from './audit.js';
import { permissionsForRole, roleHasPermission } from './rbac.js';

export const SESSION_COOKIE = 'absensi_admin_session';
const SESSION_TTL_SECONDS = Math.max(5, Number(process.env.ADMIN_SESSION_TTL_SECONDS || 3600));
const COOKIE_SECURE = process.env.ADMIN_COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production';
const loginFailures = new Map();

export function hashAdminPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyAdminPassword(password, stored) {
  try {
    const [algo, salt, hash] = String(stored || '').split('$');
    if (algo !== 'scrypt' || !salt || !hash) return false;
    const actual = crypto.scryptSync(String(password), salt, 64);
    const expected = Buffer.from(hash, 'hex');
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function sha256(v) {
  return crypto.createHash('sha256').update(String(v)).digest('hex');
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
    }
  }
  return out;
}

export function publicAdmin(admin) {
  return {
    id: admin.id,
    email: admin.email,
    role: admin.role,
    permissions: permissionsForRole(admin.role),
  };
}

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

export function createOrUpdateAdmin({ email, password, role = 'super_admin', active = true, resetPassword = false }) {
  const normalized = normalizeEmail(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) throw new Error('Email admin tidak valid');
  if (!['super_admin', 'operator', 'auditor'].includes(role)) throw new Error('Role admin tidak valid');
  if (password != null && String(password).length < 8) throw new Error('Password admin minimal 8 karakter');
  const existing = db.prepare('SELECT * FROM admin_users WHERE email = ?').get(normalized);
  const now = new Date().toISOString();
  if (existing) {
    if (resetPassword) {
      if (!password) throw new Error('Password diperlukan untuk reset');
      db.prepare('UPDATE admin_users SET password_hash = ?, role = ?, active = ?, updated_at = ? WHERE id = ?')
        .run(hashAdminPassword(password), role, active ? 1 : 0, now, existing.id);
    } else {
      db.prepare('UPDATE admin_users SET role = ?, active = ?, updated_at = ? WHERE id = ?')
        .run(role, active ? 1 : 0, now, existing.id);
    }
    return publicAdmin(db.prepare('SELECT * FROM admin_users WHERE id = ?').get(existing.id));
  }
  if (!password) throw new Error('Password admin wajib diisi');
  const info = db.prepare(
    'INSERT INTO admin_users (email, password_hash, role, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(normalized, hashAdminPassword(password), role, active ? 1 : 0, now, now);
  return publicAdmin(db.prepare('SELECT * FROM admin_users WHERE id = ?').get(info.lastInsertRowid));
}

function setSessionCookie(res, token, maxAgeSeconds) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/api/admin',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (COOKIE_SECURE) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=0${COOKIE_SECURE ? '; Secure' : ''}`);
}

export function loginAdmin(req, res) {
  const email = normalizeEmail(req.body?.email);
  const password = String(req.body?.password || '');
  const key = `${req.ip || ''}:${email}`;
  const failure = loginFailures.get(key);
  if (failure && failure.lockedUntil > Date.now()) {
    logAudit({ actorType: 'admin', action: 'admin.login.rate_limited', targetType: 'admin', targetId: email, req });
    return res.status(429).json({ error: 'Terlalu banyak percobaan login. Coba lagi nanti.' });
  }
  const admin = db.prepare('SELECT * FROM admin_users WHERE email = ?').get(email);
  if (!admin || !admin.active || !verifyAdminPassword(password, admin.password_hash)) {
    const count = (failure?.count || 0) + 1;
    loginFailures.set(key, {
      count,
      lockedUntil: count >= 5 ? Date.now() + 10 * 60 * 1000 : 0,
    });
    logAudit({ actorType: 'admin', action: 'admin.login.failed', targetType: 'admin', targetId: email, req });
    return res.status(401).json({ error: 'Email atau password salah' });
  }
  loginFailures.delete(key);
  const token = crypto.randomBytes(32).toString('hex');
  const csrfToken = crypto.randomBytes(24).toString('hex');
  const now = Date.now();
  const expiresAt = new Date(now + SESSION_TTL_SECONDS * 1000).toISOString();
  db.prepare(
    'INSERT INTO admin_sessions (admin_id, token_hash, csrf_token, ip, user_agent, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(admin.id, sha256(token), csrfToken, String(req.ip || ''), String(req.headers['user-agent'] || ''), new Date(now).toISOString(), new Date(now).toISOString(), expiresAt);
  db.prepare('UPDATE admin_users SET last_login_at = ? WHERE id = ?').run(new Date(now).toISOString(), admin.id);
  setSessionCookie(res, token, SESSION_TTL_SECONDS);
  logAudit({ actorType: 'admin', actorId: admin.id, action: 'admin.login.success', targetType: 'admin', targetId: admin.email, req });
  return res.json({
    admin: publicAdmin(admin),
    csrfToken,
    expiresAt,
  });
}

export function logoutAdmin(req, res) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (req.adminSession) {
    db.prepare('DELETE FROM admin_sessions WHERE id = ?').run(req.adminSession.id);
  } else if (token) {
    db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(sha256(token));
  }
  if (req.admin) {
    logAudit({ actorType: 'admin', actorId: req.admin.id, action: 'admin.logout', targetType: 'admin', targetId: req.admin.email, req });
  }
  clearSessionCookie(res);
  return res.json({ ok: true });
}

export function requireAdmin(req, res, next) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return res.status(401).json({ error: 'Autentikasi admin diperlukan' });
  const session = db.prepare('SELECT * FROM admin_sessions WHERE token_hash = ?').get(sha256(token));
  if (!session) {
    clearSessionCookie(res);
    return res.status(401).json({ error: 'Sesi admin tidak valid' });
  }
  if (Date.parse(session.expires_at) <= Date.now()) {
    db.prepare('DELETE FROM admin_sessions WHERE id = ?').run(session.id);
    clearSessionCookie(res);
    return res.status(401).json({ error: 'Sesi admin kedaluwarsa' });
  }
  const admin = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(session.admin_id);
  if (!admin || !admin.active) {
    db.prepare('DELETE FROM admin_sessions WHERE id = ?').run(session.id);
    clearSessionCookie(res);
    return res.status(401).json({ error: 'Akun admin tidak aktif' });
  }
  const now = new Date().toISOString();
  db.prepare('UPDATE admin_sessions SET last_seen_at = ? WHERE id = ?').run(now, session.id);
  req.admin = admin;
  req.adminSession = session;
  next();
}

export function requirePermission(permission) {
  return (req, res, next) => {
    if (!req.admin) return res.status(401).json({ error: 'Autentikasi admin diperlukan' });
    if (!roleHasPermission(req.admin.role, permission)) {
      logAudit({
        actorType: 'admin', actorId: req.admin.id, action: 'admin.permission.denied',
        targetType: 'permission', targetId: permission, details: { role: req.admin.role }, req,
      });
      return res.status(403).json({ error: 'Akses ditolak untuk peran ini' });
    }
    next();
  };
}

export function requireCsrf(req, res, next) {
  const token = String(req.headers['x-csrf-token'] || '');
  const expected = String(req.adminSession?.csrf_token || '');
  if (!token || !expected || token.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected))) {
    return res.status(403).json({ error: 'CSRF token tidak valid' });
  }
  next();
}

export function sessionInfo(req, res) {
  return res.json({
    admin: publicAdmin(req.admin),
    csrfToken: req.adminSession.csrf_token,
    expiresAt: req.adminSession.expires_at,
  });
}
