import { useEffect, useMemo, useState, useCallback } from 'react';
import Icon from '../components/Icon.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import FaceEnrollCapture from './FaceEnrollCapture.jsx';
import { api } from '../lib/api.js';
import { applyTheme, getTheme, saveTheme } from '../lib/theme.js';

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

function formatTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function todayLocalStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const AV_COLORS = ['', 'green', 'amber', 'purple', 'teal', 'pink'];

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
        notify(faceOnly || faceDescriptors ? 'Data pengguna & wajah berhasil disimpan.' : 'Data pengguna berhasil diperbarui.', 'success');
      } else {
        await api.createUser({
          ...form,
          faceDescriptors: faceDescriptors || [],
          avatar: avatar || '',
        });
        notify(faceDescriptors?.length ? 'Pengguna baru & wajah berhasil didaftarkan.' : 'Pengguna baru berhasil didaftarkan (belum ada wajah).', 'success');
      }
      onSaved();
    } catch (err) {
      setErrorMsg(err.message || 'Gagal menyimpan pengguna.');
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
      ? `Edit Pengguna · ${existing?.name}`
      : 'Tambah Pengguna Baru';

  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && !saving && onClose()}>
      <div className="modal" role="dialog" aria-modal="true">
        <div className="modal-head">
          <div>
            <h3>{title}</h3>
            <p>{step === 'form' ? 'Lengkapi data akun pengguna.' : 'Daftarkan wajah menggunakan kamera dalam aplikasi (tanpa aplikasi kamera bawaan).'}</p>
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
                    <input value={form.position} onChange={(e) => update('position', e.target.value)} placeholder="Product Designer" />
                  </div>
                </div>
                <div className="field-group">
                  <label>Departemen</label>
                  <div className="input">
                    <Icon name="grid" size={14} />
                    <input value={form.department} onChange={(e) => update('department', e.target.value)} placeholder="Divisi Kreatif" />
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

