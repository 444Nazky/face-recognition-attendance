import { useEffect, useRef, useState } from 'react';
import Icon from '../components/Icon.jsx';
import { adminApi } from '../lib/ts/adminApi.ts';
import { createBrowserFaceApiPipeline } from '../lib/ts/enrollmentPipeline.ts';
import { nextPose, canApproveSession, ENROLLMENT_POSES } from '../lib/ts/enrollmentState.ts';
import { averageDescriptors, openCamera, stopStream, cameraErrorMessage } from '../lib/face.js';

const POSE_LABELS = { front: 'Depan (lurus ke kamera)', left: 'Kiri (toleh sedikit ke kiri)', right: 'Kanan (toleh sedikit ke kanan)' };
const REQUIRED_STABLE = 2;
// 150 sampel total dibagi rata ke 3 pose (50 per pose), lalu dirata-rata
// menjadi satu descriptor per pose sebelum dikirim ke server.
const SAMPLES_PER_POSE = 50;
const TOTAL_ENROLL_SAMPLES = SAMPLES_PER_POSE * ENROLLMENT_POSES.length;

export default function EnrollmentModal({ employee, notify, onClose, onDone }) {
  const [step, setStep] = useState('setup');
  const [config, setConfig] = useState(null);
  const [configError, setConfigError] = useState('');
  const [identityVerified, setIdentityVerified] = useState(false);
  const [consentVersion, setConsentVersion] = useState('consent_v1');
  const [consentNotes, setConsentNotes] = useState('');
  const [session, setSession] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [liveStatus, setLiveStatus] = useState('Menyiapkan kamera...');
  const [stableCount, setStableCount] = useState(0);
  const [reviewNotes, setReviewNotes] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [result, setResult] = useState(null);
  const [pipelineModel, setPipelineModel] = useState(null);
  const [sampleCount, setSampleCount] = useState(0);

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const runRef = useRef(false);
  const busyRef = useRef(false);
  const stableRef = useRef(0);
  const sessionRef = useRef(null);
  const timerRef = useRef(null);
  const poseSamplesRef = useRef([]);
  const poseSamplesForRef = useRef(null);

  useEffect(() => {
    let alive = true;
    adminApi.enrollmentConfig().then((cfg) => { if (alive) setConfig(cfg); }).catch((err) => { if (alive) setConfigError(err.message); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (step !== 'camera' || !session || !config?.enabled) return undefined;
    let cancelled = false;
    runRef.current = true;
    busyRef.current = false;
    stableRef.current = 0;
    const pipeline = createBrowserFaceApiPipeline({ modelId: config.model.id, dimension: config.model.dimension });
    setPipelineModel(pipeline.modelId);
    const loop = async () => {
      if (!runRef.current || cancelled) return;
      const video = videoRef.current;
      if (!video || video.readyState < 2) {
        timerRef.current = setTimeout(loop, 150);
        return;
      }
      if (busyRef.current) {
        timerRef.current = setTimeout(loop, 120);
        return;
      }
      busyRef.current = true;
      try {
        const currentSession = sessionRef.current;
        const pose = nextPose(currentSession?.captures || []);
        if (!pose) { runRef.current = false; return; }
        const analysis = await pipeline.analyze(video, pose);
        if (cancelled || !runRef.current) return;
        if (!analysis) {
          stableRef.current = 0; setStableCount(0);
          setLiveStatus('Posisikan wajah di dalam bingkai kamera.');
          return;
        }
        if (!analysis.qualityOk) {
          stableRef.current = 0; setStableCount(0);
          setLiveStatus(analysis.qualityReason || 'Kualitas gambar belum cukup.');
          return;
        }
        if (!analysis.poseOk) {
          stableRef.current = 0; setStableCount(0);
          setLiveStatus(analysis.poseGuide || `Arahkan wajah: ${POSE_LABELS[pose]}`);
          return;
        }
        stableRef.current += 1;
        setStableCount(stableRef.current);
        if (stableRef.current < REQUIRED_STABLE) {
          setLiveStatus(`Wajah terdeteksi. Tahan posisi (${stableRef.current}/${REQUIRED_STABLE})...`);
          return;
        }
        if (poseSamplesForRef.current !== pose) {
          poseSamplesForRef.current = pose;
          poseSamplesRef.current = [];
        }
        poseSamplesRef.current.push(analysis.descriptor);
        const poseCollected = poseSamplesRef.current.length;
        const donePoses = (currentSession.captures || []).filter((c) => c.passed).length;
        const totalCollected = Math.min(TOTAL_ENROLL_SAMPLES, donePoses * SAMPLES_PER_POSE + poseCollected);
        setSampleCount(totalCollected);
        if (poseCollected < SAMPLES_PER_POSE) {
          setLiveStatus(`Merekam pose ${POSE_LABELS[pose]}: ${poseCollected}/${SAMPLES_PER_POSE} sampel (total ${totalCollected}/${TOTAL_ENROLL_SAMPLES})`);
          return;
        }
        stableRef.current = 0;
        setStableCount(0);
        const centroid = averageDescriptors(poseSamplesRef.current) || analysis.descriptor;
        poseSamplesForRef.current = null;
        poseSamplesRef.current = [];
        setLiveStatus(`Menyimpan template pose ${POSE_LABELS[pose]} dari ${SAMPLES_PER_POSE} sampel...`);
        const res = await adminApi.submitEnrollmentCapture(currentSession.id, {
          pose, qualityScore: analysis.qualityScore, passed: true, descriptor: centroid,
        });
        if (cancelled) return;
        sessionRef.current = res.session;
        setSession(res.session);
        if (res.session.status === 'ready_for_review') {
          runRef.current = false;
          setSampleCount(TOTAL_ENROLL_SAMPLES);
          setLiveStatus(`Ketiga pose terekam dari ${TOTAL_ENROLL_SAMPLES} sampel. Menunggu review operator.`);
          setStep('review');
          return;
        }
        const next = nextPose(res.session.captures || []);
        setLiveStatus(next ? `Pose ${POSE_LABELS[pose]} tersimpan. Berikutnya: ${POSE_LABELS[next]}` : 'Capture selesai.');
      } catch (err) {
        if (!cancelled) setLiveStatus(`Gagal memproses frame: ${err.message || err}`);
      } finally {
        busyRef.current = false;
        if (runRef.current && !cancelled) timerRef.current = setTimeout(loop, 60);
      }
    };

    (async () => {
      try {
        setLiveStatus('Memuat model enrollment...');
        await pipeline.ensureReady();
        if (cancelled) return;
        if (!videoRef.current) return;
        setLiveStatus('Membuka kamera dalam aplikasi...');
        const stream = await openCamera(videoRef.current, 'user');
        if (cancelled) { stopStream(stream); return; }
        streamRef.current = stream;
        setLiveStatus(`Kamera aktif. Posisi: ${POSE_LABELS[nextPose(sessionRef.current?.captures || []) || 'front']}`);
        loop();
      } catch (err) {
        if (!cancelled) setLiveStatus(cameraErrorMessage(err));
      }
    })();

    return () => {
      cancelled = true;
      runRef.current = false;
      clearTimeout(timerRef.current);
      stopStream(streamRef.current);
      streamRef.current = null;
    };
  }, [step, session?.id, config?.enabled]);

  async function beginEnrollment() {
    if (!identityVerified) { setError('Verifikasi identitas karyawan wajib dikonfirmasi.'); return; }
    if (!consentVersion.trim()) { setError('Versi consent wajib diisi.'); return; }
    if (!config?.enabled) { setError('Enrollment dinonaktifkan oleh feature flag server.'); return; }
    setBusy(true); setError('');
    setSampleCount(0);
    poseSamplesRef.current = [];
    poseSamplesForRef.current = null;
    try {
      const consent = await adminApi.grantConsent(employee.id, consentVersion.trim(), consentNotes.trim());
      const created = await adminApi.createEnrollmentSession({ employeeId: employee.id, consentRecordId: consent.consentRecord.id, modelId: config.model.id });
      sessionRef.current = created.session;
      setSession(created.session);
      setStep('camera');
    } catch (err) {
      setError(err.message || 'Gagal memulai enrollment.');
    } finally { setBusy(false); }
  }

  async function cancelEnrollment(message) {
    try {
      if (session && !['approved', 'rejected', 'cancelled'].includes(session.status)) await adminApi.cancelEnrollment(session.id);
    } catch { /* ignore */ }
    if (message) notify(message, 'info');
    onDone?.();
    onClose();
  }

  async function review(decision) {
    if (!session) return;
    if (decision === 'reject' && !rejectReason.trim()) { setError('Alasan penolakan wajib diisi.'); return; }
    setBusy(true); setError('');
    try {
      const res = await adminApi.reviewEnrollment(session.id, { decision, notes: reviewNotes.trim(), reason: rejectReason.trim() });
      setResult(res);
      setStep('done');
      notify(decision === 'approve' ? `Enrollment disetujui. Template v${res.template?.templateVersion} dipublikasikan.` : 'Enrollment ditolak.', decision === 'approve' ? 'success' : 'info');
      onDone?.();
    } catch (err) {
      setError(err.message || 'Gagal menyimpan review.');
    } finally { setBusy(false); }
  }

  const currentPose = session ? nextPose(session.captures || []) : null;
  const captures = session?.captures || [];

  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" style={{ maxWidth: 720 }}>
        <div className="modal-head">
          <div>
            <h3>Enrollment Wajah · {employee.name}</h3>
            <p>Employee ID: {employee.employeeId} · {employee.department || 'Tanpa departemen'}</p>
          </div>
          <button className="icon-btn" type="button" onClick={() => (step === 'setup' || step === 'done' ? onClose() : cancelEnrollment('Enrollment dibatalkan.'))} disabled={busy} aria-label="Tutup"><Icon name="x" size={16} /></button>
        </div>
        <div className="modal-body">
          {step === 'setup' && (
            <div className="admin-form">
              {configError && <p className="form-error">{configError}</p>}
              {!config && !configError && <p>Memuat konfigurasi enrollment...</p>}
              {config && (
                <>
                  <div className={`card card-pad ${config.enabled ? '' : 'danger'}`} style={{ marginBottom: 12 }}>
                    <strong>{config.enabled ? 'Pipeline enrollment tersedia (eksperimental)' : 'Enrollment dinonaktifkan'}</strong>
                    <p className="panel-sub">Model: {config.model.id}{config.model.dimension ? ` (${config.model.dimension}-d)` : ''} · Raw photo disimpan: {config.rawPhotosStored ? 'ya' : 'tidak'} · {config.notice}</p>
                    {!config.enabled && <p className="form-error">Aktifkan feature flag server BIOMETRIC_ENROLLMENT_ENABLED untuk lingkungan pengembangan. Model belum boleh dianggap siap produksi.</p>}
                  </div>
                  <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                    <input type="checkbox" checked={identityVerified} onChange={(e) => setIdentityVerified(e.target.checked)} />
                    <span>Saya sudah memverifikasi identitas karyawan ini sesuai prosedur HR sebelum enrollment.</span>
                  </label>
                  <div className="form-grid" style={{ marginTop: 12 }}>
                    <div className="field-group"><label>Versi consent</label><div className="input"><input value={consentVersion} onChange={(e) => setConsentVersion(e.target.value)} placeholder="consent_v1" /></div></div>
                    <div className="field-group"><label>Catatan consent (opsional)</label><div className="input"><input value={consentNotes} onChange={(e) => setConsentNotes(e.target.value)} /></div></div>
                  </div>
                  <p className="panel-sub">Alur: consent tercatat → kamera terbuka di dalam dashboard → {TOTAL_ENROLL_SAMPLES} sampel wajah ({SAMPLES_PER_POSE} per pose depan, kiri, kanan) direkam otomatis saat kualitas & pose lolos lalu dirata-rata per pose → operator review → approve/reject. Citra mentah tidak dikirim/disimpan; hanya descriptor dari model terkonfigurasi.</p>
                  {error && <p className="form-error">{error}</p>}
                  <div className="modal-actions">
                    <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>Batal</button>
                    <button type="button" className="btn primary" onClick={beginEnrollment} disabled={busy || !config.enabled}><Icon name="camera" size={14} /> {busy ? 'Memproses...' : 'Catat Consent & Mulai Enrollment'}</button>
                  </div>
                </>
              )}
            </div>
          )}

          {step === 'camera' && (
            <div>
              <div style={{ position: 'relative', background: '#000', borderRadius: 12, overflow: 'hidden', aspectRatio: '4 / 3' }}>
                <video ref={videoRef} autoPlay playsInline muted style={{ width: '100%', height: '100%', objectFit: 'cover', transform: 'scaleX(-1)' }} />
                <div style={{ position: 'absolute', top: 10, left: 10, right: 10, padding: '6px 10px', background: 'rgba(0,0,0,.55)', color: '#fff', borderRadius: 8, fontSize: 13 }}>
                  {currentPose ? POSE_LABELS[currentPose] : 'Menyelesaikan capture...'}
                </div>
              </div>
              <p style={{ marginTop: 8 }}>{liveStatus} {stableCount > 0 ? `(${stableCount}/${REQUIRED_STABLE})` : ''}</p>
              <p className="panel-sub">Sampel terkumpul: {sampleCount}/{TOTAL_ENROLL_SAMPLES} ({SAMPLES_PER_POSE} per pose).</p>
              <p className="panel-sub">Model aktif: {pipelineModel || config?.model.id} (eksperimental, belum tervalidasi produksi).</p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                {ENROLLMENT_POSES.map((pose) => {
                  const c = captures.find((x) => x.pose === pose && x.passed);
                  return <span key={pose} className={`badge ${c ? 'ok' : ''}`}>{POSE_LABELS[pose]}: {c ? `OK (${Math.round(c.qualityScore)})` : 'menunggu'}</span>;
                })}
              </div>
              {error && <p className="form-error">{error}</p>}
              <div className="modal-actions">
                <button type="button" className="btn ghost" onClick={() => cancelEnrollment('Enrollment dibatalkan.')}><Icon name="x" size={13} /> Batalkan Enrollment</button>
              </div>
            </div>
          )}

          {step === 'review' && session && (
            <div>
              <div className="card card-pad" style={{ marginBottom: 12 }}>
                <strong>Hasil capture untuk direview operator</strong>
                <p className="panel-sub">Tiga pose wajib lolos kualitas. Tiga gambar bukan bukti otomatis identitas/liveness — operator tetap wajib memverifikasi secara tersupervisi.</p>
                {captures.map((c) => (
                  <div key={c.pose} style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0' }}>
                    <span>{POSE_LABELS[c.pose] || c.pose}</span>
                    <span className={`badge ${c.passed ? 'ok' : 'leave'}`}>{c.passed ? `Lolos · kualitas ${Math.round(c.qualityScore)}` : `Gagal: ${c.failureReason}`}</span>
                  </div>
                ))}
              </div>
              <div className="field-group"><label>Catatan review operator</label><div className="input"><input value={reviewNotes} onChange={(e) => setReviewNotes(e.target.value)} placeholder="Contoh: identitas & kehadiran fisik diverifikasi" /></div></div>
              <div className="field-group" style={{ marginTop: 10 }}><label>Alasan bila ditolak</label><div className="input"><input value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} /></div></div>
              {error && <p className="form-error">{error}</p>}
              <div className="modal-actions">
                <button type="button" className="btn ghost" onClick={() => review('reject')} disabled={busy || !canApproveSession(session.status, captures)}>Tolak</button>
                <button type="button" className="btn primary" onClick={() => review('approve')} disabled={busy || !canApproveSession(session.status, captures)}><Icon name="check" size={14} /> {busy ? 'Menyimpan...' : 'Approve & Publikasikan Template'}</button>
              </div>
            </div>
          )}

          {step === 'done' && result && (
            <div>
              <h4>{result.session.status === 'approved' ? 'Enrollment disetujui' : 'Enrollment ditolak'}</h4>
              {result.template && <p>Template v{result.template.templateVersion} ({result.template.modelId}, {result.template.dimension}-d) dipublikasikan. Package version: {result.packageVersion ?? '—'}</p>}
              {result.session.status === 'rejected' && <p>Alasan: {result.session.rejectionReason}</p>}
              <div className="modal-actions"><button className="btn primary" type="button" onClick={onClose}>Selesai</button></div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
