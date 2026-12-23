import { useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import Icon from '../components/Icon.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import FaceScanOverlay from './FaceScanOverlay.jsx';
import { validateSyncedUsers } from '../lib/embeddingContract.js';
import { api } from '../lib/api.js';
import { applyTheme, getTheme, saveTheme } from '../lib/theme.js';
import {
  getAttendance,
  getDailyState,
  getEndpoint,
  getServerName,
  getSyncData,
  getScanCooldownSec,
  getScanLooping,
  setScanCooldownSec,
  setScanLooping,
  normalizeEndpoint,
  saveAttendance,
  setEndpoint as persistEndpoint,
  setServerName as persistServerName,
  setSyncData,
  todayStr,
} from '../lib/store.js';
import { saveLocations } from '../lib/office.js';
import { setGeofenceEnabled, verifyGeofence } from '../lib/geo.js';
import { assertAutomaticTime } from '../lib/timeguard.js';
import { downloadAndInstallApk } from '../lib/apkupdate.js';
import {
  MATCH_SCORE_THRESHOLD,
  averageDescriptors,
  detectFace,
  identifyBestMatch,
  loadFaceModels,
} from '../lib/face.js';
import { notificationFor } from '../lib/scanPolicy.js';
import {
  NativeFaceScan,
  buildAttendanceRecord,
  isVerifiedMatch,
  notificationForNativeResult,
  selectNativeImages,
  shouldUseNativeFaceScan,
  validateAttendanceRequest,
} from '../lib/ts/nativeFaceScan.ts';
import { createAntiSpoofPad } from '../lib/antiSpoof.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function loadImageFromDataUrl(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Gagal memuat gambar'));
    img.src = src;
  });
}

// Verifikasi identitas sekali dari frame native (maks 2 gambar upright).
async function recognizeNativeImages(images, users) {
  await loadFaceModels();
  const descriptors = [];
  for (const dataUrl of selectNativeImages({ status: 'real', images })) {
    try {
      const img = await loadImageFromDataUrl(dataUrl);
      const det = await detectFace(img, {
        inputSize: 256,
        withLandmarks: true,
        withDescriptor: true,
      });
      if (det?.descriptor && det.descriptor.length === 128) {
        descriptors.push(Array.from(det.descriptor));
      }
    } catch (err) {
      console.warn('native face detect error', err);
    }
  }
  const descriptor = averageDescriptors(descriptors);
  if (!descriptor) return null;
  const match = identifyBestMatch(descriptor, users || []);
  return isVerifiedMatch(match, MATCH_SCORE_THRESHOLD) ? match : null;
}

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

/* ---------------- Home ---------------- */
function HomePage({ syncData, clockMs, online, theme, onToggleTheme, onScan }) {
  const users = syncData.users || [];
  const withFace = users.filter((u) => (u.faceDescriptors || []).length > 0).length;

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

      <div className="clock-card">
        <div className="clock-card-head">
          <span className="lbl">Waktu server</span>
          <span className={`connection-pill ${online ? 'online' : 'offline'}`}>
            <i />
            {online ? 'Online' : 'Offline'}
          </span>
        </div>
        <div className="clock">{formatClock(clockMs)}</div>
        <div className="clock-date">{formatDateLong(todayStr())}</div>
      </div>

      <div className="card today-card local-card">
        <span className="lbl">Data Lokal</span>
        <div className="today-grid">
          <div className="today-cell">
            <span className="lbl">Pengguna</span>
            <strong>{users.length}</strong>
          </div>
          <div className="today-cell">
            <span className="lbl">Wajah terdaftar</span>
            <strong>{withFace}</strong>
          </div>
        </div>
      </div>

      <div className="grow" />

      <div className="cta-wrap cta-split">
        <button className="btn primary big" onClick={() => onScan('in')}>
          <Icon name="check" size={19} />
          Absen Masuk
        </button>
        <button className="btn primary big" onClick={() => onScan('out')}>
          <Icon name="logout" size={19} />
          Absen Pulang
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
      </div>
    </div>
  );
}

