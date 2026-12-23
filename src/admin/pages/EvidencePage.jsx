import { useEffect, useMemo, useState } from 'react';
import Icon from '../../components/Icon.jsx';
import './attendance-photo.css';

function formatTime(iso) {
  if (!iso) return '-';
  return new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function todayLocalStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Halaman penuh galeri bukti absensi; tiap kartu adalah satu record kehadiran.
export default function EvidencePage({ users, attendance }) {
  const [from, setFrom] = useState(todayLocalStr());
  const [to, setTo] = useState(todayLocalStr());
  const [query, setQuery] = useState('');
  const [preview, setPreview] = useState(null);

  useEffect(() => {
    if (!preview) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setPreview(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [preview]);

  const userByName = useMemo(() => {
    const map = new Map();
    for (const u of users) map.set(u.username, u);
    return map;
  }, [users]);

  const rangeRecords = useMemo(
    () => attendance
      .filter((r) => r.date >= from && r.date <= to)
      .sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp))),
    [attendance, from, to]
  );

  const evidence = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rangeRecords.filter((r) => Boolean(r.photo)).filter((r) => {
      if (!q) return true;
      const u = userByName.get(r.username);
      return [r.name, r.username, u?.nip, u?.department, u?.kemandoran, u?.position]
        .some((v) => String(v || '').toLowerCase().includes(q));
    });
  }, [rangeRecords, userByName, query]);

  function changeFrom(value) {
    setFrom(value);
    if (value && value > to) setTo(value);
  }

  function changeTo(value) {
    setTo(value);
    if (value && value < from) setFrom(value);
  }

  return (
    <>
      <div className="card card-pad filters evidence-filters">
        <div className="filter-grid">
          <div className="field-group grow-control">
            <label>Pencarian</label>
            <div className="input"><Icon name="search" size={14} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Cari nama karyawan, username, NIP, kebun/divisi..." /></div>
          </div>
          <div className="field-group">
            <label>Dari tanggal</label>
            <div className="input"><Icon name="calendar" size={14} /><input type="date" value={from} max={to} onChange={(e) => changeFrom(e.target.value)} /></div>
          </div>
          <div className="field-group">
            <label>Sampai tanggal</label>
            <div className="input"><Icon name="calendar" size={14} /><input type="date" value={to} min={from} onChange={(e) => changeTo(e.target.value)} /></div>
          </div>
        </div>
      </div>

      <section className="card evidence-page-card">
        <div className="card-head card-pad-b">
          <div>
            <h3>Bukti Absensi</h3>
            <p>{evidence.length} foto bukti · {from === to ? from : `${from} – ${to}`}</p>
          </div>
          <span className="badge"><Icon name="camera" size={12} /> Galeri bukti</span>
        </div>
        {evidence.length === 0 ? (
          <div className="table-empty"><Icon name="camera" size={26} /><strong>Belum ada foto bukti</strong><span>Tidak ada foto absensi pada rentang tanggal atau pencarian ini.</span></div>
        ) : (
          <div className="evidence-grid evidence-grid-page">
            {evidence.map((a) => {
              const u = userByName.get(a.username);
              return (
                <article key={a.id} className="evidence-card evidence-card-page" data-attendance-id={a.id}>
                  <button type="button" className="evidence-thumb" onClick={() => setPreview(a)} title={`Perbesar foto ${a.name}`} aria-label={`Perbesar foto ${a.name}`}>
                    <img src={a.photo} alt={`Bukti absensi ${a.name}`} loading="lazy" />
                  </button>
                  <div className="evidence-meta">
                    <strong>{a.name}</strong>
                    <span>@{a.username}{u?.nip ? ` · ${u.nip}` : ''}</span>
                    <span>{a.date} · {formatTime(a.timestamp)}</span>
                    <span>{[u?.department, u?.kemandoran, u?.position].filter(Boolean).join(' · ') || '-'}</span>
                    <div className="evidence-tags">
                      <span className={`badge ${a.type === 'in' ? 'ok' : 'wfa'}`}>{a.type === 'in' ? 'Masuk' : 'Pulang'}</span>
                      {a.matchScore != null && <span className="badge">Skor {a.matchScore}%</span>}
                      <span className="badge">#{a.id}</span>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {preview && (
        <div className="photo-lightbox" role="dialog" aria-modal="true" aria-label="Preview bukti foto absensi" onMouseDown={(e) => e.target === e.currentTarget && setPreview(null)}>
          <div className="photo-lightbox-inner">
            <div className="photo-lightbox-head">
              <div>
                <strong>{preview.name}</strong>
                <span>@{preview.username} · {preview.type === 'in' ? 'Masuk' : 'Pulang'} · {preview.date} {formatTime(preview.timestamp)} · Record #{preview.id}</span>
              </div>
              <button type="button" className="icon-btn" onClick={() => setPreview(null)} aria-label="Tutup preview"><Icon name="x" size={16} /></button>
            </div>
            <img src={preview.photo} alt={`Bukti absensi ${preview.name}`} />
          </div>
        </div>
      )}
    </>
  );
}
