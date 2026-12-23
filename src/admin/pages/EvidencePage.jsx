import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../../components/Icon.jsx';
import { adminApi } from '../../lib/ts/adminApi.ts';
import { extractFaceEvidence } from '../../lib/fraudCheck.js';
import './attendance-photo.css';

const VERDICT_LABEL = { valid: 'Valid', suspect: 'Curiga', fraud: 'Fraud' };
const VERDICT_FILTERS = [
  ['all', 'Semua'],
  ['valid', 'Valid'],
  ['suspect', 'Curiga'],
  ['fraud', 'Fraud'],
];

function formatTime(iso) {
  if (!iso) return '-';
  return new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function todayLocalStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Halaman penuh galeri bukti absensi; tiap kartu adalah satu record kehadiran.
// Fraud check berjalan otomatis di latar belakang untuk foto yang belum punya
// hasil analisis (PAD + kecocokan identitas + deteksi duplikasi foto).
export default function EvidencePage({ users, attendance }) {
  const [from, setFrom] = useState(todayLocalStr());
  const [to, setTo] = useState(todayLocalStr());
  const [query, setQuery] = useState('');
  const [preview, setPreview] = useState(null);
  const [checks, setChecks] = useState({});
  const [checksLoaded, setChecksLoaded] = useState(false);
  const [filter, setFilter] = useState('all');
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState(null);
  const [scanError, setScanError] = useState('');
  const attemptedRef = useRef(new Set());
  const scanningRef = useRef(false);

  useEffect(() => {
    if (!preview) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setPreview(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [preview]);

  const attendanceSignal = useMemo(() => {
    let maxId = 0;
    for (const r of attendance) {
      const n = Number(r.id);
      if (n > maxId) maxId = n;
    }
    return `${attendance.length}:${maxId}`;
  }, [attendance]);

  useEffect(() => {
    let active = true;
    adminApi.fraudChecks()
      .then((res) => {
        if (!active) return;
        const map = {};
        for (const c of res.checks || []) map[c.attendanceId] = c;
        setChecks((prev) => ({ ...prev, ...map }));
      })
      .catch(() => { /* hasil lama tidak tersedia; semua foto akan dianalisis ulang */ })
      .finally(() => { if (active) setChecksLoaded(true); });
    return () => { active = false; };
  }, [attendanceSignal]);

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

  const counts = useMemo(() => {
    const result = { valid: 0, suspect: 0, fraud: 0 };
    for (const r of evidence) {
      const check = checks[r.id];
      if (check) result[check.verdict] += 1;
    }
    return result;
  }, [evidence, checks]);

  const filteredEvidence = useMemo(() => {
    if (filter === 'all') return evidence;
    return evidence.filter((r) => checks[r.id]?.verdict === filter);
  }, [evidence, checks, filter]);

  const runAutoCheck = useCallback(async (targets) => {
    if (scanningRef.current || !targets.length) return;
    scanningRef.current = true;
    setScanning(true);
    setScanError('');
    try {
      const items = [];
      for (let i = 0; i < targets.length; i += 1) {
        const rec = targets[i];
        attemptedRef.current.add(rec.id);
        setProgress({ done: i, total: targets.length });
        try {
          const faceEvidence = await extractFaceEvidence(rec.photo);
          items.push({ id: rec.id, ...faceEvidence });
        } catch {
          items.push({ id: rec.id, faceCount: null, box: null, descriptor: null });
        }
        setProgress({ done: i + 1, total: targets.length });
      }
      for (let start = 0; start < items.length; start += 25) {
        const chunk = items.slice(start, start + 25);
        const res = await adminApi.runFraudCheck(chunk);
        setChecks((prev) => {
          const next = { ...prev };
          for (const c of res.checks || []) next[c.attendanceId] = c;
          return next;
        });
      }
    } catch (err) {
      setScanError(err.message || 'Pemeriksaan fraud otomatis gagal.');
    } finally {
      scanningRef.current = false;
      setScanning(false);
      setProgress(null);
    }
  }, []);

  useEffect(() => {
    if (!checksLoaded || scanning) return;
    const targets = rangeRecords.filter(
      (r) => r.photo && !checks[r.id] && !attemptedRef.current.has(r.id)
    );
    if (targets.length) runAutoCheck(targets);
  }, [checksLoaded, scanning, rangeRecords, checks, runAutoCheck]);

  function recheckFraud() {
    if (scanningRef.current) return;
    const targets = rangeRecords.filter((r) => Boolean(r.photo));
    if (targets.length) runAutoCheck(targets);
  }

  function changeFrom(value) {
    setFrom(value);
    if (value && value > to) setTo(value);
  }

  function changeTo(value) {
    setTo(value);
    if (value && value < from) setFrom(value);
  }

  const previewCheck = preview ? checks[preview.id] : null;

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
          <div className="evidence-head-actions">
            {scanning && progress && (
              <span className="panel-sub evidence-auto-status"><span className="spinner dark" /> Menganalisis otomatis {progress.done}/{progress.total} foto...</span>
            )}
            <button type="button" className="btn sm ghost" onClick={recheckFraud} disabled={scanning || !rangeRecords.some((r) => r.photo)}>
              <Icon name="refresh" size={14} /> Cek Ulang Fraud
            </button>
          </div>
        </div>

        <div className="evidence-toolbar">
          {VERDICT_FILTERS.map(([key, label]) => {
            const count = key === 'all' ? evidence.length : counts[key];
            return (
              <button
                key={key}
                type="button"
                className={`evidence-chip evidence-chip-${key}${filter === key ? ' is-active' : ''}`}
                onClick={() => setFilter(key)}
              >
                {label} <span>{count}</span>
              </button>
            );
          })}
        </div>
        {scanError && <p className="form-error" style={{ padding: '0 18px' }}>{scanError}</p>}

        {filteredEvidence.length === 0 ? (
          <div className="table-empty">
            <Icon name="camera" size={26} />
            <strong>{evidence.length === 0 ? 'Belum ada foto bukti' : 'Tidak ada foto pada filter ini'}</strong>
            <span>{evidence.length === 0 ? 'Tidak ada foto absensi pada rentang tanggal atau pencarian ini.' : 'Pilih filter lain untuk melihat foto bukti lainnya.'}</span>
          </div>
        ) : (
          <div className="evidence-grid evidence-grid-page">
            {filteredEvidence.map((a) => {
              const u = userByName.get(a.username);
              const check = checks[a.id];
              return (
                <article key={a.id} className={`evidence-card evidence-card-page${check ? ` is-${check.verdict}` : ''}`} data-attendance-id={a.id}>
                  <button type="button" className="evidence-thumb" onClick={() => setPreview(a)} title={`Perbesar foto ${a.name}`} aria-label={`Perbesar foto ${a.name}`}>
                    <img src={a.photo} alt={`Bukti absensi ${a.name}`} loading="lazy" />
                    {check && <span className={`evidence-badge evidence-badge-${check.verdict}`}>{VERDICT_LABEL[check.verdict]}</span>}
                  </button>
                  <div className="evidence-meta">
                    <strong>{a.name}</strong>
                    <span>@{a.username}{u?.nip ? ` · ${u.nip}` : ''}</span>
                    <span>{a.date} · {formatTime(a.timestamp)}</span>
                    <span>{[u?.department, u?.kemandoran, u?.position].filter(Boolean).join(' · ') || '-'}</span>
                    <div className="evidence-tags">
                      <span className={`badge ${a.type === 'in' ? 'ok' : 'wfa'}`}>{a.type === 'in' ? 'Masuk' : 'Pulang'}</span>
                      {a.matchScore != null && <span className="badge">Skor {a.matchScore}%</span>}
                      {check && <span className={`badge evidence-verdict-badge is-${check.verdict}`}>{VERDICT_LABEL[check.verdict]} · {check.score}%</span>}
                      <span className="badge">#{a.id}</span>
                    </div>
                    {check?.reasons?.length > 0 && (
                      <span className="evidence-reason">{check.reasons.map((r) => r.message).join(' ')}</span>
                    )}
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
            {previewCheck && (
              <div className={`fraud-summary is-${previewCheck.verdict}`}>
                <strong>{VERDICT_LABEL[previewCheck.verdict]} · skor keaslian {previewCheck.score}%</strong>
                {previewCheck.reasons.length > 0 ? (
                  <ul>
                    {previewCheck.reasons.map((r) => <li key={r.code}>{r.message}</li>)}
                  </ul>
                ) : (
                  <p>Semua pemeriksaan lolos: wajah cocok dengan data master, anti-spoof lolos, dan tidak ada duplikasi foto.</p>
                )}
                <span className="fraud-metrics">
                  Wajah: {previewCheck.faceCount ?? '-'} · Kecocokan identitas: {previewCheck.identityScore != null ? `${previewCheck.identityScore}%` : '-'} · PAD crop lebar: {previewCheck.padScore != null ? `${Math.round(previewCheck.padScore * 100)}%` : '-'}
                  {previewCheck.duplicateOf.length ? ` · Duplikat/mirip #${previewCheck.duplicateOf.join(', #')}` : ''}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
