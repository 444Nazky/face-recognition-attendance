import { useMemo } from 'react';
import Icon from '../../components/Icon.jsx';
import { getOfficeSettings, minutesFromIso, minutesFromTimeStr } from '../../lib/office.js';

function dayKey(offset = 0) {
  const d = new Date();
  d.setDate(d.getDate() - offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function shortDay(isoDate) {
  const d = new Date(`${isoDate}T00:00:00`);
  return d.toLocaleDateString('id-ID', { weekday: 'short' });
}

export default function OverviewPage({ users, attendance, stats, today }) {
  const settings = getOfficeSettings();
  const lateLimit = minutesFromTimeStr(settings.shiftStart) + Number(settings.toleranceMinutes || 0);

  const calc = useMemo(() => {
    const todayIn = new Map();
    for (const r of attendance) {
      if (r.date !== today || r.type !== 'in') continue;
      const prev = todayIn.get(r.username);
      if (!prev || String(r.timestamp) < String(prev.timestamp)) todayIn.set(r.username, r);
    }
    const present = todayIn.size;
    let late = 0;
    for (const r of todayIn.values()) {
      if (minutesFromIso(r.timestamp) > lateLimit) late += 1;
    }
    const total = users.length;
    return { present, late, total, absent: Math.max(0, total - present) };
  }, [users, attendance, today, lateLimit]);

  const week = useMemo(() => {
    return [6, 5, 4, 3, 2, 1, 0].map((off) => {
      const key = dayKey(off);
      const seen = new Set();
      for (const r of attendance) {
        if (r.date === key && r.type === 'in') seen.add(r.username);
      }
      return { key, label: off === 0 ? 'Hari ini' : shortDay(key), count: seen.size };
    });
  }, [attendance]);

  const maxWeek = Math.max(1, ...week.map((w) => w.count));
  const recent = useMemo(() => [...attendance].sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp))).slice(0, 8), [attendance]);
  const noFace = useMemo(() => users.filter((u) => !u.hasFace), [users]);
  const neverSeen = useMemo(() => {
    const seen = new Set(attendance.map((r) => r.username));
    return users.filter((u) => !seen.has(u.username));
  }, [users, attendance]);

  const pct = (n) => (calc.total ? Math.round((n / calc.total) * 100) : 0);

  return (
    <>
      <div className="kpi-grid">
        <div className="card card-pad kpi">
          <b>{calc.present}</b>
          <span>Hadir hari ini</span>
          <div className="kpi-track"><i style={{ width: `${pct(calc.present)}%` }} /></div>
        </div>
        <div className="card card-pad kpi">
          <b>{calc.late}</b>
          <span>Terlambat</span>
          <div className="kpi-track"><i style={{ width: `${pct(calc.late)}%`, background: 'var(--warning)' }} /></div>
        </div>
        <div className="card card-pad kpi">
          <b>0</b>
          <span>Izin / cuti</span>
          <div className="kpi-track"><i style={{ width: '0%' }} /></div>
        </div>
        <div className="card card-pad kpi">
          <b>{calc.absent}</b>
          <span>Belum absen</span>
          <div className="kpi-track"><i style={{ width: `${pct(calc.absent)}%`, background: 'var(--mut)' }} /></div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card card-pad panel">
          <h3>Kehadiran 7 hari terakhir</h3>
          <p className="panel-sub">Jumlah karyawan hadir per hari</p>
          <div className="bars">
            {week.map((w, i) => (
              <div className="bar-col" key={w.key}>
                <span className="bar-val">{w.count}</span>
                <div
                  className={`bar${w.count ? ' fill' : ''}${i === week.length - 1 ? ' today' : ''}`}
                  style={{ height: `${Math.max(6, Math.round((w.count / maxWeek) * 120))}px` }}
                />
                <span className="bar-day">{w.label}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="card card-pad panel">
          <h3>Komposisi status hari ini</h3>
          <p className="panel-sub">Berdasarkan absen masuk {today}</p>
          <div className="status-row"><span className="dot ok" /> Tepat waktu <span className="num">{calc.present - calc.late}</span></div>
          <div className="status-row"><span className="dot warn" /> Terlambat <span className="num">{calc.late}</span></div>
          <div className="status-row"><span className="dot mut" /> Belum absen <span className="num">{calc.absent}</span></div>
          <div className="status-row"><span className="dot info" /> Total karyawan <span className="num">{calc.total}</span></div>
        </div>
      </div>

      <div className="grid-2 equal">
        <div className="card">
          <div className="card-head card-pad-b">
            <div><h3>Aktivitas absensi terbaru</h3><p>{stats.totalAttendance} total log tersimpan</p></div>
          </div>
          <div className="table-wrap">
            {recent.length === 0 ? (
              <div className="table-empty"><Icon name="clock" size={26} /><strong>Belum ada aktivitas</strong></div>
            ) : (
              <table className="table">
                <thead><tr><th>Karyawan</th><th>Jenis</th><th>Waktu</th><th>Skor</th></tr></thead>
                <tbody>
                  {recent.map((a) => (
                    <tr key={a.id}>
                      <td><strong>{a.name}</strong></td>
                      <td><span className={`badge ${a.type === 'in' ? 'ok' : 'wfa'}`}>{a.type === 'in' ? 'Masuk' : 'Pulang'}</span></td>
                      <td className="num">{new Date(a.timestamp).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</td>
                      <td className="num">{a.matchScore != null ? `${a.matchScore}%` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
        <div className="card card-pad panel">
          <h3>Perlu perhatian</h3>
          <p className="panel-sub">Berasal dari data aktual di server</p>
          {noFace.length === 0 && neverSeen.length === 0 ? (
            <div className="attention"><span className="dot ok" /><div><strong>Semua beres</strong><p>Seluruh karyawan sudah mendaftarkan wajah dan pernah absen.</p></div></div>
          ) : (
            <>
              {noFace.length > 0 && (
                <div className="attention"><span className="dot warn" /><div><strong>{noFace.length} karyawan belum mendaftarkan wajah</strong><p>{noFace.slice(0, 3).map((u) => u.name).join(', ')}{noFace.length > 3 ? ` dan ${noFace.length - 3} lainnya` : ''}</p></div></div>
              )}
              {neverSeen.length > 0 && (
                <div className="attention"><span className="dot mut" /><div><strong>{neverSeen.length} karyawan belum pernah absen</strong><p>Belum ada log masuk maupun pulang dari akun tersebut.</p></div></div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}
