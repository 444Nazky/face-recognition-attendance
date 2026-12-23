import { Capacitor } from '@capacitor/core';
import { normalizeCooldownSec } from './scanPolicy.js';

const KEYS = {
  endpoint: 'absensi.endpoint',
  serverName: 'absensi.serverName',
  sync: 'absensi.sync',
  attendance: 'absensi.attendance',
  scanCooldown: 'absensi.scanCooldownSec',
  scanLooping: 'absensi.scanLooping',
};

const DEFAULT_SERVER_NAME = 'Intranet Kantor (LAN)';

export function defaultEndpoint() {
  if (Capacitor.isNativePlatform()) {
    return 'http://192.168.1.123:8081/api';
  }
  if (typeof window !== 'undefined' && /^https?:/.test(window.location.protocol)) {
    return `${window.location.origin}/api`;
  }
  return 'http://192.168.1.123:8081/api';
}

export function normalizeEndpoint(value) {
  let url = String(value || '').trim();
  if (!url) return defaultEndpoint();
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
  url = url.replace(/\/+$/, '');
  if (!/\/api$/i.test(url)) url = `${url}/api`;
  return url;
}

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage penuh / diblokir
  }
}

export function getEndpoint() {
  const stored = read(KEYS.endpoint, null);
  return stored ? stored : defaultEndpoint();
}

export function setEndpoint(url) {
  write(KEYS.endpoint, normalizeEndpoint(url));
}

export function getServerName() {
  const stored = read(KEYS.serverName, null);
  return typeof stored === 'string' && stored.trim() ? stored : DEFAULT_SERVER_NAME;
}

export function setServerName(name) {
  const value = String(name || '').trim() || DEFAULT_SERVER_NAME;
  write(KEYS.serverName, value);
  return value;
}

export function getSyncData() {
  return read(KEYS.sync, {
    syncedAt: null,
    serverTime: null,
    clockOffsetMs: 0,
    embedding: null,
    users: [],
  });
}

export function setSyncData(serverTime, users, embedding = null) {
  const offset = serverTime ? new Date(serverTime).getTime() - Date.now() : 0;
  const data = {
    syncedAt: new Date().toISOString(),
    serverTime,
    clockOffsetMs: Number.isFinite(offset) ? offset : 0,
    embedding: embedding || null,
    users: Array.isArray(users) ? users : [],
  };
  write(KEYS.sync, data);
  return data;
}

export function getScanCooldownSec() {
  return normalizeCooldownSec(read(KEYS.scanCooldown, 3));
}

export function setScanCooldownSec(value) {
  const n = normalizeCooldownSec(value);
  write(KEYS.scanCooldown, n);
  return n;
}

export function getScanLooping() {
  const stored = read(KEYS.scanLooping, true);
  return stored !== false;
}

export function setScanLooping(value) {
  const enabled = Boolean(value);
  write(KEYS.scanLooping, enabled);
  return enabled;
}

export function getAttendance() {
  const list = read(KEYS.attendance, []);
  return Array.isArray(list) ? list : [];
}

export function saveAttendance(list) {
  write(KEYS.attendance, list);
  return list;
}

export function todayStr(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// Status tombol harian: masuk/pulang bergantian tanpa batas selama tahap demo,
// dan otomatis kembali ke "masuk" saat tanggal berganti.
export function getDailyState(username, records, today = todayStr()) {
  const mine = (records || [])
    .filter((r) => r.username === username && r.date === today)
    .sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
  const inRecs = mine.filter((r) => r.type === 'in');
  const outRecs = mine.filter((r) => r.type === 'out');
  const inRec = inRecs.length ? inRecs[inRecs.length - 1] : null;
  const outRec = outRecs.length ? outRecs[outRecs.length - 1] : null;
  const lastRec = mine.length ? mine[mine.length - 1] : null;
  return {
    hasIn: Boolean(inRec),
    hasOut: Boolean(outRec),
    inRec,
    outRec,
    lastRec,
    nextType: lastRec && lastRec.type === 'in' ? 'out' : 'in',
  };
}