/* ---------------- Pengaturan / Server ---------------- */
function ServerPage({ endpoint, serverName, syncRun, onSaveEndpoint, syncing, onSync, onUpdate, scanCooldownSec, onScanCooldownChange, scanLooping, onScanLoopingChange }) {
  const [name, setName] = useState(serverName);
  const [url, setUrl] = useState(endpoint);
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(serverName);
  const [draftUrl, setDraftUrl] = useState(endpoint);
  const [draftNote, setDraftNote] = useState('');
  const [applying, setApplying] = useState(false);
  const [banner, setBanner] = useState(false);
  const bannerTimer = useRef(null);

  useEffect(() => setName(serverName), [serverName]);
  useEffect(() => setUrl(endpoint), [endpoint]);
  useEffect(() => () => {
    if (bannerTimer.current) clearTimeout(bannerTimer.current);
  }, []);

  function openEditor() {
    setDraftName(name);
    setDraftUrl(url);
    setDraftNote('');
    setBanner(false);
    setEditing(true);
  }

  function saveDraft() {
    setName(draftName.trim() || 'Intranet Kantor (LAN)');
    setUrl(normalizeEndpoint(draftUrl));
    setEditing(false);
    setDraftNote('Draft tersimpan. Klik "Simpan & Terapkan".');
  }

  function applyServer() {
    if (applying) return;
    setApplying(true);
    onSaveEndpoint(url, name);
    setDraftNote('');
    if (bannerTimer.current) clearTimeout(bannerTimer.current);
    bannerTimer.current = setTimeout(() => {
      setApplying(false);
      setBanner(true);
    }, 500);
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
          <button type="button" className="btn primary edit-save" onClick={saveDraft}>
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

        {draftNote && <p className="draft-note">{draftNote}</p>}
      </div>

      <div className="card server-card" style={{ marginTop: 12 }}>
        <div className="server-card-head">
          <div>
            <h2 className="h2">Mode Looping</h2>
            <p className="sub">Kamera tetap terbuka untuk orang berikutnya setelah satu hasil scan.</p>
          </div>
        </div>
        <div className="m-switch-row">
          <div>
            <strong>Mode Looping</strong>
            <span>{scanLooping ? 'Aktif' : 'Nonaktif'}</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={scanLooping}
            aria-label="Mode looping"
            className={`m-switch${scanLooping ? ' on' : ''}`}
            onClick={() => onScanLoopingChange(!scanLooping)}
          >
            <i />
          </button>
        </div>
      </div>

      <div className="card server-card" style={{ marginTop: 12 }}>
        <div className="server-card-head">
          <div>
            <h2 className="h2">Jeda Antar Scan</h2>
            <p className="sub">Waktu tunggu setelah satu hasil scan sebelum pemindaian berikutnya.</p>
          </div>
        </div>
        <div style={{ padding: '0 16px 18px' }}>
          <input
            type="range"
            min="1"
            max="10"
            step="1"
            value={scanCooldownSec}
            onChange={(e) => onScanCooldownChange(Number(e.target.value))}
            style={{ width: '100%' }}
            aria-label="Jeda antar scan dalam detik"
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="sub">1 detik</span>
            <strong>{scanCooldownSec} detik</strong>
            <span className="sub">10 detik</span>
          </div>
        </div>
      </div>

      {banner && (
        <div className="server-banner" role="status">
          <Icon name="check" size={15} />
          Server diperbarui.
        </div>
      )}

      <div className="server-actions">
        <button type="button" className="btn primary sm-btn" onClick={applyServer} disabled={applying}>
          {applying ? 'Memproses...' : 'Simpan & Terapkan'}
        </button>
        <button type="button" className="btn ghost sm-btn" onClick={onUpdate}>
          <Icon name="download" size={14} />
          Update
        </button>
      </div>

      <button className="btn ghost big sync-btn" onClick={onSync} disabled={syncing}>
        {syncing ? <span className="spinner dark" /> : <Icon name="cloud" size={18} />}
        <span>{syncing ? 'Menyinkronkan Data...' : 'Sinkronisasi'}</span>
      </button>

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

function HistoryPage({ records }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');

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

  return (
    <div className="m-page history-page">
      <div className="history-head">
        <h2 className="h2">Aktivitas</h2>
        <span className="history-count">{logs.length} catatan</span>
      </div>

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
  const [scanGuardReady, setScanGuardReady] = useState(true);
  const [scanCooldownSec, setScanCooldownSecState] = useState(getScanCooldownSec);
  const [scanLooping, setScanLoopingState] = useState(getScanLooping);
  const [geofence, setGeofence] = useState(null);
  const [toast, setToast] = useState(null);
  const [theme, setTheme] = useState(getTheme);
  const toastTimer = useRef(null);
  const padProviderRef = useRef(null);
  if (!padProviderRef.current) padProviderRef.current = createAntiSpoofPad();

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  // Muat model pengenalan wajah lebih awal dan lakukan satu pemanasan inferensi
  // agar verifikasi frame native tidak menanggung kompilasi TFJS saat scan.
  // Worker PAD web hanya diperlukan di web/dev, bukan di alur native Android.
  useEffect(() => {
    let cancelled = false;
    const native = shouldUseNativeFaceScan(Capacitor);
    const stored = getAttendance();
    const samplePhoto = stored
      .map((r) => r?.photo)
      .find((p) => typeof p === 'string' && p.startsWith('data:image/'));
    loadFaceModels()
      .then(() => {
        if (cancelled) return;
        const runWarmup = async () => {
          try {
            if (samplePhoto) {
              const img = await loadImageFromDataUrl(samplePhoto);
              await detectFace(img, { inputSize: 160, withLandmarks: true, withDescriptor: true });
              return;
            }
            const canvas = document.createElement('canvas');
            canvas.width = 160;
            canvas.height = 160;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.fillStyle = '#808080';
              ctx.fillRect(0, 0, 160, 160);
            }
            await detectFace(canvas, { inputSize: 160, withLandmarks: true, withDescriptor: true });
          } catch {
            // Pemanasan bersifat best-effort.
          }
        };
        setTimeout(() => {
          if (cancelled) return;
          runWarmup();
        }, 600);
      })
      .catch(() => {});
    if (!native) {
      padProviderRef.current?.load?.().catch(() => {});
    }
    return () => { cancelled = true; };
  }, []);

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

  function notify(msg, kind = 'info') {
    setToast({ msg, kind });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), kind === 'error' ? 4200 : 2800);
  }

  async function handleSync() {
    if (syncing) return;
    setSyncing(true);

    const pending = records.filter((r) => r.pending);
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

    const uploadTask = (async () => {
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
        try {
          await api.postAttendance(endpoint, {
            username: rec.username,
            type: rec.type,
            date: rec.date,
            timestamp: rec.timestamp,
            matchScore: rec.matchScore,
            photo: rec.photo || '',
            lat: rec.lat,
            lng: rec.lng,
            accuracy: rec.accuracy,
            geofence: rec.geofence || '',
          });
          const logs = run.upload.items.find((item) => item.key === 'logs');
          if (logs) logs.done += 1;
          if (rec.photo) {
            const photos = run.upload.items.find((item) => item.key === 'photos');
            if (photos) photos.done += 1;
          }
          setRecords((prev) => {
            const next = prev.map((r) => (r.id === rec.id ? { ...r, pending: false, photo: '' } : r));
            saveAttendance(next);
            return next;
          });
        } catch {
          // tetap pending, coba lagi pada sinkronisasi berikutnya
          run.upload.error = true;
        }
        publish();
      }
      run.upload.state = 'done';
      run.upload.checkedAt = new Date().toISOString();
      publish();
    })();

    const downloadTask = (async () => {
      try {
        const res = await api.sync(endpoint);
        const validated = validateSyncedUsers(res.users || [], res.embedding);
        if (!validated.ok) throw new Error(validated.error);
        const users = validated.users;
        const faces = users.filter((u) => (u.faceDescriptors || []).length > 0).length;
        const sameData = JSON.stringify(users) === JSON.stringify(localUsers);
        if (Array.isArray(res.locations)) saveLocations(res.locations);
        if (typeof res.settings?.geofenceEnabled === 'boolean') setGeofenceEnabled(res.settings.geofenceEnabled);

        await minCheck;

        if (sameData) {
          const data = setSyncData(res.serverTime, users, res.embedding);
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

        const data = setSyncData(res.serverTime, users, res.embedding);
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
    setPage(key);
  }

  async function runNativeScan(type, geofenceResult) {
    let listenerHandle = null;
    let closed = false;
    const users = syncData.users || [];

    // Setiap hasil capture native diproses di sini lalu dikirim balik ke
    // Activity untuk ditampilkan sebagai popup di layar scan yang sama.
    const handleNativeAttempt = async (result) => {
      if (closed) return;
      let decision;
      if (result?.status === 'real') {
        const images = selectNativeImages(result);
        if (!images.length) {
          const unknown = notificationFor('unknown');
          decision = {
            status: 'error',
            kind: 'unknown',
            title: unknown.title,
            subtitle: unknown.subtitle,
          };
        } else {
          let match = null;
          try {
            match = await recognizeNativeImages(images, users);
          } catch (err) {
            console.warn('native face verify error', err);
            match = null;
          }
          if (!match) {
            const unknown = notificationFor('unknown');
            decision = {
              status: 'error',
              kind: 'unknown',
              title: unknown.title,
              subtitle: unknown.subtitle,
            };
          } else {
            const now = new Date();
            const date = todayStr(now);
            const state = getDailyState(match.username, getAttendance(), date);
            const scheduleError = validateAttendanceRequest(type, state);
            if (scheduleError) {
              decision = {
                status: 'error',
                kind: 'schedule',
                title: scheduleError.title,
                subtitle: scheduleError.subtitle,
              };
            } else {
              const mode = state.nextType;
              const record = buildAttendanceRecord({
                now,
                match,
                mode,
                date,
                photo: images[0],
                geofence: geofenceResult,
              });
              try {
                await handleRecorded(record);
              } catch {
                // data lokal tetap disimpan oleh handleRecorded
              }
              decision = {
                status: 'success',
                title: 'Berhasil',
                subtitle: '',
                user: {
                  name: match.name || '',
                  nip: match.nip || '',
                  department: match.department || '',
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
        void handleNativeAttempt(result);
      });
    } catch (err) {
      console.warn('listener NativeFaceScan tidak tersedia:', err?.message || err);
    }

    let result;
    try {
      result = await NativeFaceScan.scan({
        looping: scanLooping,
        cooldownSec: scanCooldownSec,
      });
    } catch (err) {
      // Plugin native tidak tersedia: jatuh kembali ke pemindai web.
      console.warn('NativeFaceScan tidak tersedia, fallback ke web:', err?.message || err);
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

  // Scan hanya dibuka bila perangkat berada di dalam radius titik kantor aktif.
  async function handleOpenScan(type) {
    const mode = type === 'out' ? 'out' : 'in';
    setScanMode(mode);
    setGeofence(null);
    setScanGuardReady(false);
    const useNative = shouldUseNativeFaceScan(Capacitor);
    if (!useNative) setScanOpen(true);
    try {
      await assertAutomaticTime();
      const result = await verifyGeofence();
      setGeofence(result);
      setScanGuardReady(true);
      if (useNative) {
        await runNativeScan(mode, result);
      }
    } catch (err) {
      setScanGuardReady(true);
      setScanOpen(false);
      notify(err.message, 'error');
    }
  }

  // Jika waktu otomatis dimatikan saat kamera terbuka, scan langsung ditutup.
  useEffect(() => {
    if (!scanOpen) return undefined;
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
    const next = [...getAttendance(), record];
    saveAttendance(next);
    setRecords(next);
    return { synced: false };
  }

  if (scanOpen) {
    return (
      <FaceScanOverlay
        users={syncData.users || []}
        records={records}
        onRecorded={handleRecorded}
        onClose={() => setScanOpen(false)}
        requestedType={scanMode}
        geofence={geofence}
        guardReady={scanGuardReady}
        cooldownSec={scanCooldownSec}
        looping={scanLooping}
        padProvider={padProviderRef.current}
      />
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
          />
        )}

        {page === 'history' && <HistoryPage records={records} />}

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
            scanLooping={scanLooping}
            onScanLoopingChange={(value) => setScanLoopingState(setScanLooping(value))}
          />
        )}

      </div>

      <TabBar page={page} onNavigate={handleNavigate} />

      {toast && <div className={`toast ${toast.kind}`}>{toast.msg}</div>}
    </div>
  );
}
