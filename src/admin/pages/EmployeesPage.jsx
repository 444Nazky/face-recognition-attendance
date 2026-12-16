import Icon from '../../components/Icon.jsx';

function initials(name = '') {
  return name.split(' ').filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('') || '?';
}

const AV_COLORS = ['', 'green', 'amber', 'purple', 'teal', 'pink'];

export default function EmployeesPage({ users, stats, deviceCount, loading, search, onSearch, onAdd, onFace, onEdit, onDelete }) {
  return (
    <>
      <div className="kpi-grid">
        <div className="card card-pad kpi"><b>{stats.users}</b><span>Total karyawan</span></div>
        <div className="card card-pad kpi"><b>{stats.users}</b><span>Akun aktif</span></div>
        <div className="card card-pad kpi"><b>{deviceCount}</b><span>Perangkat terikat</span></div>
        <div className="card card-pad kpi"><b>{stats.withFace}</b><span>Wajah terdaftar</span></div>
      </div>

      <div className="card card-pad filters">
        <div className="filter-grid">
          <label className="control grow-control">
            <Icon name="search" size={14} />
            <input type="search" value={search} onChange={(e) => onSearch(e.target.value)} placeholder="Cari NIP atau nama..." aria-label="Cari karyawan" />
          </label>
          <button className="btn primary" type="button" onClick={onAdd}><Icon name="plus" size={15} /> Tambah Karyawan</button>
        </div>
      </div>

      <div className="card">
        <div className="card-head card-pad-b">
          <div><h3>Master data karyawan</h3><p>{users.length} karyawan ditampilkan · data wajah disimpan sebagai face descriptor</p></div>
          <span className="badge ok">{stats.withFace} wajah aktif</span>
        </div>
        <div className="table-wrap">
          {users.length === 0 ? (
            <div className="table-empty">
              {loading ? (<><span className="spinner dark" /><span>Memuat data...</span></>) : (<><Icon name="users" size={26} /><strong>Belum ada karyawan</strong><span>Klik "Tambah Karyawan" untuk membuat akun dan mendaftarkan wajah.</span></>)}
            </div>
          ) : (
            <table className="table">
              <thead><tr><th>Karyawan</th><th>NIP</th><th>Jabatan / departemen</th><th>Jenis akun</th><th>Wajah</th><th style={{ textAlign: 'right' }}>Aksi</th></tr></thead>
              <tbody>
                {users.map((u, idx) => (
                  <tr key={u.id}>
                    <td><div className="emp"><span className={`av ${AV_COLORS[idx % AV_COLORS.length]}`}>{u.avatar ? <img src={u.avatar} alt={u.name} /> : initials(u.name)}</span><div><strong>{u.name}</strong><span>@{u.username}</span></div></div></td>
                    <td className="num">{u.nip || '—'}</td>
                    <td><div className="emp-sub"><strong>{u.position || '—'}</strong><span>{u.department || '—'}</span></div></td>
                    <td><span className={`badge ${u.role === 'petugas' ? 'wfa' : 'leave'}`}>{u.role === 'petugas' ? 'Petugas Absen' : 'Personal'}</span></td>
                    <td>{u.hasFace ? <span className="badge ok">Terdaftar · {u.faceCount}</span> : <span className="badge no">Belum</span>}</td>
                    <td>
                      <div className="row-actions">
                        <button type="button" className="btn sm ghost" onClick={() => onFace(u)} title="Daftarkan / perbarui wajah"><Icon name="camera" size={13} />{u.hasFace ? 'Perbarui Wajah' : 'Daftarkan Wajah'}</button>
                        <button type="button" className="btn sm ghost" onClick={() => onEdit(u)} title="Edit karyawan"><Icon name="edit" size={13} /></button>
                        <button type="button" className="btn sm danger" onClick={() => onDelete(u)} title="Hapus karyawan"><Icon name="trash" size={13} /></button>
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
