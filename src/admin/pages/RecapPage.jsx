import { useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import Icon from '../../components/Icon.jsx';
import { minutesFromIso, minutesFromTimeStr } from '../../lib/office.js';

function monthKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function formatHours(minutes) {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return `${h} j ${m} mnt`;
}

export default function RecapPage({ users, attendance, notify }) {
  const [month, setMonth] = useState(monthKey());
  const [lateTol, setLateTol] = useState(15);

  const rows = useMemo(() => {
    const lateLimit = minutesFromTimeStr('08:00') + Number(lateTol || 0);
    return users.map((u) => {
      const mine = attendance.filter((r) => r.username === u.username && String(r.date).startsWith(month));
      const inDays = new Set(mine.filter((r) => r.type === 'in').map((r) => r.date));
      const pairs = [];
      for (const day of inDays) {
        const dayRecs = mine.filter((r) => r.date === day).sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
        const firstIn = dayRecs.find((r) => r.type === 'in');
        const lastOut = [...dayRecs].reverse().find((r) => r.type === 'out');
        let workMin = 0;
        if (firstIn && lastOut && lastOut.timestamp > firstIn.timestamp) {
          workMin = Math.round((new Date(lastOut.timestamp) - new Date(firstIn.timestamp)) / 60000);
        }
        pairs.push({ day, late: firstIn ? minutesFromIso(firstIn.timestamp) > lateLimit : false, workMin });
      }
      const lateDays = pairs.filter((p) => p.late).length;
      const workMin = pairs.reduce((s, p) => s + p.workMin, 0);
      return { user: u, days: inDays.size, late: lateDays, logs: mine.length, workMin };
    });
  }, [users, attendance, month, lateTol]);

  const totals = useMemo(
    () => rows.reduce((s, r) => ({ days: s.days + r.days, late: s.late + r.late, logs: s.logs + r.logs, workMin: s.workMin + r.workMin }), { days: 0, late: 0, logs: 0, workMin: 0 }),
    [rows]
  );

  function exportXlsx() {
    try {
      const sheet = rows.map((r, i) => ({
        No: i + 1,
        Nama: r.user.name,
        Username: r.user.username,
        NIP: r.user.nip || '',
        Departemen: r.user.department || '',
        'Hari hadir': r.days,
        Terlambat: r.late,
        'Total log': r.logs,
        'Total jam kerja': formatHours(r.workMin),
      }));
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(XLSX.utils.json_to_sheet(sheet), `Rekap ${month}`);
      XLSX.writeFile(wb, `rekap-absensi-${month}.xlsx`);
      notify('Berkas rekap berhasil diunduh.', 'success');
    } catch (err) {
      notify(`Gagal mengekspor: ${err.message}`, 'error');
    }
  }

  return (
    <>
      <div className="kpi-grid">
        <div className="card card-pad kpi"><b>{totals.days}</b><span>Total hari hadir</span></div>
        <div className="card card-pad kpi"><b>{formatHours(totals.workMin)}</b><span>Total jam kerja</span></div>
        <div className="card card-pad kpi"><b>{totals.late}</b><span>Keterlambatan</span></div>
        <div className="card card-pad kpi"><b>{totals.logs}</b><span>Total log</span></div>
      </div>

      <div className="card card-pad filters">
        <div className="filter-grid">
          <div className="field-group">
            <label>Periode bulan</label>
            <div className="input"><Icon name="calendar" size={14} /><input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></div>
          </div>
          <div className="field-group">
            <label>Toleransi telat (menit)</label>
            <div className="input"><Icon name="clock" size={14} /><input type="number" min={0} max={120} value={lateTol} onChange={(e) => setLateTol(e.target.value)} /></div>
          </div>
          <button className="btn primary" type="button" onClick={exportXlsx}><Icon name="download" size={14} /> Ekspor .xlsx</button>
        </div>
      </div>

      <div className="card">
        <div className="card-head card-pad-b"><div><h3>Rekap payroll {month}</h3><p>{rows.length} karyawan · dihitung dari log aktual</p></div></div>
        <div className="table-wrap">
          {rows.length === 0 ? (
            <div className="table-empty"><Icon name="users" size={26} /><strong>Belum ada karyawan</strong></div>
          ) : (
            <table className="table">
              <thead><tr><th>Karyawan</th><th>NIP</th><th>Hari hadir</th><th>Terlambat</th><th>Total log</th><th>Total jam</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.user.id}>
                    <td><strong>{r.user.name}</strong></td>
                    <td className="num">{r.user.nip || '—'}</td>
                    <td className="num">{r.days}</td>
                    <td className="num">{r.late}</td>
                    <td className="num">{r.logs}</td>
                    <td className="num">{formatHours(r.workMin)}</td>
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
