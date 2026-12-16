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

function formatClock(ms) {
  return new Date(ms).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatDateLong(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`);
  return d.toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

function formatTimeShort(ts) {
  return new Date(ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
}

/* ---------------- Home ---------------- */
function HomePage({ syncData, records, clockMs, theme, onToggleTheme, onScan }) {
  const users = syncData.users || [];
  const withFace = users.filter((u) => (u.faceDescriptors || []).length > 0).length;
  const synced = Boolean(syncData.syncedAt);
  const todayLogs = records.filter((r) => r.date === todayStr()).length;

  return (
    <div className="m-page home-page">
      <div className="home-head">
        <div className="who">
          <div className="avatar guest-avatar">
            <Icon name="camera" size={22} />
          </div>
          <div>
            <strong>Absensi Wajah</strong>
            <span>Mode pengujian · tanpa login</span>
          </div>
        </div>
        <div className="head-actions">
          <span className={`pill ${withFace ? 'success' : 'warn-pill'}`}>
            {withFace ? `${withFace} wajah` : 'Belum sinkron'}
          </span>
          <ThemeToggle compact theme={theme} onToggle={onToggleTheme} />
        </div>
      </div>

      <div className="clock-card">
        <div>
          <span className="lbl">Waktu server</span>
          <div className="clock">{formatClock(clockMs)}</div>
        </div>
        <span className={`pill ${synced ? 'success' : 'warn-pill'}`}>
          <i className="dot" />
          {synced ? 'Tersinkron' : 'Belum sinkron'}
        </span>
      </div>

      {!withFace && (
        <div className="card guest-alert">
          <div className="device-ic warn-bg">
            <Icon name="alert" size={17} />
          </div>
          <div className="device-txt">
            <strong>Belum ada data wajah di lokal</strong>
            <span>Buka tab Server lalu klik Sinkronisasi agar data pengguna dan face ID tersedia.</span>
          </div>
        </div>
      )}

      <div className="card today-card">
        <div className="row between">
          <span className="lbl">Data lokal · {formatDateLong(todayStr())}</span>
          <span className={`pill sm ${withFace ? 'success' : 'warn-pill'}`}>
            {withFace ? 'Siap dipakai' : 'Menunggu data'}
          </span>
        </div>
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
        <div className="track">
          <i style={{ width: withFace ? '100%' : '0%' }} />
        </div>
      </div>

      <div className="card shift-card">
        <div className="row between">
          <div>
            <span className="lbl">Pengenalan wajah</span>
            <strong className="shift">{withFace ? 'Siap memindai' : 'Belum ada wajah'}</strong>
          </div>
          <span className={`pill ${withFace ? 'success' : 'warn-pill'}`}>{withFace ? 'Aktif' : 'Terkunci'}</span>
        </div>
        <div className="row between tiny">
          <span>Absensi lokal hari ini: {todayLogs} catatan</span>
          <span>Masuk/pulang dipilih otomatis</span>
        </div>
      </div>

      <div className="grow" />

      <div className="cta-wrap">
        <button className="btn primary big" onClick={onScan}>
          <Icon name="camera" size={19} />
          Scan Wajah
        </button>
        <p className="center tiny" style={{ margin: 0 }}>
          Wajah yang cocok dengan data terdaftar langsung mencatat absen masuk atau pulang.
        </p>
      </div>
    </div>
  );
}

/* ---------------- Server ---------------- */
function ServerPage({ endpoint, onSaveEndpoint, syncData, records, syncing, onSync }) {
  const [draft, setDraft] = useState(endpoint);
  useEffect(() => setDraft(endpoint), [endpoint]);

  const users = syncData.users || [];
  const withFace = users.filter((u) => (u.faceDescriptors || []).length > 0).length;
  const pending = records.filter((r) => r.pending).length;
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
              <span className="pill info-pill tiny-pill">Aktif</span>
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
        </div>
        <p className="server-note">
          Aplikasi berbasis manual: tidak ada sinkronisasi otomatis. Semua data ditarik saat tombol Sinkronisasi ditekan.
        </p>
      </div>

      <button className="btn ghost big sync-btn" onClick={onSync} disabled={syncing}>
        {syncing ? <span className="spinner dark" /> : <Icon name="cloud" size={18} />}
        <span>{syncing ? 'Menyinkronkan...' : 'Sinkronisasi'}</span>
      </button>

      <div className="card sync-info">
        <div className="card-head-inline">
          <strong>Data tersimpan lokal</strong>
          <span className={`pill sm ${syncData.syncedAt ? 'success' : 'warn-pill'}`}>
            {syncData.syncedAt ? 'Sudah sinkron' : 'Belum sinkron'}
          </span>
        </div>
        <div className="sync-stats">
          <div>
            <b>{users.length}</b>
            <span>Pengguna</span>
          </div>
          <div>
            <b>{withFace}</b>
            <span>Wajah terdaftar</span>
          </div>
          <div>
            <b>{pending}</b>
            <span>Absensi tertunda</span>
          </div>
        </div>
        <div className="hr" />
        <div className="sync-time">
          <span>Terakhir sinkron</span>
          <strong>{syncData.syncedAt ? new Date(syncData.syncedAt).toLocaleString('id-ID') : '—'}</strong>
        </div>
        <div className="sync-time">
          <span>Waktu server</span>
          <strong>{syncData.serverTime ? new Date(syncData.serverTime).toLocaleString('id-ID') : '—'}</strong>
        </div>
        <p className="server-note">
          Sinkronisasi menarik data pengguna dan face ID dari server. Absensi lokal yang tertunda ikut dikirim ke server.
        </p>
      </div>
    </div>
  );
}

/* ---------------- History ---------------- */
function HistoryPage({ records }) {
  const logs = useMemo(
    () => [...(records || [])].sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp))),
    [records]
  );

  const today = todayStr();
  const hadirDays = useMemo(() => new Set(logs.map((r) => r.date)).size, [logs]);

  return (
    <div className="m-page history-page">
      <div className="row between">
        <h2 className="h2">Aktivitas</h2>
        <span className="pill neutral-pill">
          <Icon name="calendar" size={12} /> {formatDateLong(today)}
        </span>
      </div>

      <div className="card summary">
        <div className="stats">
          <div className="stat">
            <b>{hadirDays}</b>
            <span>Hari hadir</span>
          </div>
          <i className="sep" />
          <div className="stat">
            <b className="blue">{logs.length}</b>
            <span>Total log</span>
          </div>
        </div>
      </div>

      <div className="row between">
        <span className="section">Riwayat absensi</span>
        <span className="link">Tersimpan lokal</span>
      </div>

      {logs.length === 0 ? (
        <div className="card empty-card">
          <Icon name="history" size={26} />
          <strong>Belum ada riwayat absensi</strong>
          <span>Scan wajah dari halaman Beranda untuk mulai mencatat kehadiran.</span>
        </div>
      ) : (
        <div className="logs">
          {logs.map((rec) => {
            const isIn = rec.type === 'in';
            const late = isIn && new Date(rec.timestamp).getHours() >= 8;
            const who = rec.name || rec.username;
            return (
              <div className="logrow" key={rec.id}>
                <div className="datebox">
                  <b>{new Date(`${rec.date}T00:00:00`).getDate()}</b>
                  <span>{new Date(`${rec.date}T00:00:00`).toLocaleDateString('id-ID', { month: 'short' })}</span>
                </div>
                <div className="logmid">
                  <b>
                    {isIn ? 'Absen Masuk' : 'Absen Pulang'} · {formatTimeShort(rec.timestamp)}
                  </b>
                  <span>
                    {who ? `${who} · ` : ''}
                    {formatDateLong(rec.date)}
                    {rec.pending ? ' · menunggu sinkron' : ''}
                  </span>
                </div>
                {isIn ? (
                  <span className={`badge ${late ? 'late' : 'ok'}`}>{late ? 'Terlambat' : 'Tepat waktu'}</span>
                ) : (
                  <span className="badge wfa">Pulang</span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ---------------- Profile ---------------- */
function ProfilePage({ syncData, onGoServer }) {
  const users = syncData.users || [];
  const withFace = users.filter((u) => (u.faceDescriptors || []).length > 0).length;

  return (
    <div className="m-page profile-page">
      <div className="row between">
        <h2 className="h2">Profil</h2>
        <span className="pill success">Tanpa Login</span>
      </div>
      <div className="profile-hero">
        <div className="avatar guest-avatar">
          <Icon name="user" size={30} />
        </div>
        <strong>Mode Pengujian</strong>
        <span className="small">Absensi wajah tanpa login akun</span>
        <span className="pill neutral-pill sm">Face recognition</span>
      </div>

      <div className="device-card">
        <div
          className="device-ic"
          style={{
            background: syncData.syncedAt ? 'var(--success-soft)' : 'var(--warning-soft)',
            color: syncData.syncedAt ? 'var(--success)' : 'var(--warning)',
          }}
        >
          <Icon name={syncData.syncedAt ? 'shield' : 'alert'} size={17} />
        </div>
        <div className="device-txt">
          <strong>{syncData.syncedAt ? 'Data lokal tersinkron' : 'Belum ada data tersinkron'}</strong>
          <span>
            {syncData.syncedAt
              ? `${users.length} pengguna · ${withFace} wajah terdaftar`
              : 'Buka halaman Server lalu klik Sinkronisasi'}
          </span>
        </div>
        <Icon name="check" size={14} />
      </div>

      <div className="menu">
        <button className="menu-item" onClick={onGoServer}>
          <Icon name="server" size={17} />
          Server &amp; endpoint
          <span className="val">Atur</span>
          <Icon name="chev" size={14} className="chev" />
        </button>
        <div className="menu-item">
          <Icon name="cloud" size={17} />
          Sinkronisasi
          <span className="val">{syncData.syncedAt ? 'Selesai' : 'Belum'}</span>
        </div>
        <div className="menu-item">
          <Icon name="user" size={17} />
          Wajah terdaftar
          <span className="val">
            {withFace} / {users.length}
          </span>
        </div>
        <div className="menu-item">
          <Icon name="shield" size={17} />
          Mode aplikasi
          <span className="val">Tanpa login</span>
        </div>
      </div>
    </div>
  );
}

/* ---------------- Tabbar ---------------- */
function TabBar({ page, onNavigate }) {
  const items = [
    { key: 'home', label: 'Beranda', icon: 'home' },
    { key: 'history', label: 'Riwayat', icon: 'history' },
    { key: 'server', label: 'Server', icon: 'server' },
    { key: 'profile', label: 'Profil', icon: 'user' },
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
            records={records}
            clockMs={clockMs}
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
            syncData={syncData}
            records={records}
            syncing={syncing}
            onSync={handleSync}
          />
        )}

        {page === 'profile' && <ProfilePage syncData={syncData} onGoServer={() => setPage('server')} />}
      </div>

      <TabBar page={page} onNavigate={handleNavigate} />

      {toast && <div className={`toast ${toast.kind}`}>{toast.msg}</div>}
    </div>
  );
}
