import { useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../components/Icon.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import FaceScanOverlay from './FaceScanOverlay.jsx';
import { api } from '../lib/api.js';
import { applyTheme, getTheme, saveTheme } from '../lib/theme.js';
import {
  getAttendance,
  getEndpoint,
  getSyncData,
  normalizeEndpoint,
  saveAttendance,
  setEndpoint as persistEndpoint,
  setSyncData,
  todayStr,
} from '../lib/store.js';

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

      <div className="cta-wrap">
        <button className="btn primary big" onClick={onScan}>
          <Icon name="camera" size={19} />
          Scan Wajah
        </button>
      </div>
    </div>
  );
}

/* ---------------- Server ---------------- */
function ServerPage({ endpoint, onSaveEndpoint, syncing, onSync, onUpdate }) {
  const [draft, setDraft] = useState(endpoint);
  useEffect(() => setDraft(endpoint), [endpoint]);

  const dirty = normalizeEndpoint(draft) !== endpoint;

  return (
    <div className="m-page server-page">
      <div className="card server-card">
        <h2 className="h2">Pilih Endpoint</h2>
        <p className="sub">Server intranet yang dipakai aplikasi.</p>

        <div className="endpoint">
          <div className="endpoint-ic">
            <Icon name="server" size={19} />
          </div>
          <div className="endpoint-body">
            <div className="endpoint-title">
              <strong>Intranet Kantor (LAN)</strong>
            </div>
            <input
              className="endpoint-url"
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              aria-label="URL endpoint"
              spellCheck="false"
              autoComplete="off"
              autoCapitalize="none"
            />
            <span className="endpoint-desc">Contoh: http://192.168.1.123:8081/api</span>
          </div>
        </div>

        <div className="server-actions">
          <button
            className="btn primary sm-btn"
            disabled={!dirty}
            onClick={() => {
              onSaveEndpoint(draft);
              setDraft(normalizeEndpoint(draft));
            }}
          >
            Simpan &amp; Terapkan
          </button>
          <button className="btn ghost sm-btn" onClick={onUpdate}>
            <Icon name="download" size={14} />
            Update
          </button>
        </div>
        <p className="server-note">
          Aplikasi berbasis manual: tidak ada sinkronisasi otomatis. Semua data ditarik saat tombol Sinkronisasi ditekan.
        </p>
      </div>

      <button className="btn ghost big sync-btn" onClick={onSync} disabled={syncing}>
        {syncing ? <span className="spinner dark" /> : <Icon name="cloud" size={18} />}
        <span>{syncing ? 'Menyinkronkan...' : 'Sinkronisasi'}</span>
      </button>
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
  const [records, setRecords] = useState(getAttendance);
  const [now, setNow] = useState(Date.now());
  const [syncing, setSyncing] = useState(false);
  const [online, setOnline] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [toast, setToast] = useState(null);
  const [theme, setTheme] = useState(getTheme);
  const toastTimer = useRef(null);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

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
    try {
      const pending = records.filter((r) => r.pending);
      let pushed = 0;
      for (const rec of pending) {
        try {
          await api.postAttendance(endpoint, {
            username: rec.username,
            type: rec.type,
            date: rec.date,
            timestamp: rec.timestamp,
            matchScore: rec.matchScore,
            photo: rec.photo || '',
          });
          pushed += 1;
          setRecords((prev) => {
            const next = prev.map((r) => (r.id === rec.id ? { ...r, pending: false, photo: '' } : r));
            saveAttendance(next);
            return next;
          });
        } catch {
          // tetap pending, coba lagi pada sinkronisasi berikutnya
        }
      }
      const res = await api.sync(endpoint);
      const data = setSyncData(res.serverTime, res.users);
      setSyncDataState(data);
      const withFace = (res.users || []).filter((u) => (u.faceDescriptors || []).length > 0).length;
      notify(
        `Sinkronisasi berhasil: ${(res.users || []).length} pengguna, ${withFace} wajah terdaftar${
          pushed ? `, ${pushed} absensi terkirim` : ''
        }.`,
        'success'
      );
    } catch (err) {
      notify(`Sinkronisasi gagal: ${err.message}`, 'error');
    } finally {
      setSyncing(false);
    }
  }

  async function handleUpdate() {
    try {
      const info = await api.appVersion(endpoint);
      if (!info?.url) throw new Error('Belum ada berkas aplikasi di server.');
      const base = endpoint.replace(/\/api\/?$/, '');
      window.open(`${base}${info.url}`, '_blank');
      notify(`Membuka unduhan aplikasi versi ${info.latest}...`, 'success');
    } catch (err) {
      notify(`Gagal memeriksa update: ${err.message}`, 'error');
    }
  }

  function handleSaveEndpoint(url) {
    const normalized = normalizeEndpoint(url);
    persistEndpoint(normalized);
    setEndpointState(normalized);
    notify('Endpoint server disimpan.', 'success');
  }

  function handleNavigate(key) {
    setPage(key);
  }

  async function handleRecorded(record) {
    setRecords((prev) => {
      const next = [...prev, record];
      saveAttendance(next);
      return next;
    });
    try {
      await api.postAttendance(endpoint, {
        username: record.username,
        type: record.type,
        date: record.date,
        timestamp: record.timestamp,
        matchScore: record.matchScore,
        photo: record.photo || '',
      });
      setRecords((prev) => {
        const next = prev.map((r) => (r.id === record.id ? { ...r, pending: false, photo: '' } : r));
        saveAttendance(next);
        return next;
      });
      return { synced: true };
    } catch {
      return { synced: false };
    }
  }

  if (scanOpen) {
    return (
      <FaceScanOverlay
        users={syncData.users || []}
        records={records}
        onRecorded={handleRecorded}
        onClose={() => setScanOpen(false)}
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
            clockMs={clockMs}
            online={online}
            theme={theme}
            onToggleTheme={toggleTheme}
            onScan={() => setScanOpen(true)}
          />
        )}

        {page === 'history' && <HistoryPage records={records} />}

        {page === 'server' && (
          <ServerPage
            endpoint={endpoint}
            onSaveEndpoint={handleSaveEndpoint}
            syncing={syncing}
            onSync={handleSync}
            onUpdate={handleUpdate}
          />
        )}

      </div>

      <TabBar page={page} onNavigate={handleNavigate} />

      {toast && <div className={`toast ${toast.kind}`}>{toast.msg}</div>}
    </div>
  );
}
