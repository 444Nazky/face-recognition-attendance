import { useMemo, useState } from 'react';
import Icon from '../../components/Icon.jsx';

function todayStr(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function monthStart(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

export default function RecapPage({ users, attendance, notify }) {
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(todayStr());

  const rows = useMemo(() => {
    return users.map((u) => {
      const mine = attendance.filter(
        (r) => r.username === u.username && String(r.date) >= from && String(r.date) <= to
      );
      const inDays = new Set(mine.filter((r) => r.type === 'in').map((r) => r.date));
      return { user: u, days: inDays.size, logs: mine.length };
    });
  }, [users, attendance, from, to]);

  const totals = useMemo(
    () => rows.reduce((s, r) => ({ days: s.days + r.days, logs: s.logs + r.logs }), { days: 0, logs: 0 }),
    [rows]
  );

  const periodLabel = from === to ? from : `${from} s.d. ${to}`;

  async function exportXlsx() {
    try {
      const XLSX = await import('xlsx');
      const sheet = rows.map((r, i) => ({
        No: i + 1,
        Nama: r.user.name,
        Username: r.user.username,
        NIP: r.user.nip || '',
        'Kebun/Divisi': r.user.department || '',
        Kemandoran: r.user.kemandoran || '',
        Jabatan: r.user.position || '',
        'Hari hadir': r.days,
        'Total log': r.logs,
      }));
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(XLSX.utils.json_to_sheet(sheet), `Rekap ${periodLabel}`);
      XLSX.writeFile(wb, `rekap-absensi-${from}_${to}.xlsx`);
      notify('Berkas rekap berhasil diunduh.', 'success');
    } catch (err) {
      notify(`Gagal mengekspor: ${err.message}`, 'error');
    }
  }

  return (
    <>
      <div className="kpi-grid cols-2">
        <div className="card card-pad kpi"><b>{totals.days}</b><span>Total hari hadir</span></div>
        <div className="card card-pad kpi"><b>{totals.logs}</b><span>Total log</span></div>
      </div>

      <div className="card card-pad filters">
        <div className="filter-grid">
          <div className="field-group">
            <label>Dari tanggal</label>
            <div className="input"><Icon name="calendar" size={14} /><input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></div>
          </div>
          <div className="field-group">
            <label>Sampai tanggal</label>
            <div className="input"><Icon name="calendar" size={14} /><input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></div>
          </div>
          <button className="btn primary" type="button" onClick={exportXlsx}><Icon name="download" size={14} /> Ekspor .xlsx</button>
        </div>
      </div>

      <div className="card">
        <div className="card-head card-pad-b"><div><h3>Rekap payroll {periodLabel}</h3><p>{rows.length} karyawan · dihitung dari log aktual</p></div></div>
        <div className="table-wrap">
          {rows.length === 0 ? (
            <div className="table-empty"><Icon name="users" size={26} /><strong>Belum ada karyawan</strong></div>
          ) : (
            <table className="table">
              <thead><tr><th>Karyawan</th><th>NIP</th><th>Hari hadir</th><th>Total log</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.user.id}>
                    <td><strong>{r.user.name}</strong></td>
                    <td className="num">{r.user.nip || '-'}</td>
                    <td className="num">{r.days}</td>
                    <td className="num">{r.logs}</td>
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
