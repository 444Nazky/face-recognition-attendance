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
import { disableScanBrightness, enableScanBrightness } from '../lib/brightness.js';

// Tahap pengujian: pemindaian dibuat lebih lama dengan merata-rata banyak
// bingkai agar descriptor lebih stabil dan akurat.
const SCAN_SAMPLE_WINDOW = 8;
const SCAN_STABLE_FRAMES = Math.max(GOOD_FRAMES_REQUIRED, 4);
const SCAN_MISMATCH_LIMIT = 22;
// Feedback sukses/gagal tampil 2,5 detik lalu kamera kembali ke kondisi siap.
const FEEDBACK_MS = 2500;
// Cooldown singkat agar wajah yang sama tidak tercatat ganda.
const COOLDOWN_MS = 3500;
// Area panduan oval di dalam lingkaran kamera. Wajah di luar area ini tidak dipindai.
const GUIDE_RX = 0.27;
const GUIDE_RY = 0.36;

function isFaceInGuide(mapped) {
  if (!mapped?.box || !mapped.width || !mapped.height) return false;
  const cx = mapped.box.x + mapped.box.w / 2;
  const cy = mapped.box.y + mapped.box.h / 2;
  const nx = (cx - mapped.width / 2) / (mapped.width * GUIDE_RX);
  const ny = (cy - mapped.height / 2) / (mapped.height * GUIDE_RY);
  return nx * nx + ny * ny <= 1;
}

function formatTimeColon(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function mapDetectionToScreen(det, video, stage) {
  if (!det?.detection?.box || !video || !stage) return null;
  const rect = stage.getBoundingClientRect();
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || !rect.width || !rect.height) return null;
  const scale = Math.max(rect.width / vw, rect.height / vh);
  const offsetX = (rect.width - vw * scale) / 2;
  const offsetY = (rect.height - vh * scale) / 2;
  const mapX = (x) => rect.width - (offsetX + x * scale);
  const mapY = (y) => offsetY + y * scale;
  const b = det.detection.box;
  const x1 = mapX(b.x + b.width);
  const x2 = mapX(b.x);
  const y1 = mapY(b.y);
  const y2 = mapY(b.y + b.height);
  return {
    width: rect.width,
    height: rect.height,
    box: { x: x1, y: y1, w: Math.max(1, x2 - x1), h: Math.max(1, y2 - y1) },
  };
}

