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

// Jendela sampel pendek agar pemindaian cepat, tetap dengan rata-rata beberapa
// bingkai supaya descriptor cukup stabil.
const SCAN_SAMPLE_WINDOW = 4;
const SCAN_STABLE_FRAMES = Math.max(2, Math.min(GOOD_FRAMES_REQUIRED, 2));
const SCAN_MISMATCH_LIMIT = 22;
// Feedback sukses/gagal tampil 2,5 detik lalu kamera kembali ke kondisi siap.
const FEEDBACK_MS = 2500;
// Cooldown singkat agar wajah yang sama tidak tercatat ganda.
const COOLDOWN_MS = 3500;
// Area panduan oval di dalam lingkaran kamera. Wajah di luar area ini tidak dipindai.
const GUIDE_RX = 0.27;
const GUIDE_RY = 0.36;
// Ring progres melingkar di tepi lingkaran kamera.
const RING_RADIUS = 47;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function isFaceInGuide(mapped) {
  if (!mapped?.box || !mapped.width || !mapped.height) return false;
  const cx = mapped.box.x + mapped.box.w / 2;
  const cy = mapped.box.y + mapped.box.h / 2;
  const nx = (cx - mapped.width / 2) / (mapped.width * GUIDE_RX);
  const ny = (cy - mapped.height / 2) / (mapped.height * GUIDE_RY);
  return nx * nx + ny * ny <= 1;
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
  const points = (det.landmarks?.positions || []).map((p) => ({ x: mapX(p.x), y: mapY(p.y) }));
  return {
    width: rect.width,
    height: rect.height,
    box: { x: x1, y: y1, w: Math.max(1, x2 - x1), h: Math.max(1, y2 - y1) },
    points,
  };
}

export default function FaceScanOverlay({ users = [], records = [], onRecorded, onClose }) {
  const [phase, setPhase] = useState('starting'); // starting | ready | scanning | success | error
  const [progress, setProgress] = useState(0);
  const [mesh, setMesh] = useState(null);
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
  const scoresRef = useRef([]);
  const skipUntilRef = useRef(0);
  const usersRef = useRef(users);
  const recordsRef = useRef(records);
  usersRef.current = users;
  recordsRef.current = records;

  // Layar dibuat terang penuh selama halaman scan terbuka, lalu dikembalikan.
  // Latar putih berfungsi sebagai pemantul cahaya tambahan ke wajah.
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
    scoresRef.current = [];
    skipUntilRef.current = 0;
    setMesh(null);
    setPhase('starting');
    setProgress(0);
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
      scoresRef.current = [];
      stableRef.current = 0;
      badRef.current = 0;
      setMesh(null);
      setProgress(0);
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
      setProgress(100);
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
        setMesh(mapped);
        if (det && !isFaceInGuide(mapped)) {
          samplesRef.current = [];
          scoresRef.current = [];
          stableRef.current = 0;
          badRef.current = 0;
          setProgress(0);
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
          } else {
            stableRef.current = 0;
            badRef.current += 1;
          }

          // Progres ring mengikuti rata-rata skor kecocokan terbaru, sama seperti uji live admin.
          const recent = [...scoresRef.current.slice(-4), currentScore];
          scoresRef.current = recent;
          const avgScore = Math.round(recent.reduce((a, b) => a + b, 0) / recent.length);
          setProgress(Math.min(99, avgScore));

          if (fullWindow && match && currentScore >= MATCH_SCORE_THRESHOLD && stableRef.current >= SCAN_STABLE_FRAMES) {
            triggerSuccess(match);
          } else if (fullWindow && badRef.current >= SCAN_MISMATCH_LIMIT) {
            triggerError();
          }
        } else {
          samplesRef.current = [];
          scoresRef.current = [];
          stableRef.current = 0;
          badRef.current = 0;
          setProgress(0);
          setPhase('ready');
        }
      } catch (err) {
        console.warn('face detect error', err);
      } finally {
        busyRef.current = false;
      }
      if (runRef.current && !cancelled) timerRef.current = setTimeout(tick, 110);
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

  // Warna ring mengikuti gaya uji live admin: abu-abu saat menunggu,
  // biru saat memindai, hijau emerald saat berhasil.
  const tone = phase === 'success' ? 'success' : phase === 'error' ? 'error' : progress > 0 ? 'scanning' : 'idle';
  const statusText = fatalError
    ? fatalError
    : phase === 'success'
      ? 'Verifikasi berhasil'
      : phase === 'error'
        ? 'Wajah tidak dikenali'
        : phase === 'scanning'
          ? 'Memindai wajah...'
          : 'Posisikan wajah Anda';

  return (
    <div className="scan-screen scan-simple">
      <div className="scan-simple-top">
        <button type="button" className="scan-simple-close" onClick={onClose} aria-label="Tutup pemindaian">
          <Icon name="x" size={22} />
        </button>
      </div>

      <div className="scan-simple-body">
        <div className={`scan-ring-wrap tone-${tone}`}>
          <svg className="scan-ring" viewBox="0 0 100 100" aria-hidden="true">
            <circle className="scan-ring-track" cx="50" cy="50" r={RING_RADIUS} />
            <circle
              className="scan-ring-fill"
              cx="50"
              cy="50"
              r={RING_RADIUS}
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={RING_CIRCUMFERENCE * (1 - progress / 100)}
            />
          </svg>

          <div className="scan-simple-circle" ref={stageRef}>
            <video ref={videoRef} className="scan-simple-video" autoPlay playsInline muted />
            {phase === 'starting' && (
              <div className="scan-simple-loading">
                <span className="spinner dark" />
                <span>Menyiapkan kamera...</span>
              </div>
            )}
            {fatalError && (
              <div className="scan-simple-fatal">
                <Icon name="alert" size={34} />
              </div>
            )}
            {mesh && (
              <svg
                className="scan-mesh-layer"
                viewBox={`0 0 ${mesh.width} ${mesh.height}`}
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <g className={`scan-mesh${phase === 'scanning' ? ' is-capturing' : ''}`}>
                  {mesh.points.map((p, idx) => (
                    <circle key={idx} className="scan-mesh-dot" cx={p.x} cy={p.y} r="1.7" />
                  ))}
                </g>
              </svg>
            )}
            <svg className="scan-simple-oval" viewBox="0 0 248 248" preserveAspectRatio="none" aria-hidden="true">
              <ellipse
                className="scan-simple-oval-path"
                cx="124"
                cy="124"
                rx={GUIDE_RX * 248}
                ry={GUIDE_RY * 248}
              />
            </svg>
          </div>
        </div>

        <div className={`scan-simple-caption tone-${tone}`}>
          <div className="scan-direction">
            <Icon name={tone === 'success' ? 'check' : tone === 'error' ? 'alert' : 'target'} size={15} />
            <strong>{statusText}</strong>
          </div>
          {!fatalError && (
            <p className="scan-direction-sub">
              {tone === 'success'
                ? 'Wajah cocok dengan data yang terdaftar.'
                : tone === 'error'
                  ? 'Tetap hadapkan wajah lurus ke kamera.'
                  : `Progres pemindaian ${progress}%`}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
