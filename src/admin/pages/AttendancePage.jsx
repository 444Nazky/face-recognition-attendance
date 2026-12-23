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

export default function AttendancePage({ users, attendance }) {
  const [from, setFrom] = useState(todayLocalStr());
  const [to, setTo] = useState(todayLocalStr());
  const [query, setQuery] = useState('');
  const [detail, setDetail] = useState(null);
  const [previewPhoto, setPreviewPhoto] = useState(false);
  const [showEvidence, setShowEvidence] = useState(false);
  const [galleryPreview, setGalleryPreview] = useState(null);
  const [galleryQuery, setGalleryQuery] = useState('');

  useEffect(() => {
    if (!previewPhoto && !galleryPreview && !showEvidence) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      if (galleryPreview) setGalleryPreview(null);
      else if (showEvidence) setShowEvidence(false);
      else if (previewPhoto) setPreviewPhoto(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewPhoto, galleryPreview, showEvidence]);

  const userByName = useMemo(() => {
    const map = new Map();
    for (const u of users) map.set(u.username, u);
    return map;
  }, [users]);

  const rangeRecords = useMemo(
    () =>
      attendance
        .filter((r) => r.date >= from && r.date <= to)
        .sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp))),
    [attendance, from, to]
  );

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rangeRecords;
    return rangeRecords.filter((r) => {
      const u = userByName.get(r.username);
      return [r.name, r.username, u?.nip, u?.department, u?.kemandoran, u?.position].some((v) =>
        String(v || '').toLowerCase().includes(q)
      );
    });
  }, [rangeRecords, query, userByName]);

  const evidencePhotos = useMemo(() => {
    const q = galleryQuery.trim().toLowerCase();
    return rangeRecords
      .filter((r) => Boolean(r.photo))
      .filter((r) => !q || [r.name, r.username].some((v) => String(v || '').toLowerCase().includes(q)));
  }, [rangeRecords, galleryQuery]);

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
      <div className="card card-pad filters">
        <div className="filter-grid">
          <div className="field-group grow-control">
            <label>Pencarian</label>
            <div className="input"><Icon name="search" size={14} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Cari nama, username, NIP, atau departemen" /></div>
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

      <div className="card">
        <div className="card-head card-pad-b">
          <div><h3>Log kehadiran</h3><p>{rows.length} record · {from === to ? from : `${from} – ${to}`}</p></div>
          <button type="button" className="btn sm ghost" onClick={() => { setGalleryQuery(''); setShowEvidence(true); }}>
            <Icon name="camera" size={14} /> Cek Bukti
          </button>
        </div>
        <div className="table-wrap">
          {rows.length === 0 ? (
            <div className="table-empty"><Icon name="clock" size={26} /><strong>Tidak ada record</strong><span>Ubah jarak tanggal atau kata kunci pencarian untuk melihat data lain.</span></div>
          ) : (
            <table className="table">
              <thead><tr><th>Karyawan</th><th>Jenis</th><th>Waktu</th><th>Skor wajah</th><th style={{ textAlign: 'right' }}>Aksi</th></tr></thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={a.id}>
                    <td><strong>{a.name}</strong><span className="mono" style={{ display: 'block', fontSize: 10.5, color: 'var(--mut)' }}>@{a.username}</span></td>
                    <td><span className={`badge ${a.type === 'in' ? 'ok' : 'wfa'}`}>{a.type === 'in' ? 'Masuk' : 'Pulang'}</span></td>
                    <td className="num">{formatTime(a.timestamp)}</td>
                    <td className="num">{a.matchScore != null ? `${a.matchScore}%` : '-'}</td>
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
              <div className="status-row"><span>Skor wajah</span><span className="num">{detail.matchScore != null ? `${detail.matchScore}%` : '-'}</span></div>
              <div className="status-row"><span>Perangkat</span><span className="num">{detail.device || '-'}</span></div>
            </div>
          </div>
        </div>
      )}

      {showEvidence && (
        <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && setShowEvidence(false)}>
          <div className="modal evidence-modal" role="dialog" aria-modal="true" aria-label="Galeri bukti absensi">
            <div className="modal-head">
              <div>
                <h3>Cek Bukti Absensi</h3>
                <p>{evidencePhotos.length} foto bukti · {from === to ? from : `${from} – ${to}`}</p>
              </div>
              <button className="icon-btn" type="button" onClick={() => setShowEvidence(false)} aria-label="Tutup"><Icon name="x" size={16} /></button>
            </div>
            <div className="modal-body">
              <div className="input" style={{ marginBottom: 12 }}>
                <Icon name="search" size={14} />
                <input value={galleryQuery} onChange={(e) => setGalleryQuery(e.target.value)} placeholder="Cari nama karyawan..." />
              </div>
              {evidencePhotos.length === 0 ? (
                <div className="table-empty"><Icon name="camera" size={26} /><strong>Belum ada foto bukti</strong><span>Tidak ada foto absensi pada rentang tanggal atau pencarian ini.</span></div>
              ) : (
                <div className="evidence-grid">
                  {evidencePhotos.map((a) => (
                    <button key={a.id} type="button" className="evidence-card" onClick={() => setGalleryPreview(a)} title={`Perbesar foto ${a.name}`}>
                      <span className="evidence-thumb"><img src={a.photo} alt={`Wajah ${a.name}`} loading="lazy" /></span>
                      <span className="evidence-meta">
                        <strong>{a.name}</strong>
                        <span>@{a.username} · {a.date} {formatTime(a.timestamp)}</span>
                        <span className={`badge ${a.type === 'in' ? 'ok' : 'wfa'}`}>{a.type === 'in' ? 'Masuk' : 'Pulang'}</span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {galleryPreview && (
        <div className="photo-lightbox" role="dialog" aria-modal="true" aria-label="Preview bukti foto absensi" onMouseDown={(e) => e.target === e.currentTarget && setGalleryPreview(null)}>
          <div className="photo-lightbox-inner">
            <div className="photo-lightbox-head">
              <div>
                <strong>{galleryPreview.name}</strong>
                <span>@{galleryPreview.username} · {galleryPreview.type === 'in' ? 'Masuk' : 'Pulang'} · {galleryPreview.date} {formatTime(galleryPreview.timestamp)}</span>
              </div>
              <button type="button" className="icon-btn" onClick={() => setGalleryPreview(null)} aria-label="Tutup preview"><Icon name="x" size={16} /></button>
            </div>
            <img src={galleryPreview.photo} alt={`Bukti absensi ${galleryPreview.name}`} />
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
