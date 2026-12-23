import Icon from '../../components/Icon.jsx';

function initials(name = '') {
  return name.split(' ').filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('') || '?';
}
const AV_COLORS = ['', 'green', 'amber', 'purple', 'teal', 'pink'];

export default function EmployeesPage({ users, stats, loading, search, onSearch, onEnroll, onEdit, onToggleActive, onDelete, canWrite, canEnroll }) {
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
        </div>
        <div className="table-wrap">
          {users.length === 0 ? (
            <div className="table-empty">
              {loading ? (<><span className="spinner dark" /><span>Memuat data...</span></>) : (<><Icon name="users" size={26} /><strong>Belum ada karyawan</strong><span>Klik "Tambah Karyawan" untuk menambahkan data karyawan.</span></>)}
            </div>
          ) : (
            <table className="table">
              <thead><tr><th>Karyawan</th><th>Employee ID / NIP</th><th>Kebun/Divisi</th><th>Kemandoran</th><th>Jabatan</th><th>Status</th><th style={{ textAlign: 'right' }}>Aksi</th></tr></thead>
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
                      <div className="row-actions">
                        {canEnroll && <button type="button" className="btn sm ghost" onClick={() => onEnroll(u)} title="Scan ulang wajah"><Icon name="camera" size={13} />Scan ulang</button>}
                        {canWrite && <button type="button" className="btn sm ghost" onClick={() => onEdit(u)} title="Edit karyawan" aria-label="Edit karyawan"><Icon name="edit" size={13} /></button>}
                        {canWrite && <button type="button" className="btn sm ghost" onClick={() => onToggleActive(u)} title={u.active ? 'Nonaktifkan' : 'Aktifkan'}>{u.active ? 'Nonaktifkan' : 'Aktifkan'}</button>}
                        {canWrite && !u.active && <button type="button" className="btn sm danger" onClick={() => onDelete(u)} title="Hapus karyawan" aria-label="Hapus karyawan"><Icon name="trash" size={13} /></button>}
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
