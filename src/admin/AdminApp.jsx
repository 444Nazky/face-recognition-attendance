import { useEffect, useMemo, useState, useCallback } from 'react';
import Icon from '../components/Icon.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import FaceEnrollCapture from './FaceEnrollCapture.jsx';
import OverviewPage from './pages/OverviewPage.jsx';
import AttendancePage from './pages/AttendancePage.jsx';
import EmployeesPage from './pages/EmployeesPage.jsx';
import SitesPage from './pages/SitesPage.jsx';
import RecapPage from './pages/RecapPage.jsx';
import SettingsPage from './pages/SettingsPage.jsx';
import { api } from '../lib/api.js';
import { applyTheme, saveTheme } from '../lib/theme.js';
import karyamasLogo from '../../assets/karyamasv.svg';
import './corporate.css';

function initials(name = '') {
  return (
    name
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase())
      .join('') || '?'
  );
}

function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
}

function todayLocalStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function readSavedTheme() {
  try {
    const saved = localStorage.getItem('absensi.theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // abaikan
  }
  return 'light';
}

function UserModal({ modal, onClose, onSaved, notify }) {
  const editing = modal.type === 'edit';
  const faceOnly = modal.type === 'face';
  const existing = modal.user || null;
  const [step, setStep] = useState(faceOnly ? 'face' : 'form');
  const [form, setForm] = useState({
    name: existing?.name || '',
    username: existing?.username || '',
    password: '',
    role: existing?.role || 'personal',
    nip: existing?.nip || '',
    department: existing?.department || '',
    position: existing?.position || '',
    pattern: existing?.pattern || '',
  });
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  function update(field, value) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  function validateForm() {
    if (!form.name.trim()) return 'Nama wajib diisi.';
    if (!form.username.trim()) return 'Username wajib diisi.';
    if (!editing && form.password.length < 4) return 'Password minimal 4 karakter.';
    if (editing && form.password && form.password.length < 4) return 'Password baru minimal 4 karakter.';
    return '';
  }

  async function saveUser({ faceDescriptors, avatar } = {}) {
    setErrorMsg('');
    setSaving(true);
    try {
      if (editing || faceOnly) {
        const payload = faceOnly
          ? { faceDescriptors, avatar }
          : {
              ...form,
              password: form.password || undefined,
              ...(faceDescriptors ? { faceDescriptors } : {}),
              ...(avatar ? { avatar } : {}),
            };
        await api.updateUser(existing.id, payload);
        notify(faceOnly || faceDescriptors ? 'Data karyawan & wajah berhasil disimpan.' : 'Data karyawan berhasil diperbarui.', 'success');
      } else {
        await api.createUser({
          ...form,
          faceDescriptors: faceDescriptors || [],
          avatar: avatar || ''
        });
        notify(faceDescriptors?.length ? 'Karyawan baru & wajah berhasil didaftarkan.' : 'Karyawan baru berhasil didaftarkan (belum ada wajah).', 'success');
      }
      onSaved();
    } catch (err) {
      setErrorMsg(err.message || 'Gagal menyimpan karyawan.');
    } finally {
      setSaving(false);
    }
  }

  function goFace() {
    const err = validateForm();
    if (err) {
      setErrorMsg(err);
      return;
    }
    setErrorMsg('');
    setStep('face');
  }

  const title = faceOnly
    ? `Pendaftaran Wajah · ${existing?.name}`
    : editing
      ? `Edit Karyawan · ${existing?.name}`
      : 'Tambah Karyawan Baru';

  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && !saving && onClose()}>
      <div className="modal" role="dialog" aria-modal="true">
        <div className="modal-head">
          <div>
            <h3>{title}</h3>
            <p>{step === 'form' ? 'Lengkapi data akun karyawan.' : 'Daftarkan wajah menggunakan kamera dalam aplikasi (tanpa aplikasi kamera bawaan).'}</p>
          </div>
          <button className="icon-btn" type="button" onClick={onClose} disabled={saving} aria-label="Tutup">
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="modal-body">
          {step === 'form' && (
            <div className="admin-form">
              <div className="form-grid">
                <div className="field-group">
                  <label>Nama lengkap</label>
                  <div className="input">
                    <Icon name="user" size={14} />
                    <input value={form.name} onChange={(e) => update('name', e.target.value)} placeholder="Contoh: Arya Rahman" />
                  </div>
                </div>
                <div className="field-group">
                  <label>Username</label>
                  <div className="input">
                    <Icon name="user" size={14} />
                    <input
                      value={form.username}
                      onChange={(e) => update('username', e.target.value)}
                      placeholder="arya.rahman"
                      autoCapitalize="none"
                      spellCheck="false"
                    />
                  </div>
                </div>
                <div className="field-group">
                  <label>Password {editing ? '(kosongkan jika tidak diubah)' : ''}</label>
                  <div className="input">
                    <Icon name="lock" size={14} />
                    <input
                      type="password"
                      value={form.password}
                      onChange={(e) => update('password', e.target.value)}
                      placeholder={editing ? '••••••' : 'Minimal 4 karakter'}
                      autoComplete="new-password"
                    />
                  </div>
                </div>
                <div className="field-group">
                  <label>Jenis akun</label>
                  <div className="input">
                    <Icon name="shield" size={14} />
                    <select value={form.role} onChange={(e) => update('role', e.target.value)}>
                      <option value="personal">Personal</option>
                      <option value="petugas">Petugas Absen</option>
                    </select>
                  </div>
                </div>
                <div className="field-group">
                  <label>NIP</label>
                  <div className="input">
                    <Icon name="calendar" size={14} />
                    <input value={form.nip} onChange={(e) => update('nip', e.target.value)} placeholder="19870213" />
                  </div>
                </div>
                <div className="field-group">
                  <label>Jabatan</label>
                  <div className="input">
                    <Icon name="shield" size={14} />
                    <input value={form.position} onChange={(e) => update('position', e.target.value)} placeholder="Mandor Panen" />
                  </div>
                </div>
                <div className="field-group">
                  <label>Departemen / afdeling</label>
                  <div className="input">
                    <Icon name="grid" size={14} />
                    <input value={form.department} onChange={(e) => update('department', e.target.value)} placeholder="Afdeling I · Seberuang" />
                  </div>
                </div>
                <div className="field-group">
                  <label>Pattern (opsional, ikut disinkronkan)</label>
                  <div className="input">
                    <Icon name="lock" size={14} />
                    <input value={form.pattern} onChange={(e) => update('pattern', e.target.value)} placeholder="Contoh: 1235789" />
                  </div>
                </div>
              </div>

              {errorMsg && <p className="form-error">{errorMsg}</p>}

              <div className="modal-actions">
                <button type="button" className="btn ghost" onClick={onClose} disabled={saving}>
                  Batal
                </button>
                {!editing && (
                  <button type="button" className="btn ghost" onClick={() => saveUser()} disabled={saving}>
                    {saving ? 'Menyimpan...' : 'Simpan Tanpa Wajah'}
                  </button>
                )}
                {editing && (
                  <button type="button" className="btn ghost" onClick={() => saveUser()} disabled={saving}>
                    {saving ? 'Menyimpan...' : 'Simpan Perubahan'}
                  </button>
                )}
                <button type="button" className="btn primary" onClick={goFace} disabled={saving}>
                  <Icon name="camera" size={14} />
                  {editing ? 'Daftarkan Ulang Wajah' : 'Lanjut Daftarkan Wajah'}
                </button>
              </div>
            </div>
          )}

          {step === 'face' && (
            <div className="face-step">
              {faceOnly && (
                <div className="face-user-bar">
                  <span className="av">{initials(existing?.name)}</span>
                  <div>
                    <strong>{existing?.name}</strong>
                    <span>
                      @{existing?.username} · {existing?.hasFace ? `${existing.faceCount} sampel tersimpan` : 'Belum ada wajah'}
                    </span>
                  </div>
                </div>
              )}
              <FaceEnrollCapture
                onReady={({ descriptors, avatar }) => saveUser({ faceDescriptors: descriptors, avatar })}
              />
              {errorMsg && <p className="form-error">{errorMsg}</p>}
              {saving && <p className="saving-note">Menyimpan data & wajah ke server...</p>}
              <div className="modal-actions">
                <button type="button" className="btn ghost" onClick={onClose} disabled={saving}>
                  Batal
                </button>
                {!faceOnly && (
                  <button type="button" className="btn ghost" onClick={() => setStep('form')} disabled={saving}>
                    Kembali ke Data
                  </button>
                )}
                {!faceOnly && editing && (
                  <button type="button" className="btn ghost" onClick={() => saveUser()} disabled={saving}>
                    Simpan Tanpa Ganti Wajah
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const NAV = [
  { key: 'overview', label: 'Ringkasan', icon: 'home', section: 'Utama' },
  { key: 'attendance', label: 'Kehadiran', icon: 'clock', section: 'Utama' },
  { key: 'employees', label: 'Karyawan', icon: 'users', section: 'Manajemen' },
  { key: 'sites', label: 'Shift & Lokasi', icon: 'pin', section: 'Manajemen' },
  { key: 'recap', label: 'Rekap & Ekspor', icon: 'download', section: 'Laporan' },
  { key: 'settings', label: 'Pengaturan', icon: 'settings', section: 'Sistem' },
];

const TITLES = {
  overview: ['Ringkasan', 'Kehadiran hari ini dan aktivitas terbaru di seluruh operasional'],
  attendance: ['Kehadiran', 'Log absen masuk & pulang dari aplikasi mobile'],
  employees: ['Karyawan', 'Master data karyawan dan pendaftaran wajah'],
  sites: ['Shift & Lokasi', 'Jadwal shift kerja dan titik geofence operasional'],
  recap: ['Rekap & Ekspor', 'Rekapitulasi bulanan dan unduhan payroll'],
  settings: ['Pengaturan', 'Endpoint API dan kebijakan keamanan absensi'],
};

export default function AdminApp() {
  const [tab, setTab] = useState('overview');
  const [theme, setTheme] = useState(readSavedTheme);
  const [users, setUsers] = useState([]);
  const [attendance, setAttendance] = useState([]);
  const [stats, setStats] = useState({ users: 0, withFace: 0, todayAttendance: 0, totalAttendance: 0 });
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [modal, setModal] = useState(null);
  const [toast, setToast] = useState(null);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  function toggleTheme() {
    setTheme(saveTheme(theme === 'dark' ? 'light' : 'dark'));
  }

  const notify = useCallback((msg, kind = 'info') => {
    setToast({ msg, kind });
    setTimeout(() => setToast(null), 3200);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [u, a, s] = await Promise.all([api.listUsers(), api.listAttendance('?limit=500'), api.stats()]);
      setUsers(u.users || []);
      setAttendance(a.attendance || []);
      setStats(s || { users: 0, withFace: 0, todayAttendance: 0, totalAttendance: 0 });
    } catch (err) {
      notify(`Gagal memuat data: ${err.message}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return users;
    return users.filter((u) =>
      [u.name, u.username, u.nip, u.department, u.position].some((v) => String(v || '').toLowerCase().includes(q))
    );
  }, [users, search]);

  const deviceCount = useMemo(() => {
    const set = new Set();
    for (const r of attendance) if (r.device) set.add(r.device);
    return set.size;
  }, [attendance]);

  async function handleDelete(user) {
    if (!window.confirm(`Hapus karyawan "${user.name}"? Data absensinya juga akan terhapus.`)) return;
    try {
      await api.deleteUser(user.id);
      notify('Karyawan dihapus.', 'success');
      loadAll();
    } catch (err) {
      notify(`Gagal menghapus: ${err.message}`, 'error');
    }
  }

  function handleLogout() {
    if (!window.confirm('Keluar dari dashboard admin di perangkat ini?')) return;
    try {
      localStorage.removeItem('absensi.session');
    } catch {
      // abaikan
    }
    window.location.reload();
  }

  const today = todayLocalStr();
  let section = '';
  const [title, subtitle] = TITLES[tab];

  return (
    <div className="admin-app">
      <aside className="admin-sidebar">
        <div className="brand">
          <img className="brand-logo" src={karyamasLogo} alt="Logo Karyamas" />
          <div>
            <strong>Absensi</strong>
            <span>Karyamas Plantation</span>
          </div>
        </div>

        <nav className="nav">
          {NAV.map((item) => {
            const head = item.section !== section ? <span className="nav-label" key={`s-${item.section}`}>{item.section}</span> : null;
            section = item.section;
            return [
              head,
              <button key={item.key} className={`nav-item ${tab === item.key ? 'active' : ''}`} onClick={() => setTab(item.key)}>
                <Icon name={item.icon} size={17} />
                {item.label}
                {item.key === 'employees' && <span className="count">{users.length}</span>}
                {item.key === 'attendance' && <span className="count">{stats.todayAttendance}</span>}
              </button>,
            ];
          })}
        </nav>

        <div className="sidebar-foot">
          <div className="sidebar-profile">
            <div className="admin-row">
              <span className="av">AD</span>
              <div>
                <strong>Admin HR</strong>
                <span>admin@karyamas.co.id</span>
              </div>
            </div>
            <button type="button" className="btn ghost sm logout-btn" onClick={handleLogout}>
              <Icon name="logout" size={13} />
              Keluar
            </button>
          </div>
        </div>
      </aside>

      <div className="admin-main">
        <header className="admin-topbar">
          <div className="crumb">
            <h1>{title}</h1>
            <p>{subtitle}</p>
          </div>
          <div className="top-right">
            <ThemeToggle theme={theme} onToggle={toggleTheme} />
            <span className="date-chip">
              <Icon name="calendar" size={14} />
              {formatDate(new Date().toISOString())}
            </span>
            <button className="icon-btn" type="button" onClick={loadAll} aria-label="Muat ulang" title="Muat ulang">
              <Icon name="refresh" size={16} />
            </button>
          </div>
        </header>

        <main className="admin-content">
          {tab === 'overview' && <OverviewPage users={users} attendance={attendance} stats={stats} today={today} />}
          {tab === 'attendance' && <AttendancePage users={users} attendance={attendance} onReload={loadAll} />}
          {tab === 'employees' && (
            <EmployeesPage
              users={filteredUsers}
              stats={stats}
              deviceCount={deviceCount}
              loading={loading}
              search={search}
              onSearch={setSearch}
              onAdd={() => setModal({ type: 'create' })}
              onFace={(user) => setModal({ type: 'face', user })}
              onEdit={(user) => setModal({ type: 'edit', user })}
              onDelete={handleDelete}
            />
          )}
          {tab === 'sites' && <SitesPage userCount={users.length} notify={notify} />}
          {tab === 'recap' && <RecapPage users={users} attendance={attendance} notify={notify} />}
          {tab === 'settings' && <SettingsPage notify={notify} />}
        </main>
      </div>

      {modal && (
        <UserModal
          key={`${modal.type}-${modal.user?.id || 'new'}`}
          modal={modal}
          onClose={() => setModal(null)}
          onSaved={() => {
            setModal(null);
            loadAll();
          }}
          notify={notify}
        />
      )}

      {toast && <div className={`toast admin-toast ${toast.kind}`}>{toast.msg}</div>}
    </div>
  );
}
