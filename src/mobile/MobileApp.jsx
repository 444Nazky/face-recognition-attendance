import { useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import Icon from '../components/Icon.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import FaceScanOverlay from './FaceScanOverlay.jsx';
import HomeMapCard from './HomeMapCard.jsx';
import SecurityWarningOverlay from './SecurityWarningOverlay.jsx';
import { api } from '../lib/api.js';
import { checkSecurityIssue, requestLocationPermission } from '../lib/securityGuard.js';
import { applyTheme, getTheme, saveTheme } from '../lib/theme.js';
import {
  getAttendance,
  getDailyState,
  getEndpoint,
  getScanCooldownSec,
  getServerName,
  getSyncData,
  normalizeEndpoint,
  saveAttendance,
  setEndpoint as persistEndpoint,
  setScanCooldownSec,
  setServerName as persistServerName,
  setSyncData,
  todayStr,
} from '../lib/store.js';
import { getLocations, saveLocations } from '../lib/office.js';
import { getCurrentCoordinates, isGeofenceEnabled, resolveLocationState, setGeofenceEnabled } from '../lib/geo.js';
import { useLocationMonitor } from '../lib/useLocationMonitor.js';
import { assertAutomaticTime } from '../lib/timeguard.js';
import { downloadAndInstallApk, getInstalledAppVersion } from '../lib/apkupdate.js';
import { isDifferentAppVersion } from '../lib/appVersion.js';
import {
  FACE_EMBEDDING_MODEL,
  MATCH_SCORE_THRESHOLD,
  averageDescriptors,
  detectFace,
  identifyBestMatch,
  loadFaceModels,
  warmupFaceModels,
} from '../lib/face.js';
import {
  NativeFaceScan,
  isVerifiedMatch,
  nativeSuccessToastTitle,
  notificationForNativeResult,
  selectNativeDescriptor,
  selectNativeImages,
  shouldUseNativeFaceScan,
} from '../lib/ts/nativeFaceScan.ts';
import { drawAttendanceStamp } from '../lib/photoStamp.js';
import { SCAN_COOLDOWN_MAX_SEC, SCAN_COOLDOWN_MIN_SEC, attendanceRequestDecision } from '../lib/scanPolicy.js';
import {
  failedValidationDetails,
  isDeletedEmployeeValidation,
  stalePendingUsernames,
} from '../lib/syncCleanup.js';

// Development: GPS/geofencing, fake GPS, dan validasi waktu otomatis
// diaktifkan lagi setelah tahap dasar scan & sinkronisasi stabil.
const ENABLE_DEVICE_GUARDS = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function pad2(value) {
  return String(value).padStart(2, '0');
}

function formatClock(ms) {
  const d = new Date(ms);
  return `${pad2(d.getHours())}.${pad2(d.getMinutes())}.${pad2(d.getSeconds())}`;
}

function formatDateLong(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`);
  return d.toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

function formatTimeColon(ts) {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function initials(name = '') {
  return (
    name
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join('') || '?'
  );
}

function loadImageFromDataUrl(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Gagal memuat gambar'));
    img.src = src;
  });
}

// Gambar crop persegi di sekitar kotak wajah dari frame native. Wajah jadi
// memenuhi kanvas sehingga deteksi lebih cepat dan tidak mudah gagal.
function buildNativeFaceCrop(img, box) {
  if (!img || !box) return null;
  const iw = Number(img.naturalWidth || img.width) || 0;
  const ih = Number(img.naturalHeight || img.height) || 0;
  const x = Number(box.x);
  const y = Number(box.y);
  const w = Number(box.width);
  const h = Number(box.height);
  if (![iw, ih, x, y, w, h].every(Number.isFinite)) return null;
  if (iw <= 0 || ih <= 0 || w < 24 || h < 24) return null;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const side = Math.max(w, h) * 1.7;
  const sx = Math.max(0, Math.min(iw - 1, cx - side / 2));
  const sy = Math.max(0, Math.min(ih - 1, cy - side / 2));
  const sw = Math.min(side, iw - sx);
  const sh = Math.min(side, ih - sy);
  if (sw < 16 || sh < 16) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 224;
  canvas.height = 224;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvas;
}

async function computeNativeDescriptor(source, inputSize) {
  try {
    const det = await detectFace(source, { inputSize, scoreThreshold: 0.35 });
    if (det?.descriptor && det.descriptor.length === 128) {
      return Array.from(det.descriptor);
    }
  } catch (err) {
    console.warn('native face detect error', err);
  }
  return null;
}

// Verifikasi identitas dari frame native hasil anti-spoofing PAD.
async function recognizeNativeImages(images, users, box) {
  await loadFaceModels();
  const validImages = selectNativeImages({ status: 'real', images });
  let firstImg = null;
  let best = null;

  for (const dataUrl of validImages) {
    let img;
    try {
      img = await loadImageFromDataUrl(dataUrl);
    } catch (err) {
      console.warn('native image decode error', err);
      continue;
    }
    if (!firstImg) firstImg = img;

    const candidates = [];
    const crop = buildNativeFaceCrop(img, box);
    if (crop) candidates.push({ source: crop, inputSize: 224 });
    candidates.push({ source: img, inputSize: 320 });

    const collected = [];
    for (const candidate of candidates) {
      const descriptor = await computeNativeDescriptor(candidate.source, candidate.inputSize);
      if (!descriptor) continue;
      collected.push(descriptor);
      const averaged = averageDescriptors(collected);
      const match = identifyBestMatch(averaged, users || []);
      if (isVerifiedMatch(match, MATCH_SCORE_THRESHOLD)) {
        return { match, descriptor: Array.from(averaged), img };
      }
      if (match && (!best || match.score > best.match.score)) {
        best = { match, descriptor: Array.from(averaged), img };
      }
    }
  }

  if (!best || !isVerifiedMatch(best.match, MATCH_SCORE_THRESHOLD)) return null;
  return best;
}

async function stampNativePhoto(dataUrl, stamp, preloadedImg = null) {
  if (!dataUrl) return '';
  try {
    const img = preloadedImg || await loadImageFromDataUrl(dataUrl);
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width || 640;
    canvas.height = img.naturalHeight || img.height || 480;
    const ctx = canvas.getContext('2d');
    if (!ctx) return dataUrl;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    drawAttendanceStamp(ctx, canvas.width, canvas.height, stamp);
    return canvas.toDataURL('image/jpeg', 0.72);
  } catch {
    return dataUrl;
  }
}

// Tunggu promise koordinat maksimal ms tanpa memblokir verifikasi identitas.
function waitAtMostMs(promise, ms) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, ms);
    Promise.resolve(promise).then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/* ---------------- Home ---------------- */
function HomePage({
  syncData,
  clockMs,
  online,
  theme,
  onToggleTheme,
  onScan,
  scanStarting,
  scanStartStep,
  locations,
  location,
  geofenceEnabled = true,
}) {
  const users = syncData.users || [];
  const withFace = users.filter((u) => (u.faceDescriptors || []).length > 0).length;
  const locationBlocked = !location?.resolved?.ok;
  const locationChecking = location?.phase === 'checking';
  const locationReason = location?.resolved?.reason || location?.error || 'Lokasi belum terdeteksi. Aktifkan GPS dan izin lokasi.';
  const locationTitle = locationChecking
    ? 'Mencari lokasi...'
    : location?.resolved?.status === 'outside'
      ? 'Di luar area'
      : location?.resolved?.status === 'weak'
        ? 'GPS lemah'
        : 'Lokasi belum terdeteksi';

  return (
    <div className="m-page home-page">
      <div className="home-head">
        <div className="who">
          <div className="home-icon">
            <Icon name="camera" size={21} />
          </div>
          <div>
            <strong>Absensi Wajah</strong>
            <span>{online ? 'Online · siap memindai' : 'Offline · periksa server'}</span>
          </div>
        </div>
        <div className="head-actions">
          <ThemeToggle compact theme={theme} onToggle={onToggleTheme} />
        </div>
      </div>

      <div className="home-summary-card">
        <div className="home-summary-left">
          <span className="lbl">Waktu server</span>
          <strong className="home-summary-clock">{formatClock(clockMs)}</strong>
          <span className="home-summary-date">{formatDateLong(todayStr())}</span>
        </div>
        <div className="home-summary-right">
          <span className={`connection-pill ${online ? 'online' : 'offline'}`}>
            <i />
            {online ? 'Online' : 'Offline'}
          </span>
          <div className="home-summary-stats">
            <div>
              <span>Pengguna</span>
              <strong>{users.length}</strong>
            </div>
            <div>
              <span>Wajah terdaftar</span>
              <strong>{withFace}</strong>
            </div>
          </div>
        </div>
      </div>

      <HomeMapCard
        locations={locations}
        position={location?.coords || null}
        locationPhase={location?.phase || 'checking'}
        geofenceEnabled={geofenceEnabled}
        theme={theme}
      />

      {locationBlocked && (
        <div className={`location-gate ${locationChecking ? 'checking' : 'blocked'}`} role="status" aria-live="polite">
          {locationChecking ? (
            <span className="spinner scan-spinner" />
          ) : (
            <Icon name="alert" size={16} />
          )}
          <div className="location-gate-info">
            <strong>{locationTitle}</strong>
            <span>{locationChecking ? 'Tunggu hingga GPS menemukan lokasi Anda.' : locationReason}</span>
          </div>
        </div>
      )}

      <div className="grow" />

      {scanStarting && (
        <div className="scan-starting" role="status" aria-live="polite" aria-busy="true">
          <span className="spinner dark" />
          <div className="scan-starting-body">
            <strong className="scan-starting-title">
              {scanStarting === 'out' ? 'Menyiapkan Absen Pulang' : 'Menyiapkan Absen Masuk'}
            </strong>
            <span className="scan-starting-step">{scanStartStep || 'Menyiapkan kamera...'}</span>
            <span className="scan-starting-bar" aria-hidden="true" />
          </div>
        </div>
      )}

      <div className="cta-wrap cta-split">
        <button
          className="btn primary big"
          onClick={() => onScan('in')}
          disabled={Boolean(scanStarting) || locationBlocked}
          aria-busy={scanStarting === 'in'}
        >
          {scanStarting === 'in' ? <span className="spinner" /> : <Icon name="check" size={19} />}
          <span>{scanStarting === 'in' ? 'Memuat...' : 'Absen Masuk'}</span>
        </button>
        <button
          className="btn primary big"
          onClick={() => onScan('out')}
          disabled={Boolean(scanStarting) || locationBlocked}
          aria-busy={scanStarting === 'out'}
        >
          {scanStarting === 'out' ? <span className="spinner" /> : <Icon name="logout" size={19} />}
          <span>{scanStarting === 'out' ? 'Memuat...' : 'Absen Pulang'}</span>
        </button>
      </div>
    </div>
  );
}

/* ---------------- Kartu progres sinkronisasi ---------------- */
function SyncCard({ kind, title, card }) {
  if (!card) return null;

  const rows = card.items.map((item) => {
    // Tanpa data baru: baris pengecekan tetap tampil sebagai loading 0/0.
    const noData = card.empty && item.key === 'check';
    const total = noData ? 0 : item.total;
    const done = noData ? 0 : item.done;
    const complete = total > 0 && done >= total;
    const finished = card.state === 'done';
    // Animasi loading berhenti begitu proses sinkronisasi selesai.
    const indeterminate = !complete && !finished;
    const pct = total ? Math.min(100, (done / total) * 100) : 0;
    return { ...item, total, done, complete, finished, indeterminate, pct };
  });

  const successDone = rows.reduce((sum, row) => sum + row.done, 0);
  const successTotal = rows.reduce((sum, row) => sum + row.total, 0);

  return (
    <div className={`sync-card ${kind}`}>
      <div className="sync-card-head">
        <strong>{title}</strong>
      </div>

      {rows.map((row) => (
        <div className="sync-item" key={row.key}>
          <div className="sync-item-row">
            <span className={`sync-item-ic${row.complete ? ' done' : row.finished ? ' muted' : ''}`}>
              {row.complete || row.finished ? <Icon name="check" size={14} /> : <span className="spinner scan-spinner" />}
            </span>
            <span className="sync-item-label">{row.label}</span>
            <span className="sync-item-count">
              {row.done}/{row.total}
            </span>
          </div>
          <div className="sync-item-bar">
            {row.indeterminate ? (
              <i className="indeterminate" />
            ) : (
              <i className={row.complete ? 'done' : ''} style={{ width: `${row.pct}%` }} />
            )}
          </div>
        </div>
      ))}

      <div className="sync-card-summary">
        <span className={card.error ? 'is-error' : ''}>
          {card.error ? 'gagal' : 'sukses'} {successDone}/{successTotal}
        </span>
        {card.error && card.errorDetail && (
          <div className="sync-card-error-detail" role="alert">{card.errorDetail}</div>
        )}
      </div>
    </div>
  );
}

/* ---------------- Pengaturan / Server ---------------- */
function ServerPage({ endpoint, serverName, syncRun, onSaveEndpoint, syncing, onSync, onUpdate, scanCooldownSec, onScanCooldownChange }) {
  const [name, setName] = useState(serverName);
  const [url, setUrl] = useState(endpoint);
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(serverName);
  const [draftUrl, setDraftUrl] = useState(endpoint);
  const [updating, setUpdating] = useState(false);
  const [updateInfo, setUpdateInfo] = useState({
    loading: true,
    installed: '',
    latest: '',
    canUpdate: false,
    error: '',
  });
  const [banner, setBanner] = useState(false);
  const bannerTimer = useRef(null);

  useEffect(() => setName(serverName), [serverName]);
  useEffect(() => setUrl(endpoint), [endpoint]);

  useEffect(() => {
    let active = true;
    (async () => {
      setUpdateInfo((prev) => ({ ...prev, loading: true, error: '' }));
      const local = await getInstalledAppVersion();
      try {
        const info = await api.appVersion(endpoint);
        if (!active) return;
        const latest = String(info?.latest || '').trim();
        const canUpdate = Boolean(info?.url && isDifferentAppVersion(local.version, latest));
        setUpdateInfo({
          loading: false,
          installed: String(local.version || ''),
          latest,
          canUpdate,
          error: info?.url ? '' : 'Belum ada berkas aplikasi di server.',
        });
      } catch (err) {
        if (!active) return;
        setUpdateInfo({
          loading: false,
          installed: String(local.version || ''),
          latest: '',
          canUpdate: false,
          error: err?.message || 'Gagal memeriksa versi server.',
        });
      }
    })();
    return () => {
      active = false;
    };
  }, [endpoint]);
  useEffect(() => () => {
    if (bannerTimer.current) clearTimeout(bannerTimer.current);
  }, []);

  function openEditor() {
    setDraftName(name);
    setDraftUrl(url);
    setBanner(false);
    setEditing(true);
  }

  function saveServer() {
    const nextName = draftName.trim() || 'Intranet Kantor (LAN)';
    const nextUrl = normalizeEndpoint(draftUrl);
    setName(nextName);
    setUrl(nextUrl);
    onSaveEndpoint(nextUrl, nextName);
    setEditing(false);
    setBanner(true);
  }

  async function applyUpdate() {
    if (updating || !updateInfo.canUpdate) return;
    setUpdating(true);
    const startedAt = Date.now();
    try {
      await onUpdate();
    } finally {
      const remaining = 600 - (Date.now() - startedAt);
      if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
      setUpdating(false);
    }
  }

  return (
    <div className="m-page server-page">
      {editing && (
        <div className="card edit-server-panel">
          <div className="edit-server-head">
            <strong>Edit Server</strong>
            <button type="button" className="edit-server-close" onClick={() => setEditing(false)} aria-label="Tutup form edit">
              <Icon name="x" size={16} />
            </button>
          </div>
          <label className="edit-field-label" htmlFor="edit-server-name">Nama Server</label>
          <input
            id="edit-server-name"
            className="edit-input"
            type="text"
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            placeholder="Intranet Kantor (LAN)"
            spellCheck="false"
          />
          <label className="edit-field-label" htmlFor="edit-server-url">URL Endpoint</label>
          <input
            id="edit-server-url"
            className="edit-input"
            type="text"
            value={draftUrl}
            onChange={(e) => setDraftUrl(e.target.value)}
            placeholder="https://192.168.1.123:8443/api"
            spellCheck="false"
            autoComplete="off"
            autoCapitalize="none"
          />
          <button type="button" className="btn primary edit-save" onClick={saveServer}>
            ✓ Simpan Server
          </button>
        </div>
      )}

      <div className="card server-card">
        <div className="server-card-head">
          <div>
            <h2 className="h2">Pengaturan</h2>
            <p className="sub">Server intranet yang dipakai aplikasi.</p>
          </div>
          <button type="button" className="edit-server-btn" onClick={openEditor} aria-label="Edit server" title="Edit server">
            <Icon name="edit" size={15} />
          </button>
        </div>

        <div className="endpoint">
          <div className="endpoint-ic">
            <Icon name="server" size={19} />
          </div>
          <div className="endpoint-body">
            <div className="endpoint-title">
              <strong>{name}</strong>
              <span className="pill info-pill tiny-pill">Aktif</span>
            </div>
            <span className="endpoint-url">{url}</span>
            <span className="endpoint-desc">Server utama. Bisa diganti nama &amp; URL-nya.</span>
          </div>
        </div>

      </div>

      <div className="card server-card scan-delay-card">
        <div className="scan-delay-info">
          <h2 className="h2 scan-delay-title">Jeda Waktu Tiap Scan</h2>
          <p className="scan-delay-sub">Jeda sebelum scan berikutnya</p>
        </div>
        <div className="scan-delay-stepper" role="group" aria-label="Jeda waktu tiap scan">
          <button
            type="button"
            className="scan-delay-step-btn"
            onClick={() => onScanCooldownChange(Math.max(SCAN_COOLDOWN_MIN_SEC, scanCooldownSec - 1))}
            disabled={scanCooldownSec <= SCAN_COOLDOWN_MIN_SEC}
            aria-label="Kurangi jeda scan"
          >
            -
          </button>
          <span className="scan-delay-value" aria-live="polite">{scanCooldownSec} dtk</span>
          <button
            type="button"
            className="scan-delay-step-btn"
            onClick={() => onScanCooldownChange(Math.min(SCAN_COOLDOWN_MAX_SEC, scanCooldownSec + 1))}
            disabled={scanCooldownSec >= SCAN_COOLDOWN_MAX_SEC}
            aria-label="Tambah jeda scan"
          >
            +
          </button>
        </div>
      </div>

      {banner && (
        <div className="server-banner" role="status">
          <Icon name="check" size={15} />
          Server tersimpan &amp; diterapkan
        </div>
      )}

      <div className="server-actions server-actions-dual">
        <button
          type="button"
          className="btn ghost sm-btn"
          onClick={onSync}
          disabled={syncing}
          aria-busy={syncing}
        >
          {syncing ? <span className="spinner dark" /> : <Icon name="cloud" size={16} />}
          <span>{syncing ? 'Menyinkronkan...' : 'Sinkronisasi'}</span>
        </button>
        <button
          type="button"
          className="btn ghost sm-btn"
          onClick={applyUpdate}
          disabled={updating || updateInfo.loading || !updateInfo.canUpdate}
          aria-busy={updating}
          title={
            updateInfo.canUpdate
              ? `Perbarui ke versi ${updateInfo.latest}`
              : 'Aplikasi sudah versi terbaru'
          }
        >
          {updating ? <span className="spinner dark" /> : <Icon name="download" size={14} />}
          <span>{updating ? 'Memproses...' : 'Update'}</span>
        </button>
      </div>

      <div className={`update-version-hint${updateInfo.canUpdate ? ' available' : ''}${updateInfo.error ? ' error' : ''}`} role="status">
        {updateInfo.loading
          ? 'Memeriksa versi aplikasi...'
          : updateInfo.error
            ? `Gagal memeriksa versi: ${updateInfo.error}`
            : updateInfo.canUpdate
              ? `Pembaruan tersedia: versi terpasang ${updateInfo.installed || '-'}, server ${updateInfo.latest}`
              : `Versi terpasang ${updateInfo.installed || '-'} sudah terbaru${updateInfo.latest ? ` (${updateInfo.latest})` : ''}`}
      </div>

      {syncRun && (
        <>
          <SyncCard kind="upload" title="Upload Data Presensi" card={syncRun.upload} />
          <SyncCard kind="download" title="Download Data Admin" card={syncRun.download} />
        </>
      )}
    </div>
  );
}

/* ---------------- History ---------------- */
const HISTORY_FILTERS = [
  ['all', 'Semua'],
  ['in', 'Masuk'],
  ['out', 'Pulang'],
];

function HistoryPage({ records, users }) {
  const [activeTab, setActiveTab] = useState('activity');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [recapDate, setRecapDate] = useState(() => todayStr());
  const [division, setDivision] = useState('all');
  const [kemandoran, setKemandoran] = useState('all');
  const [expandedMandor, setExpandedMandor] = useState(null);

  const logs = useMemo(
    () => [...(records || [])].sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp))),
    [records]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return logs.filter((rec) => {
      if (filter !== 'all' && rec.type !== filter) return false;
      if (!q) return true;
      const who = rec.name || rec.username || '';
      return who.toLowerCase().includes(q);
    });
  }, [logs, query, filter]);

  const groups = useMemo(() => {
    const result = [];
    for (const rec of filtered) {
      let group = result[result.length - 1];
      if (!group || group.date !== rec.date) {
        group = { date: rec.date, items: [] };
        result.push(group);
      }
      group.items.push(rec);
    }
    return result;
  }, [filtered]);

  const employeeList = useMemo(() => {
    const seen = new Set();
    const list = [];
    for (const raw of Array.isArray(users) ? users : []) {
      if (!raw) continue;
      const username = String(raw.username || raw.name || '').trim();
      const key = username.toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      list.push({
        username,
        name: String(raw.name || raw.username || 'Tanpa nama'),
        nip: String(raw.nip || ''),
        division: String(raw.department || '').trim() || 'Tanpa Divisi',
        kemandoran: String(raw.kemandoran || '').trim() || 'Tanpa Kemandoran',
      });
    }
    return list;
  }, [users]);

  // Fallback aman bila data users belum tersinkron: pakai nama dari riwayat lokal.
  const fallbackEmployees = useMemo(() => {
    const map = new Map();
    for (const rec of records || []) {
      if (!rec) continue;
      const username = String(rec.username || rec.name || '').trim();
      const key = username.toLowerCase();
      if (!key || map.has(key)) continue;
      map.set(key, {
        username,
        name: rec.name || rec.username || 'Tanpa nama',
        nip: '',
        division: 'Tanpa Divisi',
        kemandoran: 'Tanpa Kemandoran',
      });
    }
    return [...map.values()];
  }, [records]);

  const recapEmployees = employeeList.length ? employeeList : fallbackEmployees;

  const attendanceByUser = useMemo(() => {
    const map = new Map();
    for (const rec of records || []) {
      if (!rec || rec.date !== recapDate) continue;
      const username = String(rec.username || rec.name || '').trim();
      const key = username.toLowerCase();
      if (!key) continue;
      const entry = map.get(key) || { inTime: '', outTime: '', latest: '' };
      const ts = String(rec.timestamp || '');
      if (rec.type === 'in' && (!entry.inTime || ts < entry.inTime)) entry.inTime = ts;
      if (rec.type === 'out' && (!entry.outTime || ts > entry.outTime)) entry.outTime = ts;
      if (!entry.latest || ts > entry.latest) entry.latest = ts;
      map.set(key, entry);
    }
    return map;
  }, [records, recapDate]);

  const divisionOptions = useMemo(
    () => Array.from(new Set(recapEmployees.map((e) => e.division))).sort((a, b) => a.localeCompare(b, 'id')),
    [recapEmployees]
  );

  const mandorOptions = useMemo(
    () => Array.from(new Set(recapEmployees.map((e) => e.kemandoran))).sort((a, b) => a.localeCompare(b, 'id')),
    [recapEmployees]
  );

  useEffect(() => {
    if (division !== 'all' && !divisionOptions.includes(division)) setDivision('all');
  }, [division, divisionOptions]);

  useEffect(() => {
    if (kemandoran !== 'all' && !mandorOptions.includes(kemandoran)) setKemandoran('all');
  }, [kemandoran, mandorOptions]);

  useEffect(() => {
    setExpandedMandor(null);
  }, [recapDate, division, kemandoran]);

  const recapFiltered = useMemo(
    () => recapEmployees.filter((emp) => {
      if (division !== 'all' && emp.division !== division) return false;
      if (kemandoran !== 'all' && emp.kemandoran !== kemandoran) return false;
      return true;
    }),
    [recapEmployees, division, kemandoran]
  );

  const recapPresent = recapFiltered.filter((emp) => attendanceByUser.has(emp.username.toLowerCase())).length;
  const recapTotal = recapFiltered.length;
  const recapPercent = recapTotal ? Math.round((recapPresent / recapTotal) * 100) : 0;
  const recapScope = `${division === 'all' ? 'Semua Divisi' : division}${kemandoran !== 'all' ? ` · ${kemandoran}` : ''}`;

  const mandorGroups = useMemo(() => {
    const map = new Map();
    for (const emp of recapFiltered) {
      const group = map.get(emp.kemandoran) || { name: emp.kemandoran, employees: [] };
      group.employees.push(emp);
      map.set(emp.kemandoran, group);
    }
    return [...map.values()]
      .map((group) => {
        const present = group.employees.filter((emp) => attendanceByUser.has(emp.username.toLowerCase())).length;
        const total = group.employees.length;
        return { ...group, present, total, percent: total ? Math.round((present / total) * 100) : 0 };
      })
      .sort((a, b) => b.percent - a.percent || a.name.localeCompare(b.name, 'id'));
  }, [recapFiltered, attendanceByUser]);

  function detailStatus(emp) {
    const rec = attendanceByUser.get(emp.username.toLowerCase());
    if (!rec) return { present: false, text: 'Belum hadir' };
    const parts = [];
    if (rec.inTime) parts.push(`Masuk ${formatTimeColon(rec.inTime)}`);
    if (rec.outTime) parts.push(`Pulang ${formatTimeColon(rec.outTime)}`);
    return { present: true, text: parts.join(' · ') || 'Hadir' };
  }

  return (
    <div className="m-page history-page">
      <div className="history-head">
        <h2 className="h2">Riwayat</h2>
        {activeTab === 'activity' && <span className="history-count">{logs.length} catatan</span>}
      </div>

      <div className="history-tabs" role="tablist" aria-label="Tampilan riwayat">
        {[['activity', 'Aktivitas'], ['recap', 'Rekap']].map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={activeTab === key}
            className={`history-tab${activeTab === key ? ' active' : ''}`}
            onClick={() => setActiveTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {activeTab === 'activity' && (
        <>
          <label className="history-search">
            <Icon name="search" size={15} />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Cari nama pengguna..."
              aria-label="Cari nama pengguna"
            />
          </label>

          <div className="history-filters" role="tablist" aria-label="Filter aktivitas">
            {HISTORY_FILTERS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={filter === key}
                className={`filter-pill${filter === key ? ' active' : ''}`}
                onClick={() => setFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {filtered.length === 0 ? (
            <div className="card empty-card">
              <Icon name="history" size={26} />
              <strong>{logs.length === 0 ? 'Belum ada riwayat absensi' : 'Tidak ada catatan yang cocok'}</strong>
              <span>
                {logs.length === 0
                  ? 'Scan wajah dari halaman Beranda untuk mulai mencatat kehadiran.'
                  : 'Ubah kata kunci pencarian atau filter status.'}
              </span>
            </div>
          ) : (
            <div className="history-groups">
              {groups.map((group) => (
                <section className="history-group" key={group.date}>
                  <h3 className="history-date-head">{formatDateLong(group.date)}</h3>
                  <div className="history-list">
                    {group.items.map((rec) => {
                      const isIn = rec.type === 'in';
                      const who = rec.name || rec.username || 'Tanpa nama';
                      return (
                        <div className="history-item" key={rec.id}>
                          <span className={`history-av ${isIn ? 'in' : 'out'}`}>{initials(who)}</span>
                          <div className="history-info">
                            <strong>{who}</strong>
                            <span>{isIn ? 'Absen Masuk' : 'Absen Pulang'}</span>
                          </div>
                          <span className="history-time">{formatTimeColon(rec.timestamp)}</span>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </>
      )}

      {activeTab === 'recap' && (
        <div className="recap-panel">
          <div className="recap-filters">
            <label className="recap-field recap-field-date">
              <span>Tanggal</span>
              <input
                type="date"
                value={recapDate}
                onChange={(e) => setRecapDate(e.target.value || todayStr())}
                aria-label="Tanggal rekap"
              />
            </label>
            <label className="recap-field">
              <span>Divisi</span>
              <select value={division} onChange={(e) => { setDivision(e.target.value); setKemandoran('all'); }} aria-label="Filter divisi">
                <option value="all">Semua Divisi</option>
                {divisionOptions.map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </label>
            <label className="recap-field">
              <span>Kemandoran</span>
              <select value={kemandoran} onChange={(e) => setKemandoran(e.target.value)} aria-label="Filter kemandoran">
                <option value="all">Semua Kemandoran</option>
                {mandorOptions.map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </label>
          </div>

          <div className="recap-summary card">
            <div className="recap-summary-head">
              <div>
                <span className="recap-summary-label">{formatDateLong(recapDate)} · {recapScope}</span>
                <strong className="recap-big">{recapPresent} / {recapTotal} <span>Hadir</span></strong>
              </div>
              <span className="recap-badge">{recapPercent}%</span>
            </div>
            <div className="recap-summary-progress" aria-hidden="true">
              <span style={{ width: `${recapPercent}%` }} />
            </div>
          </div>

          {mandorGroups.length === 0 ? (
            <div className="card empty-card">
              <Icon name="users" size={26} />
              <strong>Belum ada data karyawan</strong>
              <span>Data divisi dan kemandoran akan muncul setelah sinkronisasi data admin.</span>
            </div>
          ) : (
            <div className="recap-list">
              {mandorGroups.map((group) => {
                const open = expandedMandor === group.name;
                return (
                  <div className={`recap-card${open ? ' is-open' : ''}`} key={group.name}>
                    <button
                      type="button"
                      className="recap-card-btn"
                      onClick={() => setExpandedMandor(open ? null : group.name)}
                      aria-expanded={open}
                    >
                      <div className="recap-card-info">
                        <strong>{group.name}</strong>
                        <span>Hadir: {group.present} / {group.total}</span>
                      </div>
                      <div className="recap-card-right">
                        <span className="recap-badge">{group.percent}%</span>
                        <span className="recap-chevron" aria-hidden="true">{open ? '⌄' : '›'}</span>
                      </div>
                      <div className="recap-progress" aria-hidden="true">
                        <span style={{ width: `${group.percent}%` }} />
                      </div>
                    </button>
                    {open && (
                      <div className="recap-detail">
                        {group.employees.map((emp) => {
                          const status = detailStatus(emp);
                          return (
                            <div className="recap-detail-item" key={emp.username}>
                              <span className={`recap-dot${status.present ? ' present' : ''}`} />
                              <div className="recap-detail-info">
                                <strong>{emp.name}</strong>
                                <span>{emp.nip ? `NIP ${emp.nip}` : `@${emp.username}`}</span>
                              </div>
                              <span className={`recap-status${status.present ? ' present' : ''}`}>{status.text}</span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------------- Tabbar ---------------- */
function TabBar({ page, onNavigate }) {
  const items = [
    { key: 'home', label: 'Beranda', icon: 'home' },
    { key: 'history', label: 'Riwayat', icon: 'history' },
    { key: 'server', label: 'Setting', icon: 'settings' },
  ];
  return (
    <nav className="tabbar">
      {items.map((item) => (
        <button
          key={item.key}
          className={`navitem ${page === item.key ? 'active' : ''}`}
          onClick={() => onNavigate(item.key)}
        >
          <span className="nav-ic-wrap">
            <Icon name={item.icon} size={18} />
          </span>
          <span>{item.label}</span>
        </button>
      ))}
    </nav>
  );
}

/* ---------------- Main ---------------- */
export default function MobileApp() {
  const [page, setPage] = useState('home');
  const [syncData, setSyncDataState] = useState(getSyncData);
  const [endpoint, setEndpointState] = useState(getEndpoint);
  const [serverName, setServerNameState] = useState(getServerName);
  const [records, setRecords] = useState(getAttendance);
  const [now, setNow] = useState(Date.now());
  const [syncing, setSyncing] = useState(false);
  const [syncRun, setSyncRun] = useState(null);
  const [online, setOnline] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [scanMode, setScanMode] = useState('in');
  const [scanStarting, setScanStarting] = useState(null);
  const [scanStartStep, setScanStartStep] = useState('');
  const [scanGuardReady, setScanGuardReady] = useState(true);
  const [scanCooldownSec, setScanCooldownSecState] = useState(getScanCooldownSec);
  const [securityIssue, setSecurityIssue] = useState(null);
  const [geofence, setGeofence] = useState(null);
  const [locations, setLocationsState] = useState(() => getLocations());
  const [geofenceEnabled, setGeofenceEnabledState] = useState(() => isGeofenceEnabled());
  const locationMonitor = useLocationMonitor({ locations, geofenceEnabled });
  const [toast, setToast] = useState(null);
  const [theme, setTheme] = useState(getTheme);
  const toastTimer = useRef(null);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  // Web/dev memuat+memanskan model TFJS di awal. Di APK native verifikasi
  // memakai ONNX Runtime native sehingga model TFJS tidak perlu dimuat.
  useEffect(() => {
    if (!shouldUseNativeFaceScan(Capacitor)) {
      warmupFaceModels().catch(() => {});
    }
  }, []);

  // Pantau fake GPS dan waktu manual terus-menerus, termasuk saat kembali dari Pengaturan.
  useEffect(() => {
    let active = true;
    async function checkGuard() {
      const issue = await checkSecurityIssue();
      if (active) setSecurityIssue((prev) => (prev === issue ? prev : issue));
    }
    checkGuard();
    requestLocationPermission().then(() => checkGuard()).catch(() => {});
    const poll = setInterval(checkGuard, 1000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') checkGuard();
    };
    const onFocus = () => checkGuard();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  useEffect(() => {
    if (!securityIssue) return;
    setScanOpen(false);
    setPage('home');
  }, [securityIssue]);

  function toggleTheme() {
    setTheme(saveTheme(theme === 'dark' ? 'light' : 'dark'));
  }

  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(clock);
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  useEffect(() => {
    let active = true;
    async function checkConnection() {
      try {
        await api.health(endpoint);
        if (active) setOnline(true);
      } catch {
        if (active) setOnline(false);
      }
    }
    checkConnection();
    const poll = setInterval(checkConnection, 15000);
    return () => {
      active = false;
      clearInterval(poll);
    };
  }, [endpoint]);

  async function refreshDataFromServer() {
    try {
      const res = await api.sync(endpoint);
      const users = Array.isArray(res.users) ? res.users : [];
      if (Array.isArray(res.locations)) {
        saveLocations(res.locations);
        setLocationsState(res.locations);
      }
      if (typeof res.settings?.geofenceEnabled === 'boolean') {
        setGeofenceEnabled(res.settings.geofenceEnabled);
        setGeofenceEnabledState(res.settings.geofenceEnabled);
      }
      const data = setSyncData(res.serverTime, users);
      setSyncDataState(data);
      return data;
    } catch {
      return null;
    }
  }

  // Setelah aplikasi dibuka/di-update atau koneksi ke server tersedia,
  // segarkan data karyawan & wajah dari tabel server terbaru.
  useEffect(() => {
    if (!online) return;
    let active = true;
    refreshDataFromServer().then((data) => {
      if (!active || !data) return;
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online, endpoint]);

  // Segarkan data karyawan & wajah dari server saat app kembali aktif
  // agar template enrollment terbaru dari admin langsung dipakai.
  useEffect(() => {
    if (!online) return undefined;
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        refreshDataFromServer().catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online, endpoint]);

  function notify(msg, kind = 'info') {
    setToast({ msg, kind });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), kind === 'error' ? 4200 : 2800);
  }

  async function handleSync() {
    if (syncing) return;
    setSyncing(true);

    let pending = records.filter((r) => r.pending);
    const pendingPhotos = pending.filter((r) => r.photo).length;
    const localUsers = syncData.users || [];

    const run = {
      upload: {
        state: pending.length ? 'running' : 'checking',
        items: pending.length
          ? [
              { key: 'logs', label: `${pending.length} log absen`, total: pending.length, done: 0 },
              ...(pendingPhotos
                ? [{ key: 'photos', label: `${pendingPhotos} foto verifikasi`, total: pendingPhotos, done: 0 }]
                : []),
            ]
          : [{ key: 'check', label: 'Memeriksa antrean presensi...', total: 1, done: 0 }],
        empty: false,
        emptyTitle: 'Tidak Ada Antrean Upload',
        emptyDesc: 'Semua data presensi di perangkat sudah terkirim ke server.',
        checkedAt: null,
        error: false,
      },
      download: {
        state: 'checking',
        items: [{ key: 'check', label: 'Memeriksa pembaruan server...', total: 1, done: 0 }],
        empty: false,
        emptyTitle: 'Data Admin Sudah Terbaru',
        emptyDesc: 'Data karyawan dan wajah di perangkat sudah sama dengan server.',
        checkedAt: null,
        error: false,
      },
    };
    const publish = () => setSyncRun(JSON.parse(JSON.stringify(run)));

    publish();

    // Durasi minimum agar animasi pengecekan tetap terlihat walau request cepat.
    const minCheck = sleep(850);

    // Satu request sync dipakai bersama upload (pembersihan pegawai terhapus)
    // dan download (pembaruan data admin).
    const syncPromise = api.sync(endpoint).then(
      (res) => ({ ok: true, res }),
      (err) => ({ ok: false, err }),
    );
    const deletedUsernames = new Set();

    const buildUploadItems = (list) => {
      const photos = list.filter((r) => r.photo).length;
      return [
        { key: 'logs', label: `${list.length} log absen`, total: list.length, done: 0 },
        ...(photos ? [{ key: 'photos', label: `${photos} foto verifikasi`, total: photos, done: 0 }] : []),
      ];
    };

    const advanceUploadDone = (rec) => {
      const logs = run.upload.items.find((item) => item.key === 'logs');
      if (logs) logs.done += 1;
      if (rec.photo) {
        const photos = run.upload.items.find((item) => item.key === 'photos');
        if (photos) photos.done += 1;
      }
    };

    const purgePending = (usernames) => {
      const names = new Set(
        Array.from(usernames || [])
          .map((value) => String(value || '').trim().toLowerCase())
          .filter(Boolean),
      );
      if (!names.size) return 0;
      const before = pending.length;
      pending = pending.filter((r) => !names.has(String(r.username || '').trim().toLowerCase()));
      const removed = before - pending.length;
      if (removed > 0) {
        setRecords((prev) => {
          const next = prev.filter(
            (r) => !(r.pending && names.has(String(r.username || '').trim().toLowerCase())),
          );
          if (next.length !== prev.length) saveAttendance(next);
          return next;
        });
      }
      return removed;
    };

    const dropLocalUsers = (usernames) => {
      const names = new Set(
        Array.from(usernames || [])
          .map((value) => String(value || '').trim().toLowerCase())
          .filter(Boolean),
      );
      if (!names.size) return;
      setSyncDataState((prev) => {
        const base = prev || syncData;
        const users = (base.users || []).filter(
          (u) => !names.has(String(u?.username || '').trim().toLowerCase()),
        );
        if (users.length === (base.users || []).length) return base;
        return setSyncData(base.serverTime, users);
      });
    };

    const uploadTask = (async () => {
      // Sinkronkan dulu daftar pegawai server: hapus antrean milik pegawai
      // yang sudah dihapus di admin dashboard sebelum upload.
      const syncOutcome = await syncPromise;
      if (syncOutcome.ok) {
        const serverUsers = Array.isArray(syncOutcome.res.users) ? syncOutcome.res.users : [];
        const staleNames = stalePendingUsernames(pending, serverUsers);
        if (staleNames.size) {
          const removed = purgePending(staleNames);
          if (removed > 0) {
            run.upload.items = pending.length
              ? buildUploadItems(pending)
              : [{ key: 'check', label: 'Data pegawai terhapus dibersihkan', total: 1, done: 1 }];
            publish();
          }
        }
      }
      if (!pending.length) {
        await minCheck;
        run.upload.items = [{ key: 'check', label: 'Memeriksa antrean presensi...', total: 1, done: 1 }];
        publish();
        await sleep(320);
        run.upload.empty = true;
        run.upload.state = 'done';
        run.upload.checkedAt = new Date().toISOString();
        publish();
        return;
      }
      for (const rec of pending) {
        const recUsername = String(rec.username || '').trim().toLowerCase();
        if (deletedUsernames.has(recUsername)) {
          advanceUploadDone(rec);
          continue;
        }
        try {
          await api.postAttendance(endpoint, {
            username: rec.username,
            type: rec.type,
            date: rec.date,
            timestamp: rec.timestamp,
            matchScore: rec.matchScore,
            photo: rec.photo || '',
            descriptor: rec.descriptor || [],
            embeddingModel: rec.embeddingModel || '',
            evidence: rec.evidence || [],
            eventUuid: rec.eventUuid || rec.id,
            device: serverName || '',
            lat: rec.lat,
            lng: rec.lng,
            accuracy: rec.accuracy,
            geofence: rec.geofence || '',
            locationId: rec.locationId || '',
          });
          advanceUploadDone(rec);
          setRecords((prev) => {
            const next = prev.map((r) =>
              r.id === rec.id
                ? { ...r, pending: false, photo: '', descriptor: [], evidence: [] }
                : r,
            );
            saveAttendance(next);
            return next;
          });
        } catch (err) {
          if (isDeletedEmployeeValidation(err?.validations)) {
            // Pegawai sudah dihapus di admin dashboard (mis. dihapus setelah
            // data tersinkron): hapus antrean & data pegawainya dari mobile.
            deletedUsernames.add(recUsername);
            purgePending([recUsername]);
            dropLocalUsers([recUsername]);
            advanceUploadDone(rec);
            run.upload.checkedAt = new Date().toISOString();
            publish();
            continue;
          }
          // Tetap tampilkan alasan penolakan server agar tidak terkesan sukses.
          const failedDetails = failedValidationDetails(err?.validations);
          run.upload.error = true;
          run.upload.errorDetail = failedDetails.length ? failedDetails.join('; ') : (err?.message || 'Upload gagal');
          run.upload.checkedAt = new Date().toISOString();
        }
        publish();
      }
      run.upload.state = 'done';
      run.upload.checkedAt = new Date().toISOString();
      publish();
      if (run.upload.error) {
        notify(`Upload absensi gagal: ${run.upload.errorDetail || 'Server menolak data'}`, 'error');
      }
    })();

    const downloadTask = (async () => {
      try {
        const syncOutcome = await syncPromise;
        if (!syncOutcome.ok) throw syncOutcome.err;
        const res = syncOutcome.res;
        const users = (Array.isArray(res.users) ? res.users : []).filter(
          (u) => !deletedUsernames.has(String(u?.username || '').trim().toLowerCase()),
        );
        const faces = users.filter((u) => (u.faceDescriptors || []).length > 0).length;
        const sameData = JSON.stringify(users) === JSON.stringify(localUsers);
        if (Array.isArray(res.locations)) saveLocations(res.locations);
        if (typeof res.settings?.geofenceEnabled === 'boolean') {
          setGeofenceEnabled(res.settings.geofenceEnabled);
          setGeofenceEnabledState(res.settings.geofenceEnabled);
        }

        await minCheck;

        if (sameData) {
          const data = setSyncData(res.serverTime, users);
          setSyncDataState(data);
          run.download.items = [{ key: 'check', label: 'Memeriksa pembaruan server...', total: 1, done: 1 }];
          publish();
          await sleep(320);
          run.download.empty = true;
          run.download.state = 'done';
          run.download.checkedAt = new Date().toISOString();
          publish();
          return;
        }

        run.download.items = [
          { key: 'users', label: `${users.length} data karyawan`, total: users.length, done: 0 },
          ...(faces ? [{ key: 'faces', label: `${faces} wajah terdaftar`, total: faces, done: 0 }] : []),
        ];
        publish();

        // Angka pecahan mengikuti jumlah data riil yang diterima dari server.
        const steps = 24;
        for (let step = 1; step <= steps; step += 1) {
          for (const item of run.download.items) {
            item.done = Math.min(item.total, Math.round((item.total * step) / steps));
          }
          publish();
          await sleep(900 / steps);
        }

        const data = setSyncData(res.serverTime, users);
        setSyncDataState(data);

        run.download.state = 'done';
        run.download.checkedAt = new Date().toISOString();
        publish();
      } catch (err) {
        run.download.state = 'done';
        run.download.error = true;
        run.download.checkedAt = new Date().toISOString();
        publish();
        notify(`Sinkronisasi gagal: ${err.message}`, 'error');
      }
    })();

    try {
      await Promise.all([uploadTask, downloadTask]);
    } finally {
      setSyncing(false);
    }
  }

  async function handleUpdate() {
    try {
      const info = await api.appVersion(endpoint);
      if (!info?.url) throw new Error('Belum ada berkas aplikasi di server.');
      const installed = await getInstalledAppVersion();
      if (!isDifferentAppVersion(installed.version, info.latest)) {
        notify('Aplikasi sudah memakai versi terbaru.', 'info');
        return;
      }
      const base = endpoint.replace(/\/api\/?$/, '');
      const res = await downloadAndInstallApk(`${base}${info.url}`);
      notify(
        res.native
          ? `APK ${info.latest} terunduh. Izinkan pemasangan saat dialog Android muncul.`
          : `Membuka unduhan aplikasi versi ${info.latest}...`,
        'success'
      );
    } catch (err) {
      notify(`Gagal memeriksa update: ${err.message}`, 'error');
    }
  }

  function handleSaveEndpoint(url, name) {
    const normalized = normalizeEndpoint(url);
    persistEndpoint(normalized);
    setEndpointState(normalized);
    const savedName = persistServerName(name);
    setServerNameState(savedName);
  }

  function handleNavigate(key) {
    if (securityIssue) {
      setPage('home');
      return;
    }
    setPage(key);
  }

  async function runNativeScan(type, geofenceResult) {
    let listenerHandle = null;
    let closed = false;
    const users = syncData.users || [];
    // Ambil GPS paralel sejak layar scan dibuka agar tidak menahan
    // "Memverifikasi identitas..." saat wajah sudah terverifikasi.
    const coordsPromise = getCurrentCoordinates({ timeoutMs: 5000, maximumAgeMs: 0 })
      .then((coords) => (coords ? { ...coords, timestamp: Date.now() } : null))
      .catch(() => null);

    // Hasil capture native diproses di JS lalu dikirim balik ke Activity
    // untuk ditampilkan sebagai popup sukses/gagal di layar scan yang sama.
    const handleNativeAttempt = async (result) => {
      if (closed) return;
      let decision;
      if (result?.status === 'real') {
        const images = selectNativeImages(result);
        const nativeDescriptor = selectNativeDescriptor(result);
        let prepared = null;
        if (nativeDescriptor) {
          // Verifikasi native (ONNX/ORT) sudah menghitung descriptor 128-d:
          // tidak perlu inferensi TFJS di WebView (cepat & stabil < 2 detik).
          const match = identifyBestMatch(nativeDescriptor, users || []);
          if (isVerifiedMatch(match, MATCH_SCORE_THRESHOLD)) {
            prepared = { match, descriptor: nativeDescriptor, img: null };
          }
        } else if (images.length) {
          // Fallback kompatibilitas bila model native tidak tersedia.
          try {
            prepared = await recognizeNativeImages(images, users, result?.box || null);
          } catch (err) {
            console.warn('native face verify error', err);
          }
        }
        if (!prepared) {
          decision = {
            status: 'error',
            kind: 'unknown',
            title: 'Wajah tidak dikenal.',
            subtitle: '',
          };
        } else {
          const { match, descriptor } = prepared;
          const now = new Date();
          const date = todayStr(now);
          // Tipe mengikuti tombol yang ditekan: sudah absen pagi -> notifikasi
          // nama + jam absen pagi, tidak dicatat sebagai absen pulang.
          const attState = getDailyState(match.username, getAttendance(), date);
          const attDecision = attendanceRequestDecision({ requestedType: type, state: attState, name: match.name });
          if (!attDecision.ok) {
            decision = {
              status: 'error',
              kind: attDecision.kind,
              title: attDecision.title,
              toastTitle: attDecision.toastTitle || attDecision.title,
              subtitle: attDecision.subtitle,
            };
          } else {
          const resolvedCoords = await waitAtMostMs(coordsPromise, 700);
          const fallbackGeofence = geofenceResult || geofence || null;
          const candidateCoords = resolvedCoords
            ? resolvedCoords
            : fallbackGeofence && Number.isFinite(Number(fallbackGeofence.lat)) && Number.isFinite(Number(fallbackGeofence.lng))
              ? {
                  lat: Number(fallbackGeofence.lat),
                  lng: Number(fallbackGeofence.lng),
                  accuracy: fallbackGeofence.accuracy ?? null,
                  timestamp: fallbackGeofence.timestamp || Date.now(),
                }
              : null;
          const locationCheck = resolveLocationState({ coords: candidateCoords, locations, geofenceEnabled });
          if (!locationCheck.ok) {
            const outside = locationCheck.status === 'outside';
            decision = {
              status: 'error',
              kind: 'location',
              title: outside ? 'Di luar area' : 'Lokasi belum terdeteksi',
              toastTitle: outside ? 'Di luar area' : 'Lokasi belum terdeteksi',
              subtitle: locationCheck.reason || '',
            };
          } else {
          const mode = attDecision.type;
          const currentGeofence = {
            lat: locationCheck.lat,
            lng: locationCheck.lng,
            accuracy: locationCheck.accuracy,
            locationId: locationCheck.locationId || '',
            locationName: locationCheck.locationName || '',
          };
          const recordId = `${now.getTime()}-${match.username}-${mode}`;
          const photo = await stampNativePhoto(images[0], {
            timestamp: now,
            lat: currentGeofence?.lat ?? null,
            lng: currentGeofence?.lng ?? null,
            accuracy: currentGeofence?.accuracy ?? null,
          }, prepared.img);
          const record = {
            id: recordId,
            eventUuid: recordId,
            username: match.username,
            name: match.name,
            type: mode,
            date,
            timestamp: now.toISOString(),
            matchScore: match.score,
            distance: Number(match.distance.toFixed(3)),
            photo: photo || images[0] || '',
            descriptor: Array.isArray(descriptor) ? descriptor.map(Number) : [],
            embeddingModel: FACE_EMBEDDING_MODEL,
            evidence: [],
            lat: currentGeofence?.lat ?? null,
            lng: currentGeofence?.lng ?? null,
            accuracy: currentGeofence?.accuracy ?? null,
            geofence: currentGeofence?.locationName || '',
            locationId: currentGeofence?.locationId || '',
            pending: true,
          };
          try {
            await handleRecorded(record);
          } catch {
            // data lokal tetap disimpan oleh handleRecorded
          }
          decision = {
            status: 'success',
            title: 'Berhasil',
            subtitle: '',
            toastTitle: nativeSuccessToastTitle(match.name, mode),
            toastSubtitle: 'Berhasil',
            user: {
              name: match.name || '',
              nip: match.nip || '',
              department: match.department || '',
              kemandoran: match.kemandoran || '',
              position: match.position || '',
            },
          };
          }
          }
        }
      } else {
        const notice = notificationForNativeResult(result);
        if (!notice) return;
        decision = {
          status: 'error',
          kind: notice.kind,
          title: notice.title,
          subtitle: notice.subtitle,
        };
      }
      try {
        await NativeFaceScan.submitDecision(decision);
      } catch (err) {
        console.warn('submit native decision error', err);
      }
    };

    try {
      listenerHandle = await NativeFaceScan.addListener('scanResult', (result) => {
        void handleNativeAttempt(result).catch(async (err) => {
          console.warn('native face attempt error', err);
          if (closed) return;
          try {
            await NativeFaceScan.submitDecision({
              status: 'error',
              kind: 'processing',
              title: 'Pemindaian gagal',
              subtitle: 'Coba lagi.',
            });
          } catch {
            // Activity mungkin sudah ditutup.
          }
        });
      });
    } catch (err) {
      console.warn('listener NativeFaceScan tidak tersedia:', err?.message || err);
    }

    let result;
    try {
      result = await NativeFaceScan.scan({ looping: true, cooldownSec: scanCooldownSec });
    } catch (err) {
      console.warn('NativeFaceScan tidak tersedia, fallback ke pemindai web:', err?.message || err);
      closed = true;
      try { await listenerHandle?.remove?.(); } catch { /* ignore */ }
      setScanOpen(true);
      return;
    }

    closed = true;
    try { await listenerHandle?.remove?.(); } catch { /* ignore */ }

    if (!result || result.status === 'cancelled' || result.status === 'closed') return;
    const notice = notificationForNativeResult(result);
    if (notice) {
      notify(
        `${notice.title}${notice.subtitle ? ` ${notice.subtitle}` : ''}`,
        notice.kind === 'spoof' ? 'warning' : 'error',
      );
    }
  }

  // Buka kamera scan: wajib lokasi GPS valid (dan di dalam geofence bila
  // geofencing aktif) sebelum kamera/scan wajah boleh dibuka.
  async function handleOpenScan(type) {
    if (scanStarting) return;
    const mode = type === 'out' ? 'out' : 'in';
    setScanStarting(mode);
    setScanStartStep('Memeriksa keamanan perangkat...');
    await new Promise((resolve) => {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
      else setTimeout(resolve, 0);
    });
    try {
      const issue = await checkSecurityIssue();
      if (issue) {
        setSecurityIssue(issue);
        setPage('home');
        setScanOpen(false);
        return;
      }
      setScanStartStep('Memeriksa lokasi GPS...');
      await new Promise((resolve) => {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
        else setTimeout(resolve, 0);
      });
      const fix = await locationMonitor.refresh();
      const checkedCoords = fix?.ok && fix.coords
        ? { ...fix.coords, timestamp: Date.now() }
        : null;
      const locationCheck = resolveLocationState({ coords: checkedCoords, locations, geofenceEnabled });
      if (!locationCheck.ok) {
        setPage('home');
        notify(locationCheck.reason || 'Lokasi belum terdeteksi. Aktifkan GPS lalu coba lagi.', 'error');
        return;
      }
      const validatedGeofence = {
        lat: locationCheck.lat,
        lng: locationCheck.lng,
        accuracy: locationCheck.accuracy,
        locationId: locationCheck.locationId || '',
        locationName: locationCheck.locationName || '',
        geofence: locationCheck.locationName || '',
        distance: locationCheck.distance ?? null,
        radius: locationCheck.radius ?? null,
        geofenceDisabled: locationCheck.status === 'free',
        timestamp: Date.now(),
      };
      setScanMode(mode);
      setGeofence(validatedGeofence);
      setScanGuardReady(true);
      setScanStartStep(mode === 'out' ? 'Menyiapkan kamera absen pulang...' : 'Menyiapkan kamera absen masuk...');
      await new Promise((resolve) => {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
        else setTimeout(resolve, 0);
      });
      const useNative = shouldUseNativeFaceScan(Capacitor);
      if (!ENABLE_DEVICE_GUARDS) {
        if (useNative) await runNativeScan(mode, validatedGeofence);
        else setScanOpen(true);
        return;
      }
      if (!useNative) setScanOpen(true);
      setScanGuardReady(false);
      try {
        await Promise.all([assertAutomaticTime()]);
        setScanGuardReady(true);
        if (useNative) await runNativeScan(mode, validatedGeofence);
      } catch (err) {
        setScanGuardReady(true);
        setScanOpen(false);
        notify(err.message, 'error');
      }
    } catch (err) {
      notify(err?.message || 'Gagal memulai pemindaian.', 'error');
    } finally {
      setScanStarting(null);
      setScanStartStep('');
    }
  }

  // Jika lokasi hilang/keluar area saat overlay scan web terbuka, scan ditutup.
  useEffect(() => {
    if (!scanOpen) return;
    if (locationMonitor.phase !== 'checking' && !locationMonitor.resolved.ok) {
      setScanOpen(false);
      notify(locationMonitor.resolved.reason || 'Lokasi tidak valid.', 'error');
    }
  }, [scanOpen, locationMonitor.phase, locationMonitor.resolved.ok, locationMonitor.resolved.reason]);

  // Jika waktu otomatis dimatikan saat kamera terbuka, scan langsung ditutup.
  useEffect(() => {
    if (!scanOpen || !ENABLE_DEVICE_GUARDS) return undefined;
    let alive = true;
    const check = async () => {
      try {
        await assertAutomaticTime();
      } catch (err) {
        if (alive) {
          setScanOpen(false);
          notify(err.message, 'error');
        }
      }
    };
    const id = setInterval(check, 5000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [scanOpen]);

  // Tidak ada pengiriman otomatis: absensi hanya disimpan lokal dan baru
  // diunggah saat tombol Sinkronisasi di halaman Setting ditekan.
  async function handleRecorded(record) {
    setRecords((prev) => {
      const next = [...prev, record];
      saveAttendance(next);
      return next;
    });
    return { synced: false };
  }

  if (scanOpen) {
    return (
      <>
        <FaceScanOverlay
          users={syncData.users || []}
          records={records}
          onRecorded={handleRecorded}
          onClose={() => setScanOpen(false)}
          requestedType={scanMode}
          geofence={geofence}
          guardReady={scanGuardReady}
          cooldownSec={scanCooldownSec}
        />
        {securityIssue && <SecurityWarningOverlay issue={securityIssue} />}
      </>
    );
  }

  const clockMs = now + (syncData.clockOffsetMs || 0);

  return (
    <div className="m-shell">
      <div className="m-content">
        {page === 'home' && (
          <HomePage
            syncData={syncData}
            records={records}
            clockMs={clockMs}
            online={online}
            theme={theme}
            onToggleTheme={toggleTheme}
            onScan={handleOpenScan}
            scanStarting={scanStarting}
            scanStartStep={scanStartStep}
            locations={locations}
            location={locationMonitor}
            geofenceEnabled={geofenceEnabled}
          />
        )}

        {page === 'history' && <HistoryPage records={records} users={syncData.users || []} />}

        {page === 'server' && (
          <ServerPage
            endpoint={endpoint}
            serverName={serverName}
            syncRun={syncRun}
            onSaveEndpoint={handleSaveEndpoint}
            syncing={syncing}
            onSync={handleSync}
            onUpdate={handleUpdate}
            scanCooldownSec={scanCooldownSec}
            onScanCooldownChange={(value) => setScanCooldownSecState(setScanCooldownSec(value))}
          />
        )}

      </div>

      <TabBar page={page} onNavigate={handleNavigate} />

      {toast && <div className={`toast ${toast.kind}`}>{toast.msg}</div>}

      {securityIssue && <SecurityWarningOverlay issue={securityIssue} />}
    </div>
  );
}
