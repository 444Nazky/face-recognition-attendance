import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Icon from '../components/Icon.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import AdminLogin from './AdminLogin.jsx';
import EmployeeModal from './EmployeeModal.jsx';
import EnrollmentModal from './EnrollmentModal.jsx';

// Setiap halaman admin dimuat terpisah sesuai tab yang dibuka.
const OverviewPage = lazy(() => import('./pages/OverviewPage.jsx'));
const AttendancePage = lazy(() => import('./pages/AttendancePage.jsx'));
const EvidencePage = lazy(() => import('./pages/EvidencePage.jsx'));
const EmployeesPage = lazy(() => import('./pages/EmployeesPage.jsx'));
const SitesPage = lazy(() => import('./pages/SitesPage.jsx'));
const RecapPage = lazy(() => import('./pages/RecapPage.jsx'));
const SettingsPage = lazy(() => import('./pages/SettingsPage.jsx'));
const DevicesPage = lazy(() => import('./pages/DevicesPage.jsx'));
const AuditPage = lazy(() => import('./pages/AuditPage.jsx'));
import { adminApi, setOnUnauthorized } from '../lib/ts/adminApi.ts';
import { applyTheme, saveTheme } from '../lib/theme.js';
import karyamasLogo from '../../assets/karyamasv.svg';
import './corporate.css';

function formatDate(iso) {
  if (!iso) return '-';
  return new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
}
function todayLocalStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function readSavedTheme() {
  try { const saved = localStorage.getItem('absensi.theme'); if (saved === 'light' || saved === 'dark') return saved; } catch { /* ignore */ }
  return 'dark';
}
function hasPerm(session, perm) { return Boolean(session?.admin?.permissions?.includes(perm)); }

const NAV = [
  { key: 'overview', label: 'Ringkasan', icon: 'home', section: 'Utama', perm: 'attendance.read' },
  { key: 'attendance', label: 'Kehadiran', icon: 'clock', section: 'Utama', perm: 'attendance.read' },
  { key: 'evidence', label: 'Bukti Absensi', icon: 'camera', section: 'Utama', perm: 'attendance.read' },
  { key: 'employees', label: 'Karyawan & Biometrik', icon: 'users', section: 'Manajemen', perm: 'employees.read' },
  { key: 'devices', label: 'Perangkat', icon: 'server', section: 'Manajemen', perm: 'devices.read' },
  { key: 'sites', label: 'Lokasi', icon: 'pin', section: 'Manajemen', perm: 'employees.write' },
  { key: 'recap', label: 'Rekap', icon: 'download', section: 'Laporan', perm: 'attendance.read' },
  { key: 'audit', label: 'Audit Log', icon: 'list', section: 'Laporan', perm: 'audit.read' },
  { key: 'settings', label: 'Pengaturan', icon: 'settings', section: 'Sistem', perm: null },
];
const TITLES = {
  overview: ['Ringkasan', 'Kehadiran dan aktivitas karyawan'],
  attendance: ['Kehadiran', 'Log absen masuk & pulang dari aplikasi mobile'],
  evidence: ['Bukti Absensi', 'Galeri foto bukti absensi karyawan'],
  employees: ['Karyawan & Biometrik', 'Data karyawan dan enrollment wajah tersupervisi'],
  devices: ['Perangkat', 'Registrasi, approval, revocation terminal Android'],
  sites: ['Lokasi', 'Titik geofence operasional'],
  recap: ['Rekap', 'Rekapitulasi bulanan'],
  audit: ['Audit Log', 'Jejak aktivitas admin dan perangkat'],
  settings: ['Pengaturan', 'Endpoint API dan informasi sistem'],
};

