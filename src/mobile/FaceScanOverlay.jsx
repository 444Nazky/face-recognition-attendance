import { useEffect, useRef, useState } from 'react';
import Icon from '../components/Icon.jsx';
import {
  MATCH_SCORE_THRESHOLD,
  bestMatchForUser,
  cameraErrorMessage,
  captureSnapshot,
  detectFace,
  loadFaceModels,
  openCamera,
  stopStream,
} from '../lib/face.js';
import { todayStr } from '../lib/store.js';

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatDate(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`);
  return d.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

export default function FaceScanOverlay({ user, mode, endpoint, onRecorded, onClose }) {
  const [phase, setPhase] = useState('starting'); // starting | scanning | success | fail | error
  const [status, setStatus] = useState('Menyiapkan kamera...');
  const [detected, setDetected] = useState(false);
  const [score, setScore] = useState(0);
  const [result, setResult] = useState(null);
  const [failInfo, setFailInfo] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [retryKey, setRetryKey] = useState(0);

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const timerRef = useRef(null);
  const runRef = useRef(false);
  const busyRef = useRef(false);
  const stableRef = useRef(0);

  const typeLabel = mode === 'in' ? 'Absen Jam Masuk' : 'Absen Jam Pulang';

  useEffect(() => {
    let cancelled = false;
    runRef.current = false;
    busyRef.current = false;
    stableRef.current = 0;
    setPhase('starting');
    setStatus('Menyiapkan model pengenalan wajah...');
    setDetected(false);
    setScore(0);
    setResult(null);
    setFailInfo(null);
    setErrorMsg('');

    const descriptors = user.faceDescriptors || [];

    const finishSuccess = async (match) => {
      const video = videoRef.current;
      const snapshot = captureSnapshot(video, 320);
      stopStream(streamRef.current);
      streamRef.current = null;
      const now = new Date();
      const record = {
        id: `${now.getTime()}-${user.username}-${mode}`,
        username: user.username,
        name: user.name,
        type: mode,
        date: todayStr(now),
        timestamp: now.toISOString(),
        matchScore: match.score,
        distance: Number(match.distance.toFixed(3)),
        pending: true,
      };
      setResult({ record, snapshot, match, synced: false });
      setPhase('success');
      if (onRecorded) {
        const res = await onRecorded(record);
        setResult((prev) => (prev ? { ...prev, synced: Boolean(res?.synced) } : prev));
      }
    };

    const finishFail = (match) => {
      stopStream(streamRef.current);
      streamRef.current = null;
      setFailInfo({
        score: match ? match.score : 0,
        distance: match ? Number(match.distance.toFixed(3)) : null,
      });
      setPhase('fail');
    };

    const tick = async () => {
      if (!runRef.current || cancelled) return;
      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0) {
        timerRef.current = setTimeout(tick, 200);
        return;
      }
      if (busyRef.current) {
        timerRef.current = setTimeout(tick, 120);
        return;
      }
      busyRef.current = true;
      try {
        const det = await detectFace(video);
        if (!runRef.current || cancelled) return;
        if (det) {
          setDetected(true);
          if (!descriptors.length) {
            runRef.current = false;
            setPhase('error');
            setErrorMsg('Wajah belum terdaftar. Daftarkan wajah di Admin Dashboard, lalu sinkronkan ulang.');
            stopStream(streamRef.current);
            return;
          }
          const match = bestMatchForUser(det.descriptor, descriptors);
          stableRef.current += 1;
          if (match && match.score >= MATCH_SCORE_THRESHOLD) {
            setScore(match.score);
            setStatus('Wajah dikenali — memproses absen...');
            if (stableRef.current >= 2) {
              runRef.current = false;
              await finishSuccess(match);
              return;
            }
          } else {
            if (match) setScore(match.score);
            setStatus('Wajah terdeteksi — mencocokkan...');
            if (stableRef.current >= 4) {
              runRef.current = false;
              finishFail(match);
              return;
            }
          }
        } else {
          setDetected(false);
          stableRef.current = 0;
          setStatus('Posisikan wajah di dalam bingkai');
        }
      } catch (err) {
        console.warn('face detect error', err);
      }
      busyRef.current = false;
      if (runRef.current && !cancelled) timerRef.current = setTimeout(tick, 200);
    };

    (async () => {
      try {
        await loadFaceModels();
        if (cancelled) return;
        setStatus('Membuka kamera depan...');
        const stream = await openCamera(videoRef.current, 'user');
        if (cancelled) {
          stopStream(stream);
          return;
        }
        streamRef.current = stream;
        runRef.current = true;
        setPhase('scanning');
        setStatus('Posisikan wajah di dalam bingkai');
        tick();
      } catch (err) {
        if (!cancelled) {
          setPhase('error');
          setErrorMsg(cameraErrorMessage(err));
        }
      }
    })();

    return () => {
      cancelled = true;
      runRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
      stopStream(streamRef.current);
      streamRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retryKey]);

  const retry = () => setRetryKey((k) => k + 1);

  if (phase === 'success' && result) {
    const r = result.record;
    return (
      <div className="scan-screen success-screen">
        <div className="scan-result">
          <div className="success-head">
            <div className="success-mark">
              <Icon name="check" size={38} />
            </div>
            <h2 className="h2">{mode === 'in' ? 'Absen Masuk Berhasil' : 'Absen Pulang Berhasil'}</h2>
            <p className="sub">Wajah dikenali oleh sistem.</p>
          </div>
          <div className="card proof">
            <div className="proof-head">
              <div className="selfie">
                {result.snapshot ? <img src={result.snapshot} alt="Selfie" /> : <Icon name="user" size={26} />}
              </div>
              <div className="proof-who">
                <strong>{user.name}</strong>
                <span>@{user.username}</span>
                <span className={`pill sm ${mode === 'in' ? 'success' : 'info-pill'}`}>
                  {mode === 'in' ? 'Masuk' : 'Pulang'} · {formatTime(r.timestamp)}
                </span>
              </div>
            </div>
            <div className="hr" />
            <div className="drow">
              <Icon name="calendar" size={15} />
              <div>
                <span className="lbl">Tanggal</span>
                <p>{formatDate(r.date)}</p>
              </div>
            </div>
            <div className="drow">
              <Icon name="target" size={15} />
              <div>
                <span className="lbl">Skor kemiripan wajah</span>
                <p className="green-text">
                  {result.match.score}% · jarak {result.match.distance.toFixed(3)}
                </p>
              </div>
            </div>
            <div className="drow">
              <Icon name="cloud" size={15} />
              <div>
                <span className="lbl">Penyimpanan</span>
                <p>{result.synced ? 'Tersimpan di perangkat & server' : 'Tersimpan lokal — menunggu sinkronisasi'}</p>
              </div>
            </div>
          </div>
          <p className="note">
            <Icon name="shield" size={12} />
            {mode === 'in'
              ? 'Tombol di Beranda sekarang berubah menjadi Absen Jam Pulang.'
              : 'Tombol tetap Absen Jam Pulang sampai berganti hari.'}
          </p>
          <div className="grow" />
          <button className="btn primary big" onClick={onClose}>
            <Icon name="check" size={19} />
            Selesai
          </button>
        </div>
      </div>
    );
  }

  if (phase === 'fail') {
    return (
      <div className="scan-screen success-screen">
        <div className="scan-result">
          <div className="success-head">
            <div className="error-mark">
              <Icon name="x" size={36} />
            </div>
            <h2 className="h2">Wajah Tidak Cocok</h2>
            <p className="sub" style={{ maxWidth: 290 }}>
              Wajah yang terbaca bukan wajah akun <b>{user.name}</b>. Pastikan wajah tidak tertutup dan pencahayaan cukup.
            </p>
          </div>
          <div className="card proof">
            <div className="proof-head">
              <div className="selfie">
                <Icon name="user" size={26} />
              </div>
              <div className="proof-who">
                <strong>{user.name}</strong>
                <span>Akun yang sedang login</span>
                <span className="pill sm danger-pill">Tidak cocok</span>
              </div>
            </div>
            <div className="hr" />
            <div className="drow">
              <Icon name="target" size={15} />
              <div>
                <span className="lbl">Skor kemiripan</span>
                <p>
                  {failInfo?.score ?? 0}%{failInfo?.distance != null ? ` · jarak ${failInfo.distance}` : ''} · ambang batas{' '}
                  {MATCH_SCORE_THRESHOLD}%
                </p>
              </div>
            </div>
            <div className="track warn">
              <i style={{ width: `${Math.max(4, failInfo?.score || 0)}%` }} />
            </div>
            <div className="drow">
              <Icon name="alert" size={15} />
              <div>
                <span className="lbl">Penyebab umum</span>
                <p>Kacamata gelap, masker, cahaya redup, atau wajah terlalu jauh</p>
              </div>
            </div>
          </div>
          <div className="grow" />
          <button className="btn primary" onClick={retry}>
            <Icon name="refresh" size={17} />
            Coba Lagi
          </button>
          <button className="btn ghost" onClick={onClose}>
            Batal
          </button>
        </div>
      </div>
    );
  }

  if (phase === 'error') {
    return (
      <div className="scan-screen success-screen">
        <div className="scan-result">
          <div className="success-head">
            <div className="error-mark">
              <Icon name="alert" size={36} />
            </div>
            <h2 className="h2">Kamera Tidak Tersedia</h2>
            <p className="sub" style={{ maxWidth: 290 }}>
              {errorMsg}
            </p>
          </div>
          <div className="grow" />
          <button className="btn primary" onClick={retry}>
            <Icon name="refresh" size={17} />
            Coba Lagi
          </button>
          <button className="btn ghost" onClick={onClose}>
            Tutup
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="scan-screen">
      <div className="scan-bg-a" />
      <div className="scan-bg-b" />
      <div className="scan-top">
        <button className="scan-cancel" onClick={onClose} aria-label="Batal">
          <Icon name="x" size={18} />
        </button>
        <div className="scan-badge">
          <span className="live-dot" />
          Kamera depan · deteksi real-time
        </div>
      </div>
      <div className="scan-heading">
        <h2>Verifikasi Wajah</h2>
        <p>{typeLabel} · wajah dibaca otomatis saat terdeteksi</p>
      </div>

      <div className={`scanner-frame ${detected ? 'is-detected' : ''}`}>
        <video ref={videoRef} className="scanner-video" autoPlay playsInline muted />
        {phase === 'starting' && (
          <div className="scanner-loading">
            <span className="spinner" />
            <span>{status}</span>
          </div>
        )}
        <div className="scanner-ring" />
        {detected && phase === 'scanning' && <div className="scanner-scanline" />}
      </div>

      <div className="scan-panel">
        <div className="scan-panel-head">
          <strong>{typeLabel}</strong>
          <span className={`pill sm ${detected ? 'success' : 'neutral-pill'}`}>{detected ? 'Wajah terdeteksi' : 'Menunggu wajah'}</span>
        </div>
        <div className="scan-status">
          <span className={`status-dot ${detected ? 'on' : ''}`} />
          {status}
        </div>
        <div className="scan-score-row">
          <span>Kemiripan: {score}%</span>
          <span>{user.name}</span>
        </div>
        <div className="track">
          <i style={{ width: `${detected ? Math.max(8, score) : 0}%`, background: detected ? 'var(--success)' : 'var(--primary)' }} />
        </div>
        <p className="scan-hint">
          <Icon name="info" size={12} />
          Kamera dibuka langsung di dalam aplikasi. Tidak perlu menekan tombol — begitu wajah cocok, absen langsung dicatat.
        </p>
      </div>
      <div className="scan-caption">Jangan tutup aplikasi selama verifikasi</div>
    </div>
  );
}
