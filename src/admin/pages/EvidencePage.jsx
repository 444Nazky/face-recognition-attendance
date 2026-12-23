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
const AI_VERDICT_LABEL = { valid: 'Valid', fraud_suspected: 'Fraud Suspected', manual_review: 'Manual Review' };
const AI_VERDICT_FILTERS = [
  ['all', 'Semua AI'],
  ['valid', 'Valid'],
  ['fraud_suspected', 'Fraud Suspected'],
  ['manual_review', 'Manual Review'],
];

function formatTime(iso) {
  if (!iso) return '-';
  return new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function todayLocalStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function annotationGeometry(annotation, fit) {
  const box = annotation?.box;
  if (!box) return null;
  let x0 = box.x;
  let y0 = box.y;
  let x1 = box.x + box.width;
  let y1 = box.y + box.height;
  if (fit === 'cover') {
    const iw = Number(annotation.imageWidth) || 16;
    const ih = Number(annotation.imageHeight) || 9;
    const aspect = iw / ih;
    if (aspect > 1) {
      const visW = 1 / aspect;
      const off = (1 - visW) / 2;
      x0 = (x0 - off) / visW;
      x1 = (x1 - off) / visW;
    } else if (aspect < 1) {
      const visH = aspect;
      const off = (1 - visH) / 2;
      y0 = (y0 - off) / visH;
      y1 = (y1 - off) / visH;
    }
  }
  return { x0: x0 * 100, y0: y0 * 100, w: (x1 - x0) * 100, h: (y1 - y0) * 100, cx: (x0 + x1) * 50, cy: (y0 + y1) * 50, rx: (x1 - x0) * 50, ry: (y1 - y0) * 50 };
}

function AiAnnotationSvg({ annotation, fit }) {
  const g = annotationGeometry(annotation, fit);
  if (!g) return null;
  const color = annotation.verdict === 'fraud_suspected' || annotation.color === 'red'
    ? '#dc2626'
    : annotation.verdict === 'valid' || annotation.color === 'green'
      ? '#0f766e'
      : '#d97706';
  const common = { fill: 'none', stroke: color, strokeWidth: 4, vectorEffect: 'non-scaling-stroke' };
  return (
    <svg className={`ai-annotation-svg ai-annotation-${fit}`} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {annotation.shape === 'circle' ? (
        <ellipse cx={g.cx} cy={g.cy} rx={Math.max(1, g.rx)} ry={Math.max(1, g.ry)} {...common} />
      ) : (
        <rect x={g.x0} y={g.y0} width={g.w} height={g.h} {...common} />
      )}
    </svg>
  );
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
  const [aiFilter, setAiFilter] = useState('all');
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState(null);
  const [scanError, setScanError] = useState('');
  const attemptedRef = useRef(new Set());
  const scanningRef = useRef(false);
  const [aiChecks, setAiChecks] = useState({});
  const [aiChecksLoaded, setAiChecksLoaded] = useState(false);
  const [aiScanning, setAiScanning] = useState(false);
  const [aiProgress, setAiProgress] = useState(null);
  const [aiScanError, setAiScanError] = useState('');
  const [aiToday, setAiToday] = useState(todayLocalStr());
  const [vlmStatus, setVlmStatus] = useState(null);
  const [vlmRunningId, setVlmRunningId] = useState(null);
  const [vlmError, setVlmError] = useState('');
  const aiAttemptedRef = useRef(new Set());
  const aiScanningRef = useRef(false);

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

  useEffect(() => {
    let active = true;
    adminApi.localAiChecks()
      .then((res) => {
        if (!active) return;
        const map = {};
        for (const c of res.checks || []) map[c.attendanceId] = c;
        setAiChecks((prev) => ({ ...prev, ...map }));
        if (res.vlm) setVlmStatus(res.vlm);
        if (res.today) setAiToday(res.today);
      })
      .catch(() => { /* model belum terpasang; foto akan masuk Manual Review saat dicek */ })
      .finally(() => { if (active) setAiChecksLoaded(true); });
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
    let list = evidence;
    if (filter !== 'all') list = list.filter((r) => checks[r.id]?.verdict === filter);
    if (aiFilter !== 'all') list = list.filter((r) => aiChecks[r.id]?.verdict === aiFilter);
    return list;
  }, [evidence, checks, filter, aiChecks, aiFilter]);

  const aiCounts = useMemo(() => {
    const result = { valid: 0, fraud_suspected: 0, manual_review: 0 };
    for (const r of evidence) {
      const ai = aiChecks[r.id];
      if (ai && result[ai.verdict] != null) result[ai.verdict] += 1;
    }
    return result;
  }, [evidence, aiChecks]);

  // Local AI hanya memindai absensi hari ini (WIB) agar ringan; riwayat lama
  // tidak ikut diproses otomatis.
  const todayAiRecords = useMemo(
    () => attendance.filter((r) => r.photo && r.date === aiToday),
    [attendance, aiToday]
  );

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

  const runLocalAiCheck = useCallback(async (targets) => {
    if (aiScanningRef.current || !targets.length) return;
    aiScanningRef.current = true;
    setAiScanning(true);
    setAiScanError('');
    try {
      const total = targets.length;
      let done = 0;
      setAiProgress({ done: 0, total });
      for (let start = 0; start < total; start += 25) {
        const chunk = targets.slice(start, start + 25);
        for (const rec of chunk) aiAttemptedRef.current.add(rec.id);
        const res = await adminApi.runLocalAiCheck(chunk.map((rec) => ({ id: rec.id })));
        setAiChecks((prev) => {
          const next = { ...prev };
          for (const c of res.checks || []) next[c.attendanceId] = c;
          return next;
        });
        done += chunk.length;
        setAiProgress({ done, total });
      }
    } catch (err) {
      setAiScanError(err.message || 'Pemeriksaan Local AI gagal.');
    } finally {
      aiScanningRef.current = false;
      setAiScanning(false);
      setAiProgress(null);
    }
  }, []);

  useEffect(() => {
    if (!aiChecksLoaded || aiScanning) return;
    const targets = todayAiRecords.filter(
      (r) => !aiChecks[r.id] && !aiAttemptedRef.current.has(r.id)
    );
    if (targets.length) runLocalAiCheck(targets);
  }, [aiChecksLoaded, aiScanning, todayAiRecords, aiChecks, runLocalAiCheck]);

  function recheckFraud() {
    if (scanningRef.current) return;
    const targets = rangeRecords.filter((r) => Boolean(r.photo));
    if (targets.length) runAutoCheck(targets);
  }

  function recheckLocalAi() {
    if (aiScanningRef.current) return;
    const targets = todayAiRecords;
    if (targets.length) runLocalAiCheck(targets);
  }

  async function runVlmForPhoto(id) {
    if (vlmRunningId != null) return;
    setVlmRunningId(id);
    setVlmError('');
    try {
      const res = await adminApi.runLocalAiVlm(id);
      if (res.check) setAiChecks((prev) => ({ ...prev, [res.check.attendanceId]: res.check }));
    } catch (err) {
      setVlmError(err.message || 'Pemeriksa VLM lokal gagal.');
    } finally {
      setVlmRunningId(null);
    }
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
  const previewAiCheck = preview ? aiChecks[preview.id] : null;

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
            {aiScanning && aiProgress && (
              <span className="panel-sub evidence-auto-status"><span className="spinner dark" /> Local AI hari ini {aiProgress.done}/{aiProgress.total}</span>
            )}
            <button type="button" className="btn sm ghost" onClick={recheckFraud} disabled={scanning || !rangeRecords.some((r) => r.photo)}>
              <Icon name="refresh" size={14} /> Cek Ulang Fraud
            </button>
            <button type="button" className="btn sm ghost" onClick={recheckLocalAi} disabled={aiScanning || todayAiRecords.length === 0} title={`Local AI hanya memeriksa foto absensi tanggal ${aiToday}`}>
              <Icon name="refresh" size={14} /> Cek Ulang Local AI Hari Ini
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
        <div className="evidence-toolbar evidence-ai-toolbar">
          <span className="evidence-ai-label">Local AI (Evaluasi)</span>
          {AI_VERDICT_FILTERS.map(([key, label]) => {
            const count = key === 'all' ? evidence.length : aiCounts[key];
            return (
              <button
                key={key}
                type="button"
                className={`evidence-chip evidence-ai-chip evidence-ai-chip-${key}${aiFilter === key ? ' is-active' : ''}`}
                onClick={() => setAiFilter(key)}
              >
                {label} <span>{count}</span>
              </button>
            );
          })}
          <span className="evidence-ai-note">Hanya memindai absensi hari ini ({aiToday}, {todayAiRecords.length} foto) · selalu aktif otomatis di server & lokal/offline · mode evaluasi, tidak mengubah status absensi</span>
        </div>
        {scanError && <p className="form-error" style={{ padding: '0 18px' }}>{scanError}</p>}
        {aiScanError && <p className="form-error" style={{ padding: '0 18px' }}>{aiScanError}</p>}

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
              const aiCheck = aiChecks[a.id];
              return (
                <article key={a.id} className={`evidence-card evidence-card-page${check ? ` is-${check.verdict}` : ''}${aiCheck && aiCheck.verdict !== 'valid' ? ` has-ai-${aiCheck.verdict}` : ''}`} data-attendance-id={a.id}>
                  <button type="button" className={`evidence-thumb${aiCheck ? ` has-ai-mark has-ai-${aiCheck.verdict}` : ''}`} onClick={() => setPreview(a)} title={`Perbesar foto ${a.name}`} aria-label={`Perbesar foto ${a.name}`}>
                    <img src={a.photo} alt={`Bukti absensi ${a.name}`} loading="lazy" />
                    {aiCheck?.annotation && <AiAnnotationSvg annotation={aiCheck.annotation} fit="cover" />}
                    {aiCheck && (
                      <span className={`evidence-ai-mark is-${aiCheck.verdict}`}>
                        <span>{aiCheck.verdict === 'valid' ? 'AI VALID' : AI_VERDICT_LABEL[aiCheck.verdict].toUpperCase()}</span>
                        <span>{aiCheck.confidence}%</span>
                      </span>
                    )}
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
                      {aiCheck && <span className={`badge evidence-ai-verdict is-${aiCheck.verdict}`}>Local AI {AI_VERDICT_LABEL[aiCheck.verdict]} · {aiCheck.confidence}%</span>}
                      <span className="badge">#{a.id}</span>
                    </div>
                    {check?.reasons?.length > 0 && (
                      <span className="evidence-reason">{check.reasons.map((r) => r.message).join(' ')}</span>
                    )}
                    {aiCheck?.reasons?.length > 0 && aiCheck.verdict !== 'valid' && (
                      <div className={`evidence-ai-reason-box is-${aiCheck.verdict}`}>
                        <strong>{aiCheck.verdict === 'fraud_suspected' ? 'Alasan masuk Fraud Suspected' : 'Alasan masuk Manual Review'}</strong>
                        <span>{aiCheck.reasons.map((r) => r.message).join(' ')}</span>
                      </div>
                    )}
                    {aiCheck?.reasons?.length > 0 && aiCheck.verdict === 'valid' && (
                      <span className="evidence-reason evidence-ai-reason"><strong>Local AI Valid:</strong> {aiCheck.reasons.map((r) => r.message).join(' ')}</span>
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
            <div className={`photo-lightbox-media${previewAiCheck ? ` has-ai-${previewAiCheck.verdict}` : ''}`}>
              <img src={preview.photo} alt={`Bukti absensi ${preview.name}`} />
              {previewAiCheck?.annotation && <AiAnnotationSvg annotation={previewAiCheck.annotation} fit="contain" />}
              {previewAiCheck?.annotation?.caption && (
                <div className="photo-ai-caption">
                  <strong>{previewAiCheck.annotation.label}</strong>
                  <span>{previewAiCheck.annotation.caption}</span>
                </div>
              )}
              {previewAiCheck && (
                <div className={`photo-ai-stamp is-${previewAiCheck.verdict}`}>
                  <strong>{previewAiCheck.verdict === 'valid' ? 'AI VALID' : `AI ${AI_VERDICT_LABEL[previewAiCheck.verdict].toUpperCase()}`}</strong>
                  <span>confidence {previewAiCheck.confidence}% · skor kecurigaan {previewAiCheck.spoofScore != null ? `${previewAiCheck.spoofScore}%` : '-'}</span>
                </div>
              )}
            </div>
            {previewAiCheck && (
              <div className={`local-ai-summary is-${previewAiCheck.verdict}`}>
                <strong>Local AI Verification (Evaluasi) · {AI_VERDICT_LABEL[previewAiCheck.verdict]} · confidence {previewAiCheck.confidence}%</strong>
                {previewAiCheck.reasons?.length > 0 ? (
                  <>
                    <div className="local-ai-reason-title">
                      {previewAiCheck.verdict === 'fraud_suspected' ? 'Alasan masuk kategori Fraud Suspected:' : previewAiCheck.verdict === 'manual_review' ? 'Alasan masuk kategori Manual Review:' : 'Alasan hasil Valid:'}
                    </div>
                    <ul>
                      {previewAiCheck.reasons.map((r, idx) => <li key={`${r.code}-${idx}`}>{r.message}</li>)}
                    </ul>
                  </>
                ) : (
                  <p>Tidak ada catatan dari model Local AI.</p>
                )}
                <span className="fraud-metrics">
                  Skor kecurigaan: {previewAiCheck.spoofScore != null ? `${previewAiCheck.spoofScore}%` : '-'} · Model: {previewAiCheck.modelId || '-'}
                  {previewAiCheck.latencyMs != null ? ` · Waktu analisis: ${Math.round(previewAiCheck.latencyMs)} ms` : ''}
                  {' '}· Mode evaluasi: tidak mengubah status absensi.
                </span>
                {previewAiCheck.vlm && (
                  <div className="local-ai-vlm-result">
                    <strong>SmolVLM (pemeriksa tambahan): {String(previewAiCheck.vlm.status || '-')}</strong>
                    {previewAiCheck.vlm.status === 'done' ? (
                      <p>
                        Verdict: {previewAiCheck.vlm.verdict || 'unknown'}
                        {previewAiCheck.vlm.confidence != null ? ` · confidence ${previewAiCheck.vlm.confidence}%` : ''}
                        {previewAiCheck.vlm.reason ? ` — ${previewAiCheck.vlm.reason}` : ''}
                        {previewAiCheck.vlm.latencyMs != null ? ` (${Math.round(previewAiCheck.vlm.latencyMs)} ms)` : ''}
                      </p>
                    ) : (
                      <p>{previewAiCheck.vlm.error || 'VLM tidak tersedia.'}</p>
                    )}
                  </div>
                )}
                {vlmStatus?.available && preview.date === aiToday && (
                  <button
                    type="button"
                    className="btn sm ghost local-ai-vlm-btn"
                    onClick={() => runVlmForPhoto(preview.id)}
                    disabled={vlmRunningId != null}
                  >
                    {vlmRunningId === preview.id ? 'SmolVLM menganalisis...' : 'Cek Tambahan dengan SmolVLM Lokal'}
                  </button>
                )}
                {vlmStatus?.available && preview.date !== aiToday && (
                  <span className="fraud-metrics">Pemeriksa Local AI hanya untuk absensi hari ini ({aiToday}).</span>
                )}
                {vlmError && <p className="form-error">{vlmError}</p>}
              </div>
            )}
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