export default function AdminApp() {
  const [tab, setTab] = useState('users');
  const [theme, setTheme] = useState(getTheme);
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
      const [u, a, s] = await Promise.all([api.listUsers(), api.listAttendance('?limit=200'), api.stats()]);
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

  async function handleDelete(user) {
    if (!window.confirm(`Hapus pengguna "${user.name}"? Data absensinya juga akan terhapus.`)) return;
    try {
      await api.deleteUser(user.id);
      notify('Pengguna dihapus.', 'success');
      loadAll();
    } catch (err) {
      notify(`Gagal menghapus: ${err.message}`, 'error');
    }
  }

  const today = todayLocalStr();

  return (
    <div className="admin-app">
      <aside className="admin-sidebar">
        <div className="brand">
          <div className="brandmark">A</div>
          <div>
            <strong>Absensi HR</strong>
            <span>Admin Dashboard</span>
          </div>
        </div>

        <nav className="nav">
          <span className="nav-label">Manajemen</span>
          <button className={`nav-item ${tab === 'users' ? 'active' : ''}`} onClick={() => setTab('users')}>
            <Icon name="users" size={17} />
            Pengguna
            <span className="count">{users.length}</span>
          </button>
          <button className={`nav-item ${tab === 'attendance' ? 'active' : ''}`} onClick={() => setTab('attendance')}>
            <Icon name="clock" size={17} />
            Kehadiran
            <span className="count">{stats.todayAttendance}</span>
          </button>
          <span className="nav-label">Sistem</span>
          <div className="nav-item static">
            <Icon name="server" size={17} />
            Sinkronisasi Manual
          </div>
        </nav>

        <div className="sidebar-foot">
          <div className="server-mini">
            <span className="dot" />
            <div>
              <strong>Server intranet</strong>
              <span>{window.location.host || '192.168.1.123:8081'}</span>
            </div>
          </div>
          <div className="admin-row">
            <span className="av">AD</span>
            <div>
              <strong>Admin HR</strong>
              <span>Super Admin</span>
            </div>
            <Icon name="shield" size={15} />
          </div>
        </div>
      </aside>

      <div className="admin-main">
        <header className="admin-topbar">
          <div className="crumb">
            <h1>{tab === 'users' ? 'Pengguna & Pendaftaran Wajah' : 'Log Kehadiran'}</h1>
            <p>
              {tab === 'users'
                ? 'Daftarkan pengguna baru sekaligus wajahnya untuk dikenali sistem'
                : 'Riwayat absen masuk & pulang yang dikirim aplikasi mobile'}
            </p>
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
          <div className="stat-grid">
            <div className="stat card">
              <div className="stat-top">
                <span className="stat-ic blue">
                  <Icon name="users" size={16} />
                </span>
              </div>
              <b>{stats.users}</b>
              <span>Total pengguna</span>
            </div>
            <div className="stat card">
              <div className="stat-top">
                <span className="stat-ic green">
                  <Icon name="camera" size={16} />
                </span>
              </div>
              <b>{stats.withFace}</b>
              <span>Wajah terdaftar</span>
            </div>
            <div className="stat card">
              <div className="stat-top">
                <span className="stat-ic amber">
                  <Icon name="clock" size={16} />
                </span>
              </div>
              <b>{stats.todayAttendance}</b>
              <span>Log absensi hari ini</span>
            </div>
            <div className="stat card">
              <div className="stat-top">
                <span className="stat-ic purple">
                  <Icon name="grid" size={16} />
                </span>
              </div>
              <b>{stats.totalAttendance}</b>
              <span>Total log absensi</span>
            </div>
          </div>

          {tab === 'users' && (
            <>
              <div className="card card-pad filters">
                <label className="control grow-control">
                  <Icon name="search" size={14} />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Cari nama, username, NIP..."
                    aria-label="Cari pengguna"
                  />
                </label>
                <button className="btn primary" type="button" onClick={() => setModal({ type: 'create' })}>
                  <Icon name="userPlus" size={15} />
                  Tambah Pengguna
                </button>
              </div>

              <div className="card">
                <div className="card-head card-pad-b">
                  <div>
                    <h3>Master data pengguna</h3>
                    <p>{filteredUsers.length} pengguna ditampilkan · data wajah disimpan sebagai face descriptor</p>
                  </div>
                  <span className="badge ok">{stats.withFace} wajah aktif</span>
                </div>
                <div className="table-wrap">
                  {filteredUsers.length === 0 ? (
                    <div className="table-empty">
                      {loading ? (
                        <>
                          <span className="spinner dark" />
                          <span>Memuat data...</span>
                        </>
                      ) : (
                        <>
                          <Icon name="users" size={26} />
                          <strong>Belum ada pengguna</strong>
                          <span>Klik "Tambah Pengguna" untuk membuat akun dan mendaftarkan wajah.</span>
                        </>
                      )}
                    </div>
                  ) : (
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Pengguna</th>
                          <th>NIP</th>
                          <th>Jabatan / Departemen</th>
                          <th>Jenis Akun</th>
                          <th>Wajah</th>
                          <th style={{ textAlign: 'right' }}>Aksi</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredUsers.map((u, idx) => (
                          <tr key={u.id}>
                            <td>
                              <div className="emp">
                                <span className={`av ${AV_COLORS[idx % AV_COLORS.length]}`}>
                                  {u.avatar ? <img src={u.avatar} alt={u.name} /> : initials(u.name)}
                                </span>
                                <div>
                                  <strong>{u.name}</strong>
                                  <span>@{u.username}</span>
                                </div>
                              </div>
                            </td>
                            <td className="num">{u.nip || '—'}</td>
                            <td>
                              <div className="emp-sub">
                                <strong>{u.position || '—'}</strong>
                                <span>{u.department || '—'}</span>
                              </div>
                            </td>
                            <td>
                              <span className={`badge ${u.role === 'petugas' ? 'wfa' : 'leave'}`}>
                                {u.role === 'petugas' ? 'Petugas Absen' : 'Personal'}
                              </span>
                            </td>
                            <td>
                              {u.hasFace ? (
                                <span className="badge ok">Terdaftar · {u.faceCount}</span>
                              ) : (
                                <span className="badge no">Belum</span>
                              )}
                            </td>
                            <td>
                              <div className="row-actions">
                                <button
                                  type="button"
                                  className="btn sm ghost"
                                  onClick={() => setModal({ type: 'face', user: u })}
                                  title="Daftarkan / perbarui wajah"
                                >
                                  <Icon name="camera" size={13} />
                                  {u.hasFace ? 'Perbarui Wajah' : 'Daftarkan Wajah'}
                                </button>
                                <button
                                  type="button"
                                  className="btn sm ghost"
                                  onClick={() => setModal({ type: 'edit', user: u })}
                                  title="Edit pengguna"
                                >
                                  <Icon name="edit" size={13} />
                                </button>
                                <button
                                  type="button"
                                  className="btn sm danger"
                                  onClick={() => handleDelete(u)}
                                  title="Hapus pengguna"
                                >
                                  <Icon name="trash" size={13} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            </>
          )}

          {tab === 'attendance' && (
            <div className="card">
              <div className="card-head card-pad-b">
                <div>
                  <h3>Log kehadiran</h3>
                  <p>{attendance.length} record terbaru dari aplikasi mobile</p>
                </div>
                <button className="btn ghost sm" type="button" onClick={loadAll}>
                  <Icon name="refresh" size={13} />
                  Muat ulang
                </button>
              </div>
              <div className="table-wrap">
                {attendance.length === 0 ? (
                  <div className="table-empty">
                    <Icon name="clock" size={26} />
                    <strong>Belum ada log kehadiran</strong>
                    <span>Absensi dari aplikasi mobile akan muncul di sini setelah login & scan wajah.</span>
                  </div>
                ) : (
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Pengguna</th>
                        <th>Jenis</th>
                        <th>Tanggal</th>
                        <th>Waktu</th>
                        <th>Skor Wajah</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {attendance.map((a) => (
                        <tr key={a.id}>
                          <td>
                            <div className="emp">
                              <span className="av green">{initials(a.name)}</span>
                              <div>
                                <strong>{a.name}</strong>
                                <span>@{a.username}</span>
                              </div>
                            </div>
                          </td>
                          <td>
                            <span className={`badge ${a.type === 'in' ? 'ok' : 'wfa'}`}>
                              {a.type === 'in' ? 'Masuk' : 'Pulang'}
                            </span>
                          </td>
                          <td className="num">{a.date === today ? `${a.date} (hari ini)` : a.date}</td>
                          <td className="num">{formatTime(a.timestamp)}</td>
                          <td className="num">{a.matchScore != null ? `${a.matchScore}%` : '—'}</td>
                          <td>
                            <span className="badge ok">Tersimpan</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}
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
