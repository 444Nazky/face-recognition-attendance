import { useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../components/Icon.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import FaceScanOverlay from './FaceScanOverlay.jsx';
import { api } from '../lib/api.js';
import { verifyPassword } from '../lib/hash.js';
import { applyTheme, getTheme, saveTheme } from '../lib/theme.js';
import {
  getAttendance,
  getDailyState,
  getEndpoint,
  getSession,
  getSyncData,
  normalizeEndpoint,
  saveAttendance,
  setEndpoint as persistEndpoint,
  setSession,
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

function initials(name = '') {
  return name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join('');
}

function isSameLocalDay(iso) {
  if (!iso) return false;
  const d = new Date(iso);
  const n = new Date();
  return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
}

/* ---------------- Login ---------------- */
function LoginPage({ users, onLogin, onBack }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (!users.length) {
      setError('Data belum tersinkron. Buka menu Server lalu klik Sinkronisasi.');
      return;
    }
    const uname = username.trim().toLowerCase();
    if (!uname || !password) {
      setError('Username dan password wajib diisi.');
      return;
    }
    setBusy(true);
    const user = users.find((u) => u.username === uname);
    if (!user) {
      setBusy(false);
      setError('Username tidak ditemukan pada data lokal hasil sinkronisasi.');
      return;
    }
    const ok = await verifyPassword(password, user.passwordSalt, user.passwordHash);
    setBusy(false);
    if (!ok) {
      setError('Password salah.');
      return;
    }
    onLogin(user);
  }

  return (
    <div className="login-wrap">
      <div className="login-hero">
        <div className="circle navy" />
        <div className="circle yellow y1" />
        <div className="circle yellow y2" />
        <div className="hero-copy">
          <span>Welcome Back,</span>
          <strong>Log In!</strong>
        </div>
      </div>

      <div className="brand-lockup">
        <img src="/karyamasv.svg" alt="Karyamas Plantation" className="karyamas-logo" />
      </div>

      <form className="login-form" onSubmit={submit}>
        <div className="field">
          <span className="field-ic">
            <Icon name="user" size={20} />
          </span>
          <input
            type="text"
            placeholder="Username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoCapitalize="none"
            autoComplete="username"
            spellCheck="false"
          />
        </div>
        <div className="field">
          <span className="field-ic">
            <Icon name="lock" size={20} />
          </span>
          <input
            type={showPw ? 'text' : 'password'}
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
          <button type="button" className="field-ic" onClick={() => setShowPw((v) => !v)} aria-label="Tampilkan password">
            <Icon name={showPw ? 'eyeOff' : 'eye'} size={20} />
          </button>
        </div>
        {error && <p className="login-msg">{error}</p>}
        <div className="login-actions">
          <button type="submit" className="pill-btn navy" disabled={busy}>
            {busy ? 'MEMPROSES...' : 'MASUK'}
          </button>
          <button type="button" className="pill-btn yellow" onClick={onBack}>
            GUEST
          </button>
        </div>
        <p className="login-help">
          Login memakai data lokal hasil sinkronisasi manual. Belum sinkron? Masuk sebagai Guest lalu buka halaman Server.
        </p>
      </form>
      <div className="login-foot">
        <span className="secure">
          <Icon name="shield" size={12} /> Data tersimpan lokal di perangkat
        </span>
      </div>
    </div>
  );
}

/* ---------------- Home ---------------- */
function GuestHome({ syncData, onAbsenBlocked, onGoServer, theme, onToggleTheme }) {
  const userCount = syncData.users?.length || 0;
  return (
    <div className="m-page home-page">
      <div className="home-head">
        <div className="who">
          <div className="avatar guest-avatar">
            <Icon name="user" size={22} />
          </div>
          <div>
            <strong>Guest</strong>
            <span>Mode lihat-saja · tanpa login</span>
          </div>
        </div>
        <div className="head-actions">
          <span className="pill warn-pill">Guest</span>
          <ThemeToggle compact theme={theme} onToggle={onToggleTheme} />
        </div>
      </div>

      <div className="card guest-alert">
        <div className="device-ic warn-bg">
          <Icon name="alert" size={17} />
        </div>
        <div className="device-txt">
          <strong>Sinkronkan lalu login</strong>
          <span>Buka halaman Server untuk menarik data akun, lalu logout Guest di Profil dan login.</span>
        </div>
      </div>

      <div className="card sync-mini">
        <div className="sync-mini-row">
          <div>
            <span className="lbl">Data lokal</span>
            <strong>{userCount} pengguna</strong>
          </div>
          <div>
            <span className="lbl">Terakhir sinkron</span>
            <strong>{syncData.syncedAt ? new Date(syncData.syncedAt).toLocaleString('id-ID') : 'Belum pernah'}</strong>
          </div>
        </div>
        <div className="hr" />
        <button className="btn ghost sm-btn" onClick={onGoServer}>
          <Icon name="server" size={15} />
          Buka Halaman Server
        </button>
      </div>

      <div className="card shift-card">
        <div className="row between">
          <div>
            <span className="lbl">Shift hari ini</span>
            <strong className="shift">Belum tersedia</strong>
          </div>
          <span className="pill neutral-pill">Terkunci</span>
        </div>
        <div className="track">
          <i style={{ width: '0%' }} />
        </div>
        <div className="row between tiny">
          <span>Data absensi hanya untuk pengguna yang login</span>
          <span>—</span>
        </div>
      </div>

      <div className="grow" />

      <div className="cta-wrap">
        <button className="btn primary big locked" onClick={onAbsenBlocked}>
          <Icon name="lock" size={19} />
          Absen Masuk Sekarang
        </button>
        <p className="center tiny" style={{ margin: 0 }}>
          Masuk dulu untuk memulai absensi
        </p>
      </div>
    </div>
  );
}

function UserHome({ user, displayName, dailyState, clockMs, synced, onAbsen, onRepeatOut, theme, onToggleTheme }) {
  const { hasIn, hasOut, inRec, outRec, nextType } = dailyState;
  const label = nextType === 'in' ? 'Absen Jam Masuk' : 'Absen Jam Pulang';
  const avatar = user?.avatar;

  return (
    <div className="m-page home-page">
      <div className="home-head">
        <div className="who">
          <div className="avatar">
            {avatar ? <img src={avatar} alt={displayName} /> : <span className="avatar-fallback">{initials(displayName)}</span>}
          </div>
          <div>
            <strong>{displayName}</strong>
            <span>{user ? (user.role === 'petugas' ? 'Petugas Absen' : 'Akun Personal') : 'Akun Personal'}</span>
          </div>
        </div>
        <div className="head-actions">
          <span className="pill success">{user?.nip ? `NIP ${user.nip}` : 'Personal'}</span>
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

      {!user && (
        <div className="card guest-alert">
          <div className="device-ic warn-bg">
            <Icon name="alert" size={17} />
          </div>
          <div className="device-txt">
            <strong>Data akun tidak ada di lokal</strong>
            <span>Buka halaman Server lalu klik Sinkronisasi agar data wajah tersedia.</span>
          </div>
        </div>
      )}

      <div className="card today-card">
        <div className="row between">
          <span className="lbl">Absensi hari ini · {formatDateLong(todayStr())}</span>
          <span className={`pill sm ${hasOut ? 'info-pill' : hasIn ? 'success' : 'neutral-pill'}`}>
            {hasOut ? 'Selesai' : hasIn ? 'Sudah masuk' : 'Belum absen'}
          </span>
        </div>
        <div className="today-grid">
          <div className="today-cell">
            <span className="lbl">Jam Masuk</span>
            <strong>{inRec ? formatTimeShort(inRec.timestamp) : '—'}</strong>
          </div>
          <div className="today-cell">
            <span className="lbl">Jam Pulang</span>
            <strong>{outRec ? formatTimeShort(outRec.timestamp) : '—'}</strong>
          </div>
        </div>
        <div className="track">
          <i style={{ width: hasOut ? '100%' : hasIn ? '50%' : '0%' }} />
        </div>
      </div>

      <div className="card shift-card">
        <div className="row between">
          <div>
            <span className="lbl">Shift hari ini</span>
            <strong className="shift">Reguler · 08:00 – 17:00</strong>
          </div>
          <span className="pill success">Aktif</span>
        </div>
        <div className="row between tiny">
          <span>Wajah terdaftar: {user?.faceCount || 0} sampel</span>
          <span>Reset otomatis saat ganti hari</span>
        </div>
      </div>

      <div className="grow" />

      <div className="cta-wrap">
        <button className="btn primary big" onClick={hasOut ? onRepeatOut : onAbsen}>
          <Icon name="camera" size={19} />
          {label}
        </button>
        <p className="center tiny" style={{ margin: 0 }}>
          {hasOut
            ? `Absen pulang tercatat pukul ${formatTimeShort(outRec.timestamp)}. Tombol reset ke Absen Masuk besok.`
            : hasIn
              ? `Absen masuk tercatat pukul ${formatTimeShort(inRec.timestamp)}. Berikutnya Absen Pulang.`
              : 'Absen masuk sekali per hari. Tombol berikutnya otomatis berubah jadi Absen Pulang.'}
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
          Sinkronisasi menarik username, password (hash), face ID, pattern, dan data pengguna lain dari server. Absensi lokal
          yang tertunda ikut dikirim ke server.
        </p>
      </div>
    </div>
  );
}

/* ---------------- History ---------------- */
function HistoryPage({ user, records }) {
  const mine = useMemo(
    () => records.filter((r) => r.username === user?.username).sort((a, b) => b.timestamp.localeCompare(a.timestamp)),
    [records, user]
  );
  const byDate = useMemo(() => {
    const map = new Map();
    for (const rec of mine) {
      if (!map.has(rec.date)) map.set(rec.date, { date: rec.date, inRec: null, outRec: null });
      const entry = map.get(rec.date);
      if (rec.type === 'in') entry.inRec = entry.inRec || rec;
      else entry.outRec = rec; // ambil pulang terakhir
    }
    return Array.from(map.values()).sort((a, b) => b.date.localeCompare(a.date));
  }, [mine]);

  const today = todayStr();
  const hadirDays = byDate.length;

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
            <b className="blue">{mine.length}</b>
            <span>Total log</span>
          </div>
        </div>
      </div>

      <div className="row between">
        <span className="section">Riwayat absensi</span>
        <span className="link">Tersimpan lokal</span>
      </div>

      {byDate.length === 0 ? (
        <div className="card empty-card">
          <Icon name="history" size={26} />
          <strong>Belum ada riwayat absensi</strong>
          <span>Absen masuk dari halaman Beranda untuk mulai mencatat kehadiran.</span>
        </div>
      ) : (
        <div className="logs">
          {byDate.map((entry) => {
            const late = entry.inRec && new Date(entry.inRec.timestamp).getHours() >= 8;
            const pending = entry.inRec?.pending || entry.outRec?.pending;
            return (
              <div className="logrow" key={entry.date}>
                <div className="datebox">
                  <b>{new Date(`${entry.date}T00:00:00`).getDate()}</b>
                  <span>{new Date(`${entry.date}T00:00:00`).toLocaleDateString('id-ID', { month: 'short' })}</span>
                </div>
                <div className="logmid">
                  <b>
                    {entry.inRec ? formatTimeShort(entry.inRec.timestamp) : '—'} masuk ·{' '}
                    {entry.outRec ? formatTimeShort(entry.outRec.timestamp) : '—'} pulang
                  </b>
                  <span>
                    {entry.outRec && entry.inRec
                      ? `Durasi ${Math.max(0, Math.round((new Date(entry.outRec.timestamp) - new Date(entry.inRec.timestamp)) / 60000))} menit`
                      : entry.inRec
                        ? 'Belum absen pulang'
                        : 'Belum absen masuk'}
                    {pending ? ' · menunggu sinkron' : ''}
                  </span>
                </div>
                <span className={`badge ${late ? 'late' : 'ok'}`}>{late ? 'Terlambat' : 'Tepat waktu'}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ---------------- Profile ---------------- */
function ProfilePage({ session, user, syncData, onGuestLogout, onLogout, onGoServer }) {
  const users = syncData.users || [];
  const withFace = users.filter((u) => (u.faceDescriptors || []).length > 0).length;

  if (session.mode !== 'user') {
    return (
      <div className="m-page profile-page">
        <div className="row between">
          <h2 className="h2">Profil</h2>
          <span className="pill warn-pill">Guest</span>
        </div>
        <div className="profile-hero">
          <div className="avatar guest-avatar">
            <Icon name="user" size={30} />
          </div>
          <strong>Guest</strong>
          <span className="small">Mode lihat-saja · tanpa login</span>
          <span className="pill neutral-pill sm">Belum login</span>
        </div>

        <div className="device-card">
          <div className="device-ic" style={{ background: syncData.syncedAt ? 'var(--success-soft)' : 'var(--warning-soft)', color: syncData.syncedAt ? 'var(--success)' : 'var(--warning)' }}>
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
            Akun terdaftar
            <span className="val">{users.length}</span>
          </div>
          <div className="menu-item">
            <Icon name="shield" size={17} />
            Mode aplikasi
            <span className="val">Manual</span>
          </div>
        </div>

        <div className="grow" />

        <button className="btn ghost danger-btn" onClick={onGuestLogout}>
          <Icon name="logout" size={16} />
          Logout Mode Guest
        </button>
        <p className="center tiny" style={{ margin: '8px 0 0' }}>
          Setelah logout Guest, kamu akan dibawa ke halaman Login utama.
        </p>
      </div>
    );
  }

  const displayName = user?.name || session.username;
  return (
    <div className="m-page profile-page">
      <div className="row between">
        <h2 className="h2">Profil</h2>
        <span className="pill success">Aktif</span>
      </div>
      <div className="profile-hero">
        <div className="avatar">
          {user?.avatar ? <img src={user.avatar} alt={displayName} /> : <span className="avatar-fallback">{initials(displayName)}</span>}
        </div>
        <strong>{displayName}</strong>
        <span className="small">{user?.position || (user?.role === 'petugas' ? 'Petugas Absen' : 'Akun Personal')}</span>
        <span className="pill success sm">{user?.nip ? `NIP ${user.nip}` : `@${session.username}`}</span>
      </div>

      <div className="device-card">
        <div className="device-ic">
          <Icon name="shield" size={17} />
        </div>
        <div className="device-txt">
          <strong>{user?.faceCount ? 'Wajah terdaftar' : 'Wajah belum terdaftar'}</strong>
          <span>
            {user?.faceCount
              ? `${user.faceCount} sampel face ID · dikenali via kamera depan`
              : 'Minta Admin mendaftarkan wajah lalu sinkronkan ulang'}
          </span>
        </div>
        <Icon name="check" size={14} />
      </div>

      <div className="menu">
        <div className="menu-item">
          <Icon name="user" size={17} />
          Username
          <span className="val">@{session.username}</span>
        </div>
        <div className="menu-item">
          <Icon name="server" size={17} />
          Departemen
          <span className="val">{user?.department || '—'}</span>
        </div>
        <div className="menu-item">
          <Icon name="cloud" size={17} />
          Terakhir sinkron
          <span className="val">
            {syncData.syncedAt ? new Date(syncData.syncedAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '—'}
          </span>
        </div>
        <div className="menu-item">
          <Icon name="shield" size={17} />
          Mode aplikasi
          <span className="val">Manual</span>
        </div>
      </div>

      <div className="grow" />

      <button className="btn ghost danger-btn" onClick={onLogout}>
        <Icon name="logout" size={16} />
        Keluar
      </button>
    </div>
  );
}

/* ---------------- Tabbar ---------------- */
function TabBar({ page, isGuest, onNavigate }) {
  const items = [
    { key: 'home', label: 'Beranda', icon: 'home' },
    { key: 'history', label: 'Riwayat', icon: 'history' },
    { key: 'server', label: 'Server', icon: 'server' },
    { key: 'profile', label: 'Profil', icon: 'user' },
  ];
  return (
    <nav className="tabbar">
      {items.map((item) => {
        const locked = isGuest && item.key === 'history';
        return (
          <button
            key={item.key}
            className={`navitem ${page === item.key ? 'active' : ''} ${locked ? 'locked' : ''}`}
            onClick={() => onNavigate(item.key, locked)}
          >
            <span className="nav-ic-wrap">
              <Icon name={item.icon} size={18} />
              {locked && (
                <span className="nav-lock">
                  <Icon name="lock" size={8} />
                </span>
              )}
            </span>
            <span>{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}

/* ---------------- Main ---------------- */
export default function MobileApp() {
  const [session, setSessionState] = useState(getSession);
  const [page, setPage] = useState('home');
  const [syncData, setSyncDataState] = useState(getSyncData);
  const [endpoint, setEndpointState] = useState(getEndpoint);
  const [records, setRecords] = useState(getAttendance);
  const [today, setToday] = useState(todayStr());
  const [now, setNow] = useState(Date.now());
  const [syncing, setSyncing] = useState(false);
  const [scanMode, setScanMode] = useState(null);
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
    const dayCheck = setInterval(() => setToday(todayStr()), 20000);
    return () => {
      clearInterval(clock);
      clearInterval(dayCheck);
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  useEffect(() => {
    if (session.mode === 'user') setPage('home');
  }, [session.mode]);

  function notify(msg, kind = 'info') {
    setToast({ msg, kind });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), kind === 'error' ? 4200 : 2800);
  }

  const currentUser = useMemo(() => {
    if (session.mode !== 'user') return null;
    return (syncData.users || []).find((u) => u.username === session.username) || null;
  }, [session, syncData]);

  const dailyState = useMemo(
    () => (session.mode === 'user' ? getDailyState(session.username, records, today) : null),
    [session, records, today]
  );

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
          });
          pushed += 1;
          setRecords((prev) => {
            const next = prev.map((r) => (r.id === rec.id ? { ...r, pending: false } : r));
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

  function handleLogin(user) {
    const next = { mode: 'user', username: user.username };
    setSession(next);
    setSessionState(next);
    setPage('home');
    notify(`Login berhasil. Selamat datang, ${user.name}.`, 'success');
  }

  function handleGuestLogout() {
    setPage('login');
  }

  function handleLogout() {
    const next = { mode: 'guest', username: null };
    setSession(next);
    setSessionState(next);
    setPage('home');
    notify('Berhasil keluar. Kembali ke mode Guest.');
  }

  function handleNavigate(key, locked) {
    if (locked) {
      notify('Masuk dulu untuk membuka Riwayat.');
      return;
    }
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
      });
      setRecords((prev) => {
        const next = prev.map((r) => (r.id === record.id ? { ...r, pending: false } : r));
        saveAttendance(next);
        return next;
      });
      return { synced: true };
    } catch {
      return { synced: false };
    }
  }

  if (scanMode && currentUser) {
    return (
      <FaceScanOverlay
        user={currentUser}
        mode={scanMode}
        endpoint={endpoint}
        onRecorded={handleRecorded}
        onClose={() => {
          setScanMode(null);
          setToday(todayStr());
        }}
      />
    );
  }

  if (page === 'login') {
    return (
      <div className="m-shell login-shell">
        <LoginPage users={syncData.users || []} onLogin={handleLogin} onBack={() => setPage('home')} />
        {toast && <div className={`toast ${toast.kind}`}>{toast.msg}</div>}
      </div>
    );
  }

  const isGuest = session.mode !== 'user';
  const clockMs = now + (syncData.clockOffsetMs || 0);
  const userLabel = currentUser?.name || session.username || '';

  return (
    <div className="m-shell">
      <div className="m-content">
        {page === 'home' &&
          (isGuest ? (
            <GuestHome
              syncData={syncData}
              onAbsenBlocked={() => notify('Masuk dulu untuk absen.')}
              onGoServer={() => setPage('server')}
              theme={theme}
              onToggleTheme={toggleTheme}
            />
          ) : (
            <UserHome
              user={currentUser}
              displayName={userLabel}
              dailyState={dailyState}
              clockMs={clockMs}
              synced={Boolean(syncData.syncedAt)}
              onAbsen={() => setScanMode(dailyState.nextType)}
              onRepeatOut={() => notify('Kamu sudah absen pulang hari ini. Tombol reset ke Absen Masuk besok.')}
              theme={theme}
              onToggleTheme={toggleTheme}
            />
          ))}

        {page === 'history' &&
          (isGuest ? (
            <div className="m-page">
              <div className="empty-card card">
                <Icon name="lock" size={26} />
                <strong>Riwayat terkunci</strong>
                <span>Masuk dulu untuk membuka Riwayat.</span>
              </div>
            </div>
          ) : (
            <HistoryPage user={{ username: session.username }} records={records} />
          ))}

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

        {page === 'profile' && (
          <ProfilePage
            session={session}
            user={currentUser}
            syncData={syncData}
            onGuestLogout={handleGuestLogout}
            onLogout={handleLogout}
            onGoServer={() => setPage('server')}
          />
        )}
      </div>

      <TabBar page={page} isGuest={isGuest} onNavigate={handleNavigate} />

      {toast && <div className={`toast ${toast.kind}`}>{toast.msg}</div>}
    </div>
  );
}
