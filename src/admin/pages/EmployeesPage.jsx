import Icon from '../../components/Icon.jsx';

function initials(name = '') {
  return name.split(' ').filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('') || '?';
}

const AV_COLORS = ['', 'green', 'amber', 'purple', 'teal', 'pink'];

export default function EmployeesPage({ users, stats, loading, search, onSearch, onFace, onEdit, onDelete }) {
  return (
    <>
      <div className="kpi-grid cols-2">
        <div className="card card-pad kpi admin-kpi">
          <span className="admin-kpi-ic blue"><Icon name="users" size={18} /></span>
          <div>
            <b>{stats.users}</b>
            <span>Total karyawan</span>
          </div>
        </div>
        <div className="card card-pad kpi admin-kpi">
          <span className="admin-kpi-ic emerald"><Icon name="camera" size={18} /></span>
          <div>
            <b>{stats.withFace}</b>
            <span>Wajah terdaftar</span>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="emp-toolbar card-pad-b">
          <label className="control grow-control">
            <Icon name="search" size={14} />
            <input
              type="search"
              value={search}
              onChange={(e) => onSearch(e.target.value)}
              placeholder="Cari NIP atau nama..."
              aria-label="Cari karyawan"
            />
          </label>
          <span className="badge ok emp-face-badge">
            <Icon name="camera" size={12} />
            {stats.withFace} wajah aktif
          </span>
        </div>
        <div className="table-wrap">
          {users.length === 0 ? (
            <div className="table-empty">
              {loading ? (<><span className="spinner dark" /><span>Memuat data...</span></>) : (<><Icon name="users" size={26} /><strong>Belum ada karyawan</strong><span>Klik "Tambah Karyawan" untuk membuat akun dan mendaftarkan wajah.</span></>)}
            </div>
          ) : (
            <table className="table">
              <thead><tr><th>Karyawan</th><th>NIP / ID</th><th>Departemen</th><th>Status wajah</th><th style={{ textAlign: 'right' }}>Aksi</th></tr></thead>
              <tbody>
                {users.map((u, idx) => (
                  <tr key={u.id}>
                    <td><div className="emp"><span className={`av ${AV_COLORS[idx % AV_COLORS.length]}`}>{u.avatar ? <img src={u.avatar} alt={u.name} /> : initials(u.name)}</span><div><strong>{u.name}</strong><span>@{u.username}</span></div></div></td>
                    <td className="num">{u.nip || '—'}</td>
                    <td>{u.department || '—'}</td>
                    <td>
                      {u.hasFace
                        ? <span className="badge ok"><i className="badge-dot" />Terdaftar</span>
                        : <span className="badge leave">Belum terdaftar</span>}
                    </td>
                    <td>
                      <div className="row-actions">
                        <button type="button" className="btn sm ghost" onClick={() => onFace(u)} title="Pendaftaran wajah"><Icon name="camera" size={13} />Pendaftaran Wajah</button>
                        <button type="button" className="btn sm ghost" onClick={() => onEdit(u)} title="Edit karyawan" aria-label="Edit karyawan"><Icon name="edit" size={13} /></button>
                        <button type="button" className="btn sm danger" onClick={() => onDelete(u)} title="Hapus karyawan" aria-label="Hapus karyawan"><Icon name="trash" size={13} /></button>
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