export default function AdminApp() {
  const [session, setSession] = useState(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [tab, setTab] = useState('overview');
  const [theme, setTheme] = useState(readSavedTheme);
  const [employees, setEmployees] = useState([]);
  const [attendance, setAttendance] = useState([]);
  const [stats, setStats] = useState({ users: 0, withFace: 0, todayAttendance: 0, totalAttendance: 0 });
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [modal, setModal] = useState(null);
  const [toast, setToast] = useState(null);

  useEffect(() => { applyTheme(theme); }, [theme]);
  function toggleTheme() { setTheme(saveTheme(theme === 'dark' ? 'light' : 'dark')); }
  const notify = useCallback((msg, kind = 'info') => { setToast({ msg, kind }); setTimeout(() => setToast(null), 3200); }, []);

  useEffect(() => {
    setOnUnauthorized(() => { setSession(null); setOnUnauthorized(null); });
    adminApi.session()
      .then((s) => setSession(s))
      .catch(() => {})
      .finally(() => setCheckingSession(false));
    return () => setOnUnauthorized(null);
  }, []);

  const loadAll = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [e, a] = await Promise.all([adminApi.listEmployees(), adminApi.listAttendance(500)]);
      setEmployees(e.employees || []);
      setAttendance(a.attendance || []);
      if (hasPerm(session, 'attendance.read')) {
        try { setStats(await adminApi.stats()); } catch { /* operator may not have attendance.read */ }
      }
    } catch (err) {
      if (err.status !== 401) notify(`Gagal memuat data: ${err.message}`, 'error');
    } finally { setLoading(false); }
  }, [session, notify]);

  useEffect(() => { loadAll(); }, [loadAll]);

  // Muat ulang data saat membuka tab Kehadiran agar absensi hasil sinkron mobile langsung tampil.
  useEffect(() => {
    if ((tab === 'attendance' || tab === 'evidence') && session) loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  useEffect(() => {
    if (!session || (tab !== 'attendance' && tab !== 'evidence')) return undefined;
    const id = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') loadAll();
    }, 10000);
    return () => clearInterval(id);
  }, [session, tab, loadAll]);

  const visibleNav = useMemo(() => NAV.filter((item) => !item.perm || hasPerm(session, item.perm)), [session]);
  useEffect(() => {
    if (visibleNav.length && !visibleNav.some((n) => n.key === tab)) setTab(visibleNav[0].key);
  }, [visibleNav, tab]);

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return employees;
    return employees.filter((u) => [u.name, u.employeeId, u.nip, u.department, u.kemandoran, u.position, u.username].some((v) => String(v || '').toLowerCase().includes(q)));
  }, [employees, search]);

  async function handleLogout() {
    if (!window.confirm('Keluar dari dashboard admin di perangkat ini?')) return;
    try { await adminApi.logout(); } catch { /* ignore */ }
    setSession(null);
  }
  async function handleToggleActive(user) {
    const next = !user.active;
    if (!window.confirm(`${next ? 'Aktifkan' : 'Nonaktifkan'} karyawan ${user.name}?`)) return;
    try { await adminApi.updateEmployee(user.id, { active: next }); notify(`Karyawan ${next ? 'diaktifkan' : 'dinonaktifkan'}.`, 'success'); await loadAll(); }
    catch (err) { notify(`Gagal mengubah status: ${err.message}`, 'error'); }
  }
  async function handleDelete(user) {
    const label = `${user.name} - ${user.employeeId || user.username}`;
    if (!window.confirm(`Yakin ingin menghapus (${label})?`)) return;
    try { await adminApi.deleteEmployee(user.id); notify(`Karyawan ${user.name} dihapus.`, 'success'); await loadAll(); }
    catch (err) { notify(`Gagal menghapus karyawan: ${err.message}`, 'error'); }
  }

  if (checkingSession) return <div style={{ padding: 32 }}>Memeriksa sesi admin...</div>;
  if (!session) return <AdminLogin onLogin={(s) => { setSession(s); notify('Login berhasil.', 'success'); }} />;

  const today = todayLocalStr();
  let section = '';
  const [title, subtitle] = TITLES[tab] || ['Dashboard', ''];

  return (
    <div className="admin-app">
      <aside className="admin-sidebar">
        <div className="brand"><img className="brand-logo" src={karyamasLogo} alt="Logo Karyamas" /><div><strong>Absensi</strong><span>Dashboard Admin</span></div></div>
        <nav className="nav">
          {visibleNav.map((item) => {
            const head = item.section !== section ? <span className="nav-label" key={`s-${item.section}`}>{item.section}</span> : null;
            section = item.section;
            return [
              head,
              <button key={item.key} className={`nav-item ${tab === item.key ? 'active' : ''}`} onClick={() => setTab(item.key)}>
                <Icon name={item.icon} size={17} />{item.label}
                {item.key === 'employees' && hasPerm(session, 'employees.read') && <span className="count">{employees.length}</span>}
                {item.key === 'attendance' && <span className="count">{stats.todayAttendance}</span>}
              </button>,
            ];
          })}
        </nav>
        <div className="sidebar-foot">
          <div className="sidebar-profile">
            <div className="admin-row">
              <span className="av">{session.admin.email.slice(0, 2).toUpperCase()}</span>
              <div><strong>{session.admin.role}</strong><span>{session.admin.email}</span></div>
            </div>
            <button type="button" className="btn ghost sm logout-btn" onClick={handleLogout}><Icon name="logout" size={13} /> Keluar</button>
          </div>
        </div>
      </aside>

      <div className="admin-main">
        <header className="admin-topbar">
          <div className="crumb"><h1>{title}</h1><p>{subtitle}</p></div>
          {tab === 'employees' && hasPerm(session, 'employees.write') && (
            <button className="btn primary top-action" type="button" onClick={() => setModal({ type: 'create' })}><Icon name="plus" size={15} /> Tambah Karyawan</button>
          )}
          <div className="top-right">
            <ThemeToggle theme={theme} onToggle={toggleTheme} />
            <span className="date-chip"><Icon name="calendar" size={14} />{formatDate(new Date().toISOString())}</span>
            <button className="icon-btn" type="button" onClick={loadAll} aria-label="Muat ulang" title="Muat ulang"><Icon name="refresh" size={16} /></button>
          </div>
        </header>

        <main className="admin-content">
          <Suspense fallback={<div style={{ padding: 24 }}>Memuat halaman...</div>}>
            {tab === 'overview' && <OverviewPage users={employees} attendance={attendance} stats={stats} today={today} />}
            {tab === 'attendance' && <AttendancePage users={employees} attendance={attendance} onOpenEvidence={() => setTab('evidence')} />}
            {tab === 'evidence' && <EvidencePage users={employees} attendance={attendance} />}
            {tab === 'employees' && (
              <EmployeesPage
                users={filteredUsers} stats={stats} loading={loading} search={search} onSearch={setSearch}
                onEnroll={(u) => setModal({ type: 'enroll', user: u })}
                onEdit={(u) => setModal({ type: 'edit', user: u })}
                onToggleActive={handleToggleActive}
                onDelete={handleDelete}
                canWrite={hasPerm(session, 'employees.write')}
                canEnroll={hasPerm(session, 'enrollment.write')}
              />
            )}
            {tab === 'devices' && <DevicesPage canManage={hasPerm(session, 'devices.manage')} notify={notify} onChanged={loadAll} />}
            {tab === 'sites' && <SitesPage userCount={employees.length} notify={notify} />}
            {tab === 'recap' && <RecapPage users={employees} attendance={attendance} notify={notify} />}
            {tab === 'audit' && <AuditPage />}
            {tab === 'settings' && <SettingsPage notify={notify} session={session} />}
          </Suspense>
        </main>
      </div>

      {modal?.type === 'create' || modal?.type === 'edit' ? (
        <EmployeeModal
          employee={modal.user}
          notify={notify}
          onClose={() => setModal(null)}
          onSaved={(saved, wasEditing) => {
            setModal(null);
            loadAll();
            if (!wasEditing && saved && saved.active !== false && hasPerm(session, 'enrollment.write')) {
              setModal({ type: 'enroll', user: saved });
            }
          }}
        />
      ) : null}
      {modal?.type === 'enroll' ? (
        <EnrollmentModal employee={modal.user} notify={notify} onClose={() => setModal(null)} onDone={loadAll} />
      ) : null}
      {toast && <div className={`toast admin-toast ${toast.kind}`}>{toast.msg}</div>}
    </div>
  );
}