export default function FaceScanOverlay({ users = [], records = [], onRecorded, onClose }) {
  const [phase, setPhase] = useState('starting'); // starting | ready | scanning | success | error
  const [feedback, setFeedback] = useState(null);
  const [feedbackKey, setFeedbackKey] = useState(0);
  const [fatalError, setFatalError] = useState('');

  const stageRef = useRef(null);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const timerRef = useRef(null);
  const resetTimerRef = useRef(null);
  const runRef = useRef(false);
  const busyRef = useRef(false);
  const stableRef = useRef(0);
  const badRef = useRef(0);
  const samplesRef = useRef([]);
  const skipUntilRef = useRef(0);
  const usersRef = useRef(users);
  const recordsRef = useRef(records);
  usersRef.current = users;
  recordsRef.current = records;

  // Layar dibuat terang penuh selama halaman scan terbuka, lalu dikembalikan.
  useEffect(() => {
    enableScanBrightness();
    return () => {
      disableScanBrightness();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    runRef.current = false;
    busyRef.current = false;
    stableRef.current = 0;
    badRef.current = 0;
    samplesRef.current = [];
    skipUntilRef.current = 0;
    setPhase('starting');
    setFeedback(null);
    setFatalError('');

    const registeredUsers = (usersRef.current || []).filter((u) => (u.faceDescriptors || []).length > 0);
    if (!registeredUsers.length) {
      setFatalError('Belum ada wajah terdaftar. Daftarkan wajah di Admin Dashboard, lalu sinkronkan ulang.');
      setPhase('error');
      return undefined;
    }

    const releaseStream = () => {
      stopStream(streamRef.current);
      streamRef.current = null;
      if (videoRef.current) videoRef.current.srcObject = null;
    };

    const resetToReady = () => {
      if (cancelled) return;
      samplesRef.current = [];
      stableRef.current = 0;
      badRef.current = 0;
      setFeedback(null);
      setPhase('ready');
    };

    const scheduleReset = () => {
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
      resetTimerRef.current = setTimeout(resetToReady, FEEDBACK_MS);
    };

    const triggerSuccess = (match) => {
      const now = new Date();
      const date = todayStr(now);
      const mode = getDailyState(match.username, recordsRef.current, date).nextType;
      const snapshot = captureSnapshot(videoRef.current, 640);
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

      samplesRef.current = [];
      stableRef.current = 0;
      badRef.current = 0;
      skipUntilRef.current = Date.now() + COOLDOWN_MS;
      setFeedback({ kind: 'success', name: match.name, type: mode, time: formatTimeColon(now) });
      setFeedbackKey((key) => key + 1);
      setPhase('success');
      scheduleReset();
      if (onRecorded) {
        try {
          Promise.resolve(onRecorded(record)).catch(() => {});
        } catch {
          // tetap lanjut; data lokal disimpan oleh pemanggil
        }
      }
    };

    const triggerError = () => {
      samplesRef.current = [];
      stableRef.current = 0;
      badRef.current = 0;
      skipUntilRef.current = Date.now() + FEEDBACK_MS;
      setFeedback({ kind: 'error' });
      setFeedbackKey((key) => key + 1);
      setPhase('error');
      scheduleReset();
    };

    const tick = async () => {
      if (!runRef.current || cancelled) return;
      if (Date.now() < skipUntilRef.current) {
        timerRef.current = setTimeout(tick, 150);
        return;
      }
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
          samplesRef.current = [];
          stableRef.current = 0;
          badRef.current = 0;
          setPhase('ready');
        } else if (det) {
          setPhase('scanning');
          samplesRef.current.push(Array.from(det.descriptor));
          if (samplesRef.current.length > SCAN_SAMPLE_WINDOW) samplesRef.current.shift();
          const sampleCount = samplesRef.current.length;
          const descriptor =
            sampleCount >= 3 ? averageDescriptors(samplesRef.current) || det.descriptor : det.descriptor;
          const match = identifyBestMatch(descriptor, registeredUsers);
          const currentScore = match ? match.score : 0;
          const fullWindow = sampleCount >= SCAN_SAMPLE_WINDOW;

          if (!fullWindow) {
            stableRef.current = 0;
            badRef.current = 0;
          } else if (match && currentScore >= MATCH_SCORE_THRESHOLD) {
            stableRef.current += 1;
            badRef.current = 0;
            if (stableRef.current >= SCAN_STABLE_FRAMES) {
              triggerSuccess(match);
            }
          } else {
            stableRef.current = 0;
            badRef.current += 1;
            if (badRef.current >= SCAN_MISMATCH_LIMIT) {
              triggerError();
            }
          }
        } else {
          samplesRef.current = [];
          stableRef.current = 0;
          badRef.current = 0;
          setPhase('ready');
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
        const stream = await openCamera(videoRef.current, 'user');
        if (cancelled) {
          stopStream(stream);
          return;
        }
        streamRef.current = stream;
        runRef.current = true;
        setPhase('ready');
        tick();
      } catch (err) {
        if (!cancelled) {
          setFatalError(cameraErrorMessage(err));
          setPhase('error');
        }
      }
    })();

    return () => {
      cancelled = true;
      runRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
      releaseStream();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const visualState = phase === 'starting' ? 'ready' : phase;
  const statusText = fatalError
    ? fatalError
    : phase === 'success'
      ? 'Absen berhasil'
      : phase === 'error'
        ? 'Wajah tidak dikenali'
        : phase === 'scanning'
          ? 'Memindai wajah...'
          : phase === 'ready'
            ? 'Posisikan wajah di dalam bingkai'
            : 'Menyiapkan kamera...';
  const showResultBar = (phase === 'success' || phase === 'error') && !fatalError;

  return (
    <div className="scan-screen scan-light scan-dark">
      <div className="scan-topbar">
        <button type="button" className="scan-close" onClick={onClose} aria-label="Tutup pemindaian">
          <Icon name="x" size={22} />
        </button>
        <span className="scan-topbar-title">Pemindaian Wajah</span>
        <span className="scan-topbar-spacer" aria-hidden="true" />
      </div>

      <div className="scan-stage">
        <div className="scan-feedback-slot">
          {phase === 'success' && feedback?.kind === 'success' && (
            <div className="scan-success-popup" key={feedbackKey}>
              <Icon name="check" size={15} />
              <span>
                {feedback.name} • {feedback.type === 'in' ? 'Masuk' : 'Pulang'} {feedback.time} • Berhasil
              </span>
            </div>
          )}
        </div>

        <div className={`scan-circle-wrap state-${visualState}`}>
          <div className={`scan-circle state-${visualState}`} ref={stageRef}>
            <video ref={videoRef} className="scan-video-circle" autoPlay playsInline muted />
            {phase === 'starting' && (
              <div className="scan-circle-loading">
                <span className="spinner" />
              </div>
            )}
            {fatalError && (
              <div className="scan-circle-fatal">
                <Icon name="alert" size={34} />
              </div>
            )}
            {phase === 'scanning' && !fatalError && <span className="scan-laser" aria-hidden="true" />}
            <svg className="scan-oval" viewBox="0 0 248 248" preserveAspectRatio="none" aria-hidden="true">
              <ellipse
                className={`scan-oval-path state-${visualState}`}
                cx="124"
                cy="124"
                rx={GUIDE_RX * 248}
                ry={GUIDE_RY * 248}
              />
            </svg>
          </div>
          {phase === 'success' && (
            <span className="scan-badge-circle success">
              <Icon name="check" size={18} />
            </span>
          )}
          {phase === 'error' && (
            <span className="scan-badge-circle error">
              <Icon name="x" size={18} />
            </span>
          )}
        </div>

        <p className={`scan-status-text state-${visualState}`}>{statusText}</p>

        {showResultBar && (
          <div className="scan-progress-wrap">
            <span className={`scan-progress ${phase}`} key={feedbackKey} />
          </div>
        )}
      </div>
    </div>
  );
}
