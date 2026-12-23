import Icon from '../../components/Icon.jsx';

function initials(name = '') {
  return name.split(' ').filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('') || '?';
}
const AV_COLORS = ['', 'green', 'amber', 'purple', 'teal', 'pink'];
const ENROLL_LABEL = { approved: 'Approved', not_enrolled: 'Belum terdaftar', pending: 'Menunggu' };

export default function EmployeesPage({ users, stats, loading, search, onSearch, onEnroll, onEdit, onHistory, onToggleActive, canWrite, canEnroll }) {
  return (
    <>
      <div className="kpi-grid cols-2">
        <div className="card card-pad kpi admin-kpi">
          <span className="admin-kpi-ic blue"><Icon name="users" size={18} /></span>
          <div><b>{stats.users}</b><span>Total karyawan aktif</span></div>
        </div>
        <div className="card card-pad kpi admin-kpi">
          <span className="admin-kpi-ic emerald"><Icon name="camera" size={18} /></span>
          <div><b>{stats.withFace}</b><span>Template approved aktif</span></div>
        </div>
      </div>

      <div className="card">
        <div className="emp-toolbar card-pad-b">
          <label className="control grow-control">
            <Icon name="search" size={14} />
            <input type="search" value={search} onChange={(e) => onSearch(e.target.value)} placeholder="Cari Employee ID, NIP, nama..." aria-label="Cari karyawan" />
          </label>
          <span className="badge ok emp-face-badge"><Icon name="camera" size={12} />{stats.withFace} template aktif</span>
        </div>
        <div className="table-wrap">
          {users.length === 0 ? (
            <div className="table-empty">
              {loading ? (<><span className="spinner dark" /><span>Memuat data...</span></>) : (<><Icon name="users" size={26} /><strong>Belum ada karyawan</strong><span>Klik "Tambah Karyawan" untuk menambahkan data karyawan.</span></>)}
            </div>
          ) : (
            <table className="table">
              <thead><tr><th>Karyawan</th><th>Employee ID / NIP</th><th>Kebun/Divisi</th><th>Kemandoran</th><th>Jabatan</th><th>Status</th><th>Biometrik</th><th style={{ textAlign: 'right' }}>Aksi</th></tr></thead>
              <tbody>
                {users.map((u, idx) => (
                  <tr key={u.id}>
                    <td><div className="emp"><span className={`av ${AV_COLORS[idx % AV_COLORS.length]}`}>{initials(u.name)}</span><div><strong>{u.name}</strong><span>@{u.username}</span></div></div></td>
                    <td className="num">{u.employeeId || '—'}<br /><span className="panel-sub">{u.nip || '—'}</span></td>
                    <td>{u.department || '—'}</td>
                    <td>{u.kemandoran || '—'}</td>
                    <td>{u.position || '—'}</td>
                    <td>{u.active ? <span className="badge ok"><i className="badge-dot" />Aktif</span> : <span className="badge leave">Nonaktif</span>}</td>
                    <td>
                      {u.enrollmentStatus === 'approved'
                        ? <span className="badge ok"><i className="badge-dot" />Approved · v{u.currentTemplateVersion}</span>
                        : <span className="badge leave">{ENROLL_LABEL[u.enrollmentStatus] || u.enrollmentStatus}</span>}
                    </td>
                    <td>
                      <div className="row-actions">
                        {canEnroll && <button type="button" className="btn sm ghost" onClick={() => onEnroll(u)} title="Enrollment wajah tersupervisi"><Icon name="camera" size={13} />Enrollment</button>}
                        <button type="button" className="btn sm ghost" onClick={() => onHistory(u)} title="Riwayat consent & template" aria-label="Riwayat"><Icon name="clock" size={13} /></button>
                        {canWrite && <button type="button" className="btn sm ghost" onClick={() => onEdit(u)} title="Edit karyawan" aria-label="Edit karyawan"><Icon name="edit" size={13} /></button>}
                        {canWrite && <button type="button" className="btn sm ghost" onClick={() => onToggleActive(u)} title={u.active ? 'Nonaktifkan' : 'Aktifkan'}>{u.active ? 'Nonaktifkan' : 'Aktifkan'}</button>}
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
  );
}
