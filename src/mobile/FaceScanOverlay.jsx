import { useEffect, useRef, useState } from 'react';
import Icon from '../components/Icon.jsx';
import {
  GOOD_FRAMES_REQUIRED,
  MATCH_SCORE_THRESHOLD,
  averageDescriptors,
  cameraErrorMessage,
  captureSnapshot,
  detectFace,
  identifyBestMatch,
  loadFaceModels,
  openCamera,
  stopStream,
} from '../lib/face.js';
import { getDailyState, todayStr } from '../lib/store.js';

// Tahap pengujian: pemindaian dibuat lebih lama dengan merata-rata banyak
// bingkai agar descriptor lebih stabil dan akurat.
const SCAN_SAMPLE_WINDOW = 8;
const SCAN_STABLE_FRAMES = Math.max(GOOD_FRAMES_REQUIRED, 4);
const SCAN_MISMATCH_LIMIT = 22;
// Area panduan ( ) di tengah layar. Wajah di luar area ini tidak dipindai.
const GUIDE_RX = 0.24;
const GUIDE_RY = 0.16;

function isFaceInGuide(mapped) {
  if (!mapped?.box || !mapped.width || !mapped.height) return false;
  const cx = mapped.box.x + mapped.box.w / 2;
  const cy = mapped.box.y + mapped.box.h / 2;
  const nx = (cx - mapped.width / 2) / (mapped.width * GUIDE_RX);
  const ny = (cy - mapped.height / 2) / (mapped.height * GUIDE_RY);
  return nx * nx + ny * ny <= 1;
}

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatDate(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`);
  return d.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

function mapDetectionToScreen(det, video, stage) {
  if (!det?.detection?.box || !video || !stage) return null;
  const rect = stage.getBoundingClientRect();
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || !rect.width || !rect.height) return null;
  const scale = Math.min(rect.width / vw, rect.height / vh);
  const offsetX = (rect.width - vw * scale) / 2;
  const offsetY = (rect.height - vh * scale) / 2;
  const mapX = (x) => rect.width - (offsetX + x * scale);
  const mapY = (y) => offsetY + y * scale;
  const b = det.detection.box;
  const x1 = mapX(b.x + b.width);
  const x2 = mapX(b.x);
  const y1 = mapY(b.y);
  const y2 = mapY(b.y + b.height);
  const points = (det.landmarks?.positions || []).map((p) => ({ x: mapX(p.x), y: mapY(p.y) }));
  return {
    width: rect.width,
    height: rect.height,
    box: { x: x1, y: y1, w: Math.max(1, x2 - x1), h: Math.max(1, y2 - y1) },
    points,
    confidence: Math.round((det.detection.score || 0) * 100),
  };
}

export default function FaceScanOverlay({ users = [], records = [], onRecorded, onClose }) {
  const [phase, setPhase] = useState('starting'); // starting | scanning | success | fail | error
  const [status, setStatus] = useState('Menyiapkan kamera...');
  const [detected, setDetected] = useState(false);
  const [score, setScore] = useState(0);
  const [overlay, setOverlay] = useState(null);
  const [progress, setProgress] = useState({ samples: 0, stable: 0 });
  const [result, setResult] = useState(null);
  const [failInfo, setFailInfo] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [retryKey, setRetryKey] = useState(0);

  const stageRef = useRef(null);
  const videoRef = useRef(null);
  const bgVideoRef = useRef(null);
  const streamRef = useRef(null);
  const timerRef = useRef(null);
  const runRef = useRef(false);
  const busyRef = useRef(false);
  const stableRef = useRef(0);
  const badRef = useRef(0);
  const samplesRef = useRef([]);
  const usersRef = useRef(users);
  const recordsRef = useRef(records);
  usersRef.current = users;
  recordsRef.current = records;

  useEffect(() => {
    let cancelled = false;
    runRef.current = false;
    busyRef.current = false;
    stableRef.current = 0;
    badRef.current = 0;
    samplesRef.current = [];
    setPhase('starting');
    setStatus('Menyiapkan model pengenalan wajah...');
    setDetected(false);
    setScore(0);
    setOverlay(null);
    setProgress({ samples: 0, stable: 0 });
    setResult(null);
    setFailInfo(null);
    setErrorMsg('');

    const registeredUsers = (usersRef.current || []).filter((u) => (u.faceDescriptors || []).length > 0);
    if (!registeredUsers.length) {
      setPhase('error');
      setErrorMsg('Belum ada wajah terdaftar di perangkat. Daftarkan wajah di Admin Dashboard, lalu sinkronkan ulang dari halaman Server.');
      return undefined;
    }

    const releaseStream = () => {
      stopStream(streamRef.current);
      streamRef.current = null;
      if (videoRef.current) videoRef.current.srcObject = null;
      if (bgVideoRef.current) bgVideoRef.current.srcObject = null;
    };

    const finishSuccess = async (match) => {
      const video = videoRef.current;
      const snapshot = captureSnapshot(video, 640);
      releaseStream();
      const now = new Date();
      const date = todayStr(now);
      const mode = getDailyState(match.username, recordsRef.current, date).nextType;
      const record = {
        id: `${now.getTime()}-${match.username}-${mode}`,
        username: match.username,
        name: match.name,
        type: mode,
        date,
        timestamp: now.toISOString(),
        matchScore: match.score,
        distance: Number(match.distance.toFixed(3)),
        photo: snapshot || '',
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
      releaseStream();
      setFailInfo({
        score: match ? match.score : 0,
        distance: match ? Number(match.distance.toFixed(3)) : null,
        guessName: match?.name || '',
        guessUsername: match?.username || '',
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
        const mapped = det ? mapDetectionToScreen(det, video, stageRef.current) : null;
        if (det && !isFaceInGuide(mapped)) {
          setDetected(false);
          setScore(0);
          setOverlay(
            mapped
              ? { ...mapped, matched: false, guessName: '', guessUsername: '', guessScore: 0 }
              : null
          );
          samplesRef.current = [];
          stableRef.current = 0;
          badRef.current = 0;
          setProgress({ samples: 0, stable: 0 });
          setStatus('Posisikan wajah di tengah bingkai ( )');
        } else if (det) {
          setDetected(true);
          samplesRef.current.push(Array.from(det.descriptor));
          if (samplesRef.current.length > SCAN_SAMPLE_WINDOW) samplesRef.current.shift();
          const sampleCount = samplesRef.current.length;
          const descriptor =
            sampleCount >= 3 ? averageDescriptors(samplesRef.current) || det.descriptor : det.descriptor;
          const match = identifyBestMatch(descriptor, registeredUsers);
          const currentScore = match ? match.score : 0;
          const fullWindow = sampleCount >= SCAN_SAMPLE_WINDOW;
          setScore(currentScore);
          if (!fullWindow) {
            stableRef.current = 0;
            badRef.current = 0;
          }
          setProgress({ samples: sampleCount, stable: stableRef.current });
          if (mapped) {
            setOverlay({
              ...mapped,
              matched: fullWindow && currentScore >= MATCH_SCORE_THRESHOLD,
              guessName: match?.name || '',
              guessUsername: match?.username || '',
              guessScore: currentScore,
            });
          }
          if (!fullWindow) {
            setStatus(
              `Mengumpulkan sampel wajah (${sampleCount}/${SCAN_SAMPLE_WINDOW}) — tahan posisi...`
            );
          } else if (match && currentScore >= MATCH_SCORE_THRESHOLD) {
            stableRef.current += 1;
            badRef.current = 0;
            setProgress({ samples: sampleCount, stable: stableRef.current });
            setStatus(
              `Wajah dikenali: ${match.name} (${currentScore}%) — verifikasi ${Math.min(
                stableRef.current,
                SCAN_STABLE_FRAMES
              )}/${SCAN_STABLE_FRAMES}...`
            );
            if (stableRef.current >= SCAN_STABLE_FRAMES) {
              runRef.current = false;
              await finishSuccess(match);
              return;
            }
          } else {
            stableRef.current = 0;
            badRef.current += 1;
            setProgress({ samples: sampleCount, stable: 0 });
            setStatus(
              match
                ? `Kemiripan ${currentScore}% dengan ${match.name} — minimal ${MATCH_SCORE_THRESHOLD}% untuk absen`
                : 'Wajah terdeteksi — mencocokkan...'
            );
            if (badRef.current >= SCAN_MISMATCH_LIMIT) {
              runRef.current = false;
              finishFail(match);
              return;
            }
          }
        } else {
          setDetected(false);
          setOverlay(null);
          samplesRef.current = [];
          stableRef.current = 0;
          badRef.current = 0;
          setProgress({ samples: 0, stable: 0 });
          setStatus('Posisikan wajah di dalam bingkai');
        }
      } catch (err) {
        console.warn('face detect error', err);
      } finally {
        busyRef.current = false;
      }
      if (runRef.current && !cancelled) timerRef.current = setTimeout(tick, 180);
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
        const bgVideo = bgVideoRef.current;
        if (bgVideo) {
          bgVideo.srcObject = stream;
          bgVideo.play().catch(() => {});
        }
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
      releaseStream();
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
            <h2 className="h2">{r.type === 'in' ? 'Absen Masuk Berhasil' : 'Absen Pulang Berhasil'}</h2>
            <p className="sub">Wajah dikenali oleh sistem.</p>
          </div>
          <div className="card proof">
            <div className="proof-head">
              <div className="selfie">
                {result.snapshot ? <img src={result.snapshot} alt="Selfie" /> : <Icon name="user" size={26} />}
              </div>
              <div className="proof-who">
                <strong>{r.name}</strong>
                <span>@{r.username}</span>
                <span className={`pill sm ${r.type === 'in' ? 'success' : 'info-pill'}`}>
                  {r.type === 'in' ? 'Masuk' : 'Pulang'} · {formatTime(r.timestamp)}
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
            {r.type === 'in'
              ? 'Scan berikutnya untuk pengguna yang sama akan mencatat Absen Jam Pulang.'
              : 'Scan berikutnya untuk pengguna yang sama akan mencatat Absen Jam Masuk (mode uji coba).'}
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
            <h2 className="h2">Wajah Tidak Dikenali</h2>
            <p className="sub" style={{ maxWidth: 290 }}>
              Kemiripan wajah belum mencapai {MATCH_SCORE_THRESHOLD}% dengan wajah terdaftar mana pun. Pastikan wajah tidak
              tertutup dan pencahayaan cukup.
            </p>
          </div>
          <div className="card proof">
            <div className="proof-head">
              <div className="selfie">
                <Icon name="user" size={26} />
              </div>
              <div className="proof-who">
                <strong>{failInfo?.guessName || 'Tidak ada kecocokan'}</strong>
                <span>
                  {failInfo?.guessName
                    ? `Kemiripan terdekat · @${failInfo.guessUsername}`
                    : 'Belum ada wajah terdaftar yang cocok'}
                </span>
                <span className="pill sm danger-pill">Tidak cocok</span>
              </div>
            </div>
            <div className="hr" />
            <div className="drow">
              <Icon name="target" size={15} />
              <div>
                <span className="lbl">Skor kemiripan</span>
                <p>
                  {failInfo?.score ?? 0}%{failInfo?.distance != null ? ` · jarak ${failInfo.distance}` : ''} · minimal{' '}
                  {MATCH_SCORE_THRESHOLD}%
                </p>
              </div>
            </div>
            <div className="track warn">
              <i style={{ width: `${Math.max(4, Math.min(100, failInfo?.score || 0))}%` }} />
            </div>
            <div className="drow">
              <Icon name="alert" size={15} />
              <div>
                <span className="lbl">Penyebab umum</span>
                <p>Kacamata gelap, masker, cahaya redup, wajah terlalu jauh, atau wajah belum terdaftar</p>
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
            <h2 className="h2">Scan Tidak Tersedia</h2>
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

  const tagStyle = overlay
    ? {
        left: Math.max(10, Math.min(overlay.width - 195, overlay.box.x)),
        top: overlay.box.y > 96 ? overlay.box.y - 8 : overlay.box.y + overlay.box.h + 12,
        transform: overlay.box.y > 96 ? 'translateY(-100%)' : 'none',
      }
    : undefined;

  return (
    <div className="scan-screen scan-live" ref={stageRef}>
      <video ref={bgVideoRef} className="scan-video-bg" autoPlay playsInline muted aria-hidden="true" />
      <video ref={videoRef} className="scan-video-full" autoPlay playsInline muted />
      <div className="scan-live-scrim" />
      <svg
        className={`scan-guide${detected ? ' is-ok' : ''}`}
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path className="scan-guide-arc" d="M 38 34 C 25 40, 25 60, 38 66" />
        <path className="scan-guide-arc" d="M 62 34 C 75 40, 75 60, 62 66" />
      </svg>
      {phase === 'starting' && (
        <div className="scan-loader">
          <span className="spinner" />
          <span>{status}</span>
        </div>
      )}
      {detected && overlay && (
        <>
          <svg
            className="face-box-layer"
            viewBox={`0 0 ${overlay.width} ${overlay.height}`}
            preserveAspectRatio="none"
          >
            <rect
              className={`face-box-rect ${overlay.matched ? 'is-ok' : ''}`}
              x={overlay.box.x}
              y={overlay.box.y}
              width={overlay.box.w}
              height={overlay.box.h}
              rx="10"
            />
            {overlay.points.map((p, idx) => (
              <circle
                key={idx}
                className={`face-box-dot ${overlay.matched ? 'is-ok' : ''}`}
                cx={p.x}
                cy={p.y}
                r="1.7"
              />
            ))}
          </svg>
          <div
            className={`face-tag ${overlay.matched ? 'is-ok' : 'is-warn'}`}
            style={tagStyle}
          >
            <strong>{overlay.guessName || 'Belum dikenali'}</strong>
            <span>
              {overlay.guessName ? `@${overlay.guessUsername} · ${overlay.guessScore}%` : 'Mencocokkan wajah...'}
            </span>
            {overlay.guessName && !overlay.matched && (
              <em>
                {progress.samples < SCAN_SAMPLE_WINDOW ? 'Mengumpulkan sampel...' : 'Kemiripan belum cukup'}
              </em>
            )}
          </div>
        </>
      )}
      <div className="scan-live-ui">
        <div className="scan-top">
          <button className="scan-cancel" onClick={onClose} aria-label="Batal">
            <Icon name="x" size={18} />
          </button>
          <div className="scan-badge">
            <span className="live-dot" />
            Kamera depan · pemindaian multi-bingkai real-time
          </div>
        </div>
        <div className="scan-heading">
          <h2>Verifikasi Wajah</h2>
          <p>
            Wajah terbaca otomatis dan dipindai bertahap, minimal {MATCH_SCORE_THRESHOLD}% kemiripan
          </p>
        </div>
        <div className="grow" />
        <div className="scan-panel">
          <div className="scan-panel-head">
            <strong>Absen Masuk / Pulang Otomatis</strong>
            <span className={`pill sm ${detected ? 'success' : 'neutral-pill'}`}>
              {detected ? 'Wajah terdeteksi' : 'Menunggu wajah'}
            </span>
          </div>
          <div className="scan-status">
            <span className={`status-dot ${detected ? 'on' : ''}`} />
            {status}
          </div>
          <div className="scan-score-row">
            <span>
              Kemiripan: {score}% · minimal {MATCH_SCORE_THRESHOLD}%
            </span>
            <span>{overlay?.guessName || 'Mencari kecocokan...'}</span>
          </div>
          <div className="scan-track-wrap">
            <div className="track">
              <i
                style={{
                  width: `${detected ? Math.max(4, Math.min(100, score)) : 0}%`,
                  background: score >= MATCH_SCORE_THRESHOLD ? 'var(--success)' : 'var(--warning)',
                }}
              />
            </div>
            <span className="scan-track-mark" style={{ left: `${MATCH_SCORE_THRESHOLD}%` }} />
          </div>
          <div className="scan-detail-row">
            <span>Deteksi wajah: {detected && overlay ? overlay.confidence : 0}%</span>
            <span>Landmark: {detected && overlay ? overlay.points.length : 0} titik</span>
          </div>
          <div className="scan-detail-row">
            <span>
              Sampel: {progress.samples}/{SCAN_SAMPLE_WINDOW}
            </span>
            <span>
              Verifikasi: {Math.min(progress.stable, SCAN_STABLE_FRAMES)}/{SCAN_STABLE_FRAMES}
            </span>
          </div>
          <p className="scan-hint">
            <Icon name="info" size={12} />
            Kamera depan tanpa zoom. Tahan wajah di bingkai sampai {SCAN_SAMPLE_WINDOW} sampel terkumpul dan verifikasi
            stabil mencapai minimal {MATCH_SCORE_THRESHOLD}%; absen tercatat otomatis.
          </p>
        </div>
      </div>
    </div>
  );
}
