import { useEffect, useMemo, useState } from 'react';
import Icon from '../../components/Icon.jsx';
import { getOfficeSettings, minutesFromIso, minutesFromTimeStr } from '../../lib/office.js';
import './attendance-photo.css';

function formatTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function todayLocalStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export default function AttendancePage({ users, attendance, onReload }) {
  const settings = getOfficeSettings();
  const lateLimit = minutesFromTimeStr(settings.shiftStart) + Number(settings.toleranceMinutes || 0);
  const [date, setDate] = useState(todayLocalStr());
  const [dept, setDept] = useState('all');
  const [chip, setChip] = useState('all');
  const [detail, setDetail] = useState(null);
  const [previewPhoto, setPreviewPhoto] = useState(false);

  useEffect(() => {
    if (!previewPhoto) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setPreviewPhoto(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewPhoto]);

  const departments = useMemo(() => {
    const set = new Set();
    for (const u of users) if (u.department) set.add(u.department);
    return [...set].sort();
  }, [users]);

  const userByName = useMemo(() => {
    const map = new Map();
    for (const u of users) map.set(u.username, u);
    return map;
  }, [users]);

  const dayRecords = useMemo(
    () => attendance.filter((r) => r.date === date).sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp))),
    [attendance, date]
  );

  const alphaUsers = useMemo(() => {
    const seen = new Set(dayRecords.map((r) => r.username));
    return users.filter((u) => !seen.has(u.username));
  }, [users, dayRecords]);

  const rows = useMemo(() => {
    const list = dayRecords.filter((r) => {
      const u = userByName.get(r.username);
      if (dept !== 'all' && u?.department !== dept) return false;
      if (chip === 'ontime') return r.type === 'in' && minutesFromIso(r.timestamp) <= lateLimit;
      if (chip === 'late') return r.type === 'in' && minutesFromIso(r.timestamp) > lateLimit;
      return true;
    });
    if (chip === 'alpha') return [];
    return list;
  }, [dayRecords, dept, chip, userByName, lateLimit]);

  const isLate = (r) => r.type === 'in' && minutesFromIso(r.timestamp) > lateLimit;

  return (
    <>
      <div className="card card-pad filters">
        <div className="filter-grid">
          <div className="field-group">
            <label>Tanggal</label>
            <div className="input"><Icon name="calendar" size={14} /><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
          </div>
          <div className="field-group">
            <label>Departemen / afdeling</label>
            <div className="input"><Icon name="grid" size={14} />
              <select value={dept} onChange={(e) => setDept(e.target.value)}>
                <option value="all">Semua departemen</option>
                {departments.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </div>
          </div>
          <button className="btn ghost sm" type="button" onClick={onReload}><Icon name="refresh" size={13} /> Muat ulang</button>
        </div>
        <div className="chip-row" style={{ marginTop: 12 }}>
          {[['all', 'Semua'], ['ontime', 'Tepat waktu'], ['late', 'Terlambat'], ['alpha', `Alpha (${alphaUsers.length})`]].map(([key, label]) => (
            <button key={key} type="button" className={`chip${chip === key ? ' on' : ''}`} onClick={() => setChip(key)}>{label}</button>
          ))}
        </div>
      </div>

      <div className="card">
        <div className="card-head card-pad-b">
          <div><h3>Log kehadiran</h3><p>{chip === 'alpha' ? `${alphaUsers.length} karyawan tanpa absen pada ${date}` : `${rows.length} record pada ${date}`}</p></div>
        </div>
        <div className="table-wrap">
          {chip === 'alpha' ? (
            alphaUsers.length === 0 ? (
              <div className="table-empty"><Icon name="check" size={26} /><strong>Tidak ada alpha</strong><span>Seluruh karyawan tercatat absen pada tanggal ini.</span></div>
            ) : (
              <table className="table">
                <thead><tr><th>Karyawan</th><th>NIP</th><th>Departemen</th><th>Status</th></tr></thead>
                <tbody>
                  {alphaUsers.map((u) => (
                    <tr key={u.id}><td><strong>{u.name}</strong><span className="mono" style={{ display: 'block', fontSize: 10.5, color: 'var(--mut)' }}>@{u.username}</span></td><td className="num">{u.nip || '—'}</td><td>{u.department || '—'}</td><td><span className="badge no">Alpha</span></td></tr>
                  ))}
                </tbody>
              </table>
            )
          ) : rows.length === 0 ? (
            <div className="table-empty"><Icon name="clock" size={26} /><strong>Tidak ada record</strong><span>Ubah tanggal atau filter untuk melihat data lain.</span></div>
          ) : (
            <table className="table">
              <thead><tr><th>Karyawan</th><th>Jenis</th><th>Waktu</th><th>Skor wajah</th><th>Status</th><th style={{ textAlign: 'right' }}>Aksi</th></tr></thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={a.id}>
                    <td><strong>{a.name}</strong><span className="mono" style={{ display: 'block', fontSize: 10.5, color: 'var(--mut)' }}>@{a.username}</span></td>
                    <td><span className={`badge ${a.type === 'in' ? 'ok' : 'wfa'}`}>{a.type === 'in' ? 'Masuk' : 'Pulang'}</span></td>
                    <td className="num">{formatTime(a.timestamp)}</td>
                    <td className="num">{a.matchScore != null ? `${a.matchScore}%` : '—'}</td>
                    <td>{a.type === 'in' ? (isLate(a) ? <span className="badge no">Terlambat</span> : <span className="badge ok">Tepat waktu</span>) : <span className="badge leave">Pulang</span>}</td>
                    <td><div className="row-actions" style={{ justifyContent: 'flex-end' }}><button type="button" className="btn sm ghost" onClick={() => { setDetail(a); setPreviewPhoto(false); }}><Icon name="eye" size={13} /> Detail</button></div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {detail && (
        <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && setDetail(null)}>
          <div className="modal modal-narrow" role="dialog" aria-modal="true">
            <div className="modal-head">
              <div><h3>Detail absensi</h3><p>{detail.name} · @{detail.username}</p></div>
              <button className="icon-btn" type="button" onClick={() => setDetail(null)} aria-label="Tutup"><Icon name="x" size={16} /></button>
            </div>
            <div className="modal-body">
              {detail.photo ? (
                <div className="attendance-face">
                  <button
                    type="button"
                    className="attendance-face-photo"
                    onClick={() => setPreviewPhoto(true)}
                    aria-label="Perbesar foto wajah terverifikasi"
                    title="Klik untuk memperbesar foto"
                  >
                    <img src={detail.photo} alt={`Wajah terverifikasi ${detail.name}`} />
                    <span className="attendance-face-zoom"><Icon name="eye" size={14} /></span>
                  </button>
                  <div>
                    <strong>Wajah terverifikasi</strong>
                    <span>Foto wajah yang dipakai saat absensi berhasil diverifikasi. Klik foto untuk memperbesar.</span>
                  </div>
                </div>
              ) : (
                <div className="attendance-face empty">
                  <Icon name="camera" size={20} />
                  <div>
                    <strong>Foto wajah tidak tersedia</strong>
                    <span>Record absensi ini dibuat sebelum foto verifikasi disimpan.</span>
                  </div>
                </div>
              )}
              <div className="status-row"><span>Jenis</span><span className="num">{detail.type === 'in' ? 'Masuk' : 'Pulang'}</span></div>
              <div className="status-row"><span>Tanggal</span><span className="num">{detail.date}</span></div>
              <div className="status-row"><span>Waktu</span><span className="num">{formatTime(detail.timestamp)}</span></div>
              <div className="status-row"><span>Skor wajah</span><span className="num">{detail.matchScore != null ? `${detail.matchScore}%` : '—'}</span></div>
              <div className="status-row"><span>Perangkat</span><span className="num">{detail.device || '—'}</span></div>
            </div>
          </div>
        </div>
      )}

      {detail?.photo && previewPhoto && (
        <div
          className="photo-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="Preview foto wajah terverifikasi"
          onMouseDown={(e) => e.target === e.currentTarget && setPreviewPhoto(false)}
        >
          <div className="photo-lightbox-inner">
            <div className="photo-lightbox-head">
              <div>
                <strong>Wajah terverifikasi</strong>
                <span>
                  {detail.name} · @{detail.username} · {detail.date} {formatTime(detail.timestamp)}
                </span>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setPreviewPhoto(false)}
                aria-label="Tutup preview"
              >
                <Icon name="x" size={16} />
              </button>
            </div>
            <img src={detail.photo} alt={`Preview wajah terverifikasi ${detail.name}`} />
          </div>
        </div>
      )}
    </>
  );
}
