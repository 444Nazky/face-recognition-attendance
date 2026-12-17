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
const SCAN_SAMPLE_WINDOW = 3;
const SCAN_STABLE_FRAMES = Math.max(2, Math.min(GOOD_FRAMES_REQUIRED, 2));
const SCAN_MISMATCH_LIMIT = 15;
// Feedback sukses/gagal tampil 2,5 detik lalu kamera kembali ke kondisi siap.
const FEEDBACK_MS = 2500;
// Jeda antar siklus deteksi dibuat singkat agar antrean cepat terlayani.
const SCAN_TICK_MS = 80;
// Area panduan oval di dalam lingkaran kamera. Wajah di luar area ini tidak dipindai.
const GUIDE_RX = 0.27;
const GUIDE_RY = 0.36;
// Ring progres melingkar 360° di sekeliling lingkaran kamera.
const RING_RADIUS = 48;
const RING_STROKE = 1.6;

function formatWibTime(date) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Jakarta',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const get = (type) => parts.find((p) => p.type === type)?.value || '00';
    return `${get('hour')}:${get('minute')}:${get('second')} WIB`;
  } catch {
    const wib = new Date(date.getTime() + 7 * 60 * 60 * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(wib.getUTCHours())}:${pad(wib.getUTCMinutes())}:${pad(wib.getUTCSeconds())} WIB`;
  }
}

function isFaceInGuide(mapped) {
  if (!mapped?.box || !mapped.width || !mapped.height) return false;
  const cx = mapped.box.x + mapped.box.w / 2;
  const cy = mapped.box.y + mapped.box.h / 2;
  const nx = (cx - mapped.width / 2) / (mapped.width * GUIDE_RX);
  const ny = (cy - mapped.height / 2) / (mapped.height * GUIDE_RY);
  return nx * nx + ny * ny <= 1;
}

// Eye Aspect Ratio untuk mendeteksi kedipan mata (anti-spoofing liveness).
function eyeAspectRatio(points) {
  if (!points || points.length < 6) return null;
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const horizontal = 2 * dist(points[0], points[3]);
  if (!horizontal) return null;
  const vertical = dist(points[1], points[5]) + dist(points[2], points[4]);
  return vertical / horizontal;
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

export default function FaceScanOverlay({
  users = [],
  records = [],
  onRecorded,
  onClose,
  requestedType = 'in',
  geofence = null,
}) {
  const [phase, setPhase] = useState('starting'); // starting | ready | scanning | success | error
  const [progress, setProgress] = useState(0);
  const [livenessHint, setLivenessHint] = useState(false);
  const [toastInfo, setToastInfo] = useState(null);
  const [errorText, setErrorText] = useState('');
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
  const eyesClosedRef = useRef(false);
  const livenessRef = useRef(false);
  const matchSinceRef = useRef(0);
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
    skipUntilRef.current = 0;
    eyesClosedRef.current = false;
    livenessRef.current = false;
    matchSinceRef.current = 0;
    setPhase('starting');
    setProgress(0);
    setLivenessHint(false);
    setToastInfo(null);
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
      eyesClosedRef.current = false;
      livenessRef.current = false;
      matchSinceRef.current = 0;
      setProgress(0);
      setLivenessHint(false);
      setToastInfo(null);
      setErrorText('');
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
        lat: geofence?.lat ?? null,
        lng: geofence?.lng ?? null,
        accuracy: geofence?.accuracy ?? null,
        geofence: geofence?.locationName || '',
        pending: true,
      };

      samplesRef.current = [];
      stableRef.current = 0;
      badRef.current = 0;
      eyesClosedRef.current = false;
      livenessRef.current = false;
      matchSinceRef.current = 0;
      skipUntilRef.current = Date.now() + FEEDBACK_MS;
      setLivenessHint(false);
      setToastInfo({
        key: record.id,
        type: 'success',
        title: `${match.name} - Absen ${mode === 'in' ? 'Masuk' : 'Pulang'}`,
        subtitle: 'Berhasil',
        time: formatWibTime(now),
      });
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

    const triggerError = (message = 'Wajah tidak dikenal', subtitle = 'Coba lagi dengan pencahayaan cukup') => {
      samplesRef.current = [];
      stableRef.current = 0;
      badRef.current = 0;
      eyesClosedRef.current = false;
      livenessRef.current = false;
      matchSinceRef.current = 0;
      skipUntilRef.current = Date.now() + FEEDBACK_MS;
      setProgress(0);
      setLivenessHint(false);
      setErrorText(message);
      setToastInfo({
        key: `error-${Date.now()}`,
        type: 'error',
        title: message,
        subtitle,
        time: formatWibTime(new Date()),
      });
      setPhase('error');
      scheduleReset();
    };

    const tick = async () => {
      if (!runRef.current || cancelled) return;
      if (Date.now() < skipUntilRef.current) {
        timerRef.current = setTimeout(tick, SCAN_TICK_MS);
        return;
      }
      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0) {
        timerRef.current = setTimeout(tick, 160);
        return;
      }
      if (busyRef.current) {
        timerRef.current = setTimeout(tick, SCAN_TICK_MS);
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
          matchSinceRef.current = 0;
          setLivenessHint(false);
          setProgress(0);
          setPhase('ready');
        } else if (det) {
          setPhase('scanning');

          // Liveness: wajah asli harus berkedip. Foto/cetakan statis tidak lolos.
          const earLeft = eyeAspectRatio(det.landmarks?.getLeftEye());
          const earRight = eyeAspectRatio(det.landmarks?.getRightEye());
          const ear = earLeft != null && earRight != null ? (earLeft + earRight) / 2 : earLeft ?? earRight;
          if (ear != null) {
            if (ear < 0.18) {
              eyesClosedRef.current = true;
            } else if (eyesClosedRef.current && ear > 0.24) {
              eyesClosedRef.current = false;
              livenessRef.current = true;
              setLivenessHint(false);
            }
          }

          samplesRef.current.push(Array.from(det.descriptor));
          if (samplesRef.current.length > SCAN_SAMPLE_WINDOW) samplesRef.current.shift();
          const sampleCount = samplesRef.current.length;
          const descriptor =
            sampleCount >= 2 ? averageDescriptors(samplesRef.current) || det.descriptor : det.descriptor;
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

          // Progres ring naik bertahap mengikuti sampel dan stabilitas wajah,
          // lalu 100% saat verifikasi berhasil.
          const sampleRatio = Math.min(1, sampleCount / SCAN_SAMPLE_WINDOW);
          const stableRatio = Math.min(1, stableRef.current / SCAN_STABLE_FRAMES);
          setProgress(Math.min(99, Math.round((sampleRatio * 0.5 + stableRatio * 0.5) * 100)));

          if (fullWindow && match && currentScore >= MATCH_SCORE_THRESHOLD && !livenessRef.current) {
            // Wajah cocok tetapi belum ada kedipan: minta liveness, jangan catat dulu.
            if (!matchSinceRef.current) matchSinceRef.current = Date.now();
            setLivenessHint(true);
            if (Date.now() - matchSinceRef.current > 10000) {
              triggerError('Verifikasi liveness gagal', 'Kedipkan mata saat wajah dipindai.');
            }
          } else if (fullWindow && match && currentScore >= MATCH_SCORE_THRESHOLD && stableRef.current >= SCAN_STABLE_FRAMES) {
            // Validasi per wajah: tipe absen harus sesuai status hari ini.
            const state = getDailyState(match.username, recordsRef.current, todayStr());
            if (requestedType === 'in' && state.nextType === 'out' && state.inRec) {
              triggerError(
                'Anda sudah absen masuk',
                'Silakan absen pulang.',
              );
            } else if (requestedType === 'out' && state.nextType === 'in') {
              triggerError(
                state.outRec
                  ? 'Anda sudah absen pulang'
                  : 'Anda belum absen masuk hari ini',
                state.outRec ? 'Silakan absen masuk kembali.' : 'Silakan absen masuk terlebih dahulu.',
              );
            } else {
              triggerSuccess(match);
            }
          } else if (fullWindow && badRef.current >= SCAN_MISMATCH_LIMIT) {
            triggerError();
          }
        } else {
          samplesRef.current = [];
          stableRef.current = 0;
          badRef.current = 0;
          matchSinceRef.current = 0;
          setLivenessHint(false);
          setProgress(0);
          setPhase('ready');
        }
      } catch (err) {
        console.warn('face detect error', err);
      } finally {
        busyRef.current = false;
      }
      if (runRef.current && !cancelled) timerRef.current = setTimeout(tick, SCAN_TICK_MS);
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

  const tone = phase === 'success' ? 'success' : phase === 'error' ? 'error' : phase === 'scanning' ? 'scanning' : 'idle';
  const failed = phase === 'error';
  const ringDone = phase === 'success' || failed;
  const ringColor = phase === 'success'
    ? '#10B981'
    : failed
      ? '#EF4444'
      : progress > 0
        ? '#2563EB'
        : '#9CA3AF';
  const statusText = fatalError
    ? fatalError
    : phase === 'success'
      ? 'Verifikasi berhasil'
      : phase === 'error'
        ? errorText || 'Wajah tidak dikenali'
        : phase === 'scanning'
          ? livenessHint
            ? 'Kedipkan mata untuk verifikasi...'
            : 'Memindai wajah...'
          : 'Posisikan wajah Anda';
  const showToast = (phase === 'success' || phase === 'error') && !fatalError && toastInfo;

  return (
    <div className="scan-screen scan-simple">
      <div className="scan-simple-top">
        <button type="button" className="scan-simple-close" onClick={onClose} aria-label="Tutup pemindaian">
          <Icon name="x" size={22} />
        </button>
      </div>

      <div className="scan-simple-body">
        <div
          className={`scan-circle-wrap relative flex items-center justify-center p-2.5${failed && !fatalError ? ' animate-face-shake' : ''}`}
        >
          <svg
            className="scan-progress-ring absolute inset-0 w-full h-full -rotate-90 pointer-events-none"
            viewBox="0 0 100 100"
            aria-hidden="true"
          >
            <circle cx="50" cy="50" r={RING_RADIUS} fill="none" stroke="#E5E7EB" strokeWidth={RING_STROKE} />
            <circle
              className="scan-progress-value"
              cx="50"
              cy="50"
              r={RING_RADIUS}
              fill="none"
              strokeWidth={RING_STROKE}
              pathLength="100"
              strokeLinecap="round"
              stroke={ringColor}
              strokeDasharray={ringDone ? 'none' : '100'}
              strokeDashoffset={ringDone ? 0 : 100 - progress}
            />
          </svg>
          <div className="scan-simple-circle" ref={stageRef}>
            <video ref={videoRef} className="scan-simple-video" autoPlay playsInline muted />
            {fatalError && (
              <div className="scan-simple-fatal">
                <Icon name="alert" size={34} />
              </div>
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

        <div className="scan-simple-caption">
          <p
            className={`scan-simple-status tone-${tone}${failed && !fatalError ? ' animate-face-shake' : ''}`}
          >
            {statusText}
          </p>
        </div>
      </div>

      {showToast && (
        <div
          key={toastInfo.key}
          className={`scan-toast ${toastInfo.type === 'error' ? 'is-error' : 'is-success'}`}
          role="status"
          aria-live="polite"
        >
          <div className="scan-toast-body">
            <span className="scan-toast-icon">
              <Icon name={toastInfo.type === 'error' ? 'alert' : 'check'} size={16} />
            </span>
            <div className="scan-toast-info">
              <strong>{toastInfo.title}</strong>
              {toastInfo.subtitle && <span>{toastInfo.subtitle}</span>}
            </div>
            <span className="scan-toast-time">{toastInfo.time}</span>
          </div>
          <div className="scan-toast-bar-track">
            <div className="scan-toast-bar" />
          </div>
        </div>
      )}
    </div>
  );
}
