import { useEffect, useRef, useState } from 'react';
import Icon from '../components/Icon.jsx';
import {
  MATCH_SCORE_THRESHOLD,
  averageDescriptors,
  cameraErrorMessage,
  captureSnapshot,
  checkFrameQuality,
  checkScanPose,
  detectFace,
  euclideanDistance,
  identifyBestMatch,
  loadFaceModels,
  openCamera,
  stopStream,
} from '../lib/face.js';
import { getDailyState, todayStr } from '../lib/store.js';
import { disableScanBrightness, enableScanBrightness } from '../lib/brightness.js';
import {
  PAD_MAX_OBSERVATION_MS,
  SCAN_COOLDOWN_DEFAULT_SEC,
  boxAreaJump,
  isLateResult,
  nextAttemptId,
  nextNotificationState,
  normalizeCooldownSec,
  notificationFor,
  padWindowDecision,
  presentationVerdict,
} from '../lib/scanPolicy.js';

// Jendela sampel pendek agar pemindaian cepat, tetap dengan rata-rata beberapa
// bingkai supaya descriptor cukup stabil.
const SCAN_SAMPLE_WINDOW = 2;
const SCAN_STABLE_FRAMES = 1;
// Feedback sukses/gagal memakai jeda dari pengaturan (1-10 detik) lalu kamera kembali siap.
// Jeda antar siklus deteksi singkat agar wajah dikenal selesai di bawah 1 detik.
const SCAN_TICK_MS = 16;
// Batas simpangan descriptor antar bingkai agar wajah tidak bertukar di tengah scan.
const DESCRIPTOR_DRIFT_MAX = 0.55;
// Wajah tidak dikenal harus dilaporkan maksimal 4 detik.
const UNKNOWN_FACE_TIMEOUT_MS = 3500;

// Ring progres melingkar 360° di sekeliling lingkaran kamera.
const RING_RADIUS = 48;
const RING_STROKE = 1.6;

function initials(name = '') {
  return (
    name
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join('') || '?'
  );
}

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

export default function FaceScanOverlay({
  users = [],
  records = [],
  onRecorded,
  onClose,
  requestedType = 'in',
  geofence = null,
  guardReady = true,
  cooldownSec = SCAN_COOLDOWN_DEFAULT_SEC,
  padProvider = null,
  padMaxObservationMs = PAD_MAX_OBSERVATION_MS,
}) {
  const feedbackMs = normalizeCooldownSec(cooldownSec) * 1000;
  const [phase, setPhase] = useState('starting'); // starting | ready | scanning | success | error
  const [cameraOn, setCameraOn] = useState(false);
  const [progress, setProgress] = useState(0);
  const [hintText, setHintText] = useState('');
  const [toastInfo, setToastInfo] = useState(null);
  const [errorText, setErrorText] = useState('');
  const [fatalError, setFatalError] = useState('');
  const [verifiedUser, setVerifiedUser] = useState(null);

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
  const scanStartRef = useRef(0);
  const faceSeenAtRef = useRef(0);
  const lastFaceAtRef = useRef(0);
  const unknownTimerRef = useRef(null);
  const settledRef = useRef(false);
  const padStartRef = useRef(0);
  const padObservationsRef = useRef([]);
  const padBusyRef = useRef(false);
  const attemptRef = useRef(0);
  const notificationRef = useRef({ kind: null, streak: 0 });
  const analysisStartRef = useRef(0);
  const descriptorJumpsRef = useRef(0);
  const boxJumpsRef = useRef(0);
  const prevDescriptorRef = useRef(null);
  const prevBoxAreaRef = useRef(0);
  const usersRef = useRef(users);
  const recordsRef = useRef(records);
  const guardRef = useRef(guardReady);
  usersRef.current = users;
  recordsRef.current = records;
  guardRef.current = guardReady;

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
    scanStartRef.current = 0;
    faceSeenAtRef.current = 0;
    lastFaceAtRef.current = 0;
    settledRef.current = false;
    padStartRef.current = 0;
    padObservationsRef.current = [];
    padBusyRef.current = false;
    analysisStartRef.current = 0;
    descriptorJumpsRef.current = 0;
    boxJumpsRef.current = 0;
    prevDescriptorRef.current = null;
    prevBoxAreaRef.current = 0;
    attemptRef.current = nextAttemptId(attemptRef.current);
    notificationRef.current = { kind: null, streak: 0 };
    if (unknownTimerRef.current) {
      clearTimeout(unknownTimerRef.current);
      unknownTimerRef.current = null;
    }
    setPhase('starting');
    setCameraOn(false);
    setProgress(0);
    setHintText('');
    setToastInfo(null);
    setVerifiedUser(null);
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

    const clearFaceDeadline = () => {
      if (unknownTimerRef.current) {
        clearTimeout(unknownTimerRef.current);
        unknownTimerRef.current = null;
      }
      faceSeenAtRef.current = 0;
      lastFaceAtRef.current = 0;
    };

    const resetToReady = () => {
      if (cancelled) return;
      samplesRef.current = [];
      stableRef.current = 0;
      badRef.current = 0;
      scanStartRef.current = 0;
      settledRef.current = false;
      padStartRef.current = 0;
      padObservationsRef.current = [];
      analysisStartRef.current = 0;
      descriptorJumpsRef.current = 0;
      boxJumpsRef.current = 0;
      prevDescriptorRef.current = null;
      prevBoxAreaRef.current = 0;
      attemptRef.current = nextAttemptId(attemptRef.current);
      clearFaceDeadline();
      setProgress(0);
      setHintText('');
      setToastInfo(null);
      setVerifiedUser(null);
      setErrorText('');
      setPhase('ready');
    };

    const scheduleReset = () => {
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
      resetTimerRef.current = setTimeout(resetToReady, feedbackMs);
    };

    const triggerSuccess = (match) => {
      if (settledRef.current) return;
      settledRef.current = true;
      clearFaceDeadline();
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
      scanStartRef.current = 0;
      attemptRef.current = nextAttemptId(attemptRef.current);
      notificationRef.current = { kind: null, streak: 0 };
      skipUntilRef.current = Date.now() + feedbackMs;
      setHintText('');
      setVerifiedUser({
        name: match.name || '',
        nip: match.nip || '',
        department: match.department || '',
      });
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

    const triggerError = (message = 'Wajah tidak dikenal', subtitle = 'Coba lagi dengan pencahayaan cukup', kind = 'unknown') => {
      if (settledRef.current) return;
      settledRef.current = true;
      clearFaceDeadline();
      samplesRef.current = [];
      stableRef.current = 0;
      badRef.current = 0;
      scanStartRef.current = 0;
      attemptRef.current = nextAttemptId(attemptRef.current);
      skipUntilRef.current = Date.now() + feedbackMs;
      setProgress(0);
      setHintText('');
      setVerifiedUser(null);
      setErrorText(message);
      const notification = nextNotificationState(notificationRef.current, kind);
      notificationRef.current = notification.state;
      if (notification.notify) {
        setToastInfo({
          key: `error-${Date.now()}`,
          type: 'error',
          kind,
          title: message,
          subtitle,
          time: formatWibTime(new Date()),
        });
      }
      setPhase('error');
      scheduleReset();
    };

    // Pengaman batas waktu wajah tidak dikenal: berjalan sejak wajah pertama
    // terdeteksi dan tidak ikut ter-reset oleh kegagalan kualitas/pose sesaat.
    const scheduleUnknownDeadline = () => {
      if (unknownTimerRef.current || settledRef.current) return;
      const check = () => {
        unknownTimerRef.current = null;
        if (!runRef.current || cancelled || settledRef.current || !faceSeenAtRef.current) return;
        const elapsed = Date.now() - faceSeenAtRef.current;
        if (elapsed >= UNKNOWN_FACE_TIMEOUT_MS) {
          const unknownNotification = notificationFor('unknown');
          triggerError(unknownNotification.title, unknownNotification.subtitle, 'unknown');
          return;
        }
        unknownTimerRef.current = setTimeout(check, Math.max(50, UNKNOWN_FACE_TIMEOUT_MS - elapsed));
      };
      unknownTimerRef.current = setTimeout(check, UNKNOWN_FACE_TIMEOUT_MS);
    };

    const tick = async () => {
      if (!runRef.current || cancelled) return;
      // Tunggu pemeriksaan waktu & geofence selesai, kamera tetap tampil.
      if (!guardRef.current) {
        timerRef.current = setTimeout(tick, 120);
        return;
      }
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
        const det = await detectFace(video, { inputSize: 256 });
        if (!runRef.current || cancelled) return;
        // Selama feedback, lewati frame tetapi loop tetap hidup (finally menjadwalkan).
        if (settledRef.current) return;
        if (det) {
          const seenNow = Date.now();
          lastFaceAtRef.current = seenNow;
          if (!faceSeenAtRef.current) faceSeenAtRef.current = seenNow;
          scheduleUnknownDeadline();
          const box = det.detection?.box;
          const quality = checkFrameQuality(video, box);
          const pose = checkScanPose(det);
          if (!quality.ok || !pose.ok) {
            samplesRef.current = [];
            stableRef.current = 0;
            badRef.current = 0;
            scanStartRef.current = 0;
            setHintText(!quality.ok ? quality.reason : pose.guide);
            setProgress(0);
            setPhase('ready');
          } else {
            setHintText('');
            setPhase('scanning');
            if (!scanStartRef.current) scanStartRef.current = Date.now();

            const frameNow = Date.now();
            // PAD_OBSERVATION hanya aktif bila provider PAD nyata tersedia.
            // Tanpa model PAD (kondisi saat ini di WebView) tidak ada klaim spoof:
            // pesan spoof TIDAK PERNAH muncul dari wajah tidak dikenal/error/timeout.
            let padPending = false;
            if (typeof padProvider === 'function') {
              if (!padStartRef.current) padStartRef.current = frameNow;
              const attemptId = attemptRef.current;
              if (!padBusyRef.current) {
                padBusyRef.current = true;
                Promise.resolve()
                  .then(() => padProvider(video, det))
                  .then((observation) => {
                    if (isLateResult(attemptId, attemptRef.current)) return; // hasil terlambat diabaikan
                    const probability = Number(observation?.realProbability);
                    if (Number.isFinite(probability) && probability >= 0 && probability <= 1) {
                      padObservationsRef.current.push(probability);
                    }
                  })
                  .catch(() => {})
                  .finally(() => {
                    padBusyRef.current = false;
                  });
              }
              const decision = padWindowDecision({
                elapsedMs: frameNow - padStartRef.current,
                observations: padObservationsRef.current,
                maxMs: padMaxObservationMs,
              });
              if (decision.action === 'collect') {
                padPending = true;
                setHintText('Memeriksa keaslian wajah...');
                setPhase('scanning');
                setProgress(Math.min(50, Math.round(((frameNow - padStartRef.current) / padMaxObservationMs) * 50)));
              } else if (decision.action === 'inconclusive') {
                padPending = true;
                const n = notificationFor('processing');
                triggerError(n.title, n.subtitle, 'processing');
              } else if (decision.verdict === 'spoof') {
                padPending = true;
                const n = notificationFor('spoof');
                triggerError(n.title, n.subtitle, 'spoof');
              }
            }

            if (!padPending && typeof padProvider !== 'function') {
              // Fallback heuristik presentasi (BUKAN model PAD tersertifikasi):
              // jendela maksimal 2 detik; lompatan descriptor/box berulang
              // menandakan objek yang digerakkan (foto/layar).
              if (!analysisStartRef.current) analysisStartRef.current = frameNow;
              const boxArea = Math.max(1, Number(box?.width || 0) * Number(box?.height || 0));
              const rawForDrift = Array.from(det.descriptor);
              if (prevDescriptorRef.current && euclideanDistance(rawForDrift, prevDescriptorRef.current) > DESCRIPTOR_DRIFT_MAX) {
                descriptorJumpsRef.current += 1;
              }
              prevDescriptorRef.current = rawForDrift;
              if (boxAreaJump(prevBoxAreaRef.current, boxArea)) boxJumpsRef.current += 1;
              prevBoxAreaRef.current = boxArea;
              const verdict = presentationVerdict({
                analysisElapsedMs: frameNow - analysisStartRef.current,
                descriptorJumps: descriptorJumpsRef.current,
                boxJumps: boxJumpsRef.current,
              });
              if (verdict === 'analyzing') {
                padPending = true;
                setHintText('Menganalisis wajah...');
                setPhase('scanning');
                setProgress(Math.min(40, Math.round(((frameNow - analysisStartRef.current) / 2000) * 40)));
              } else if (verdict === 'suspicious') {
                padPending = true;
                const n = notificationFor('spoof');
                triggerError(n.title, n.subtitle, 'spoof');
              }
            }

            if (!padPending) {
            const rawDescriptor = Array.from(det.descriptor);
            const previousAvg =
              samplesRef.current.length >= 2 ? averageDescriptors(samplesRef.current) : null;
            // Tolak lompatan descriptor (wajah berganti / foto diayunkan).
            if (previousAvg && euclideanDistance(rawDescriptor, previousAvg) > DESCRIPTOR_DRIFT_MAX) {
              samplesRef.current = [rawDescriptor];
            } else {
              samplesRef.current.push(rawDescriptor);
              if (samplesRef.current.length > SCAN_SAMPLE_WINDOW) samplesRef.current.shift();
            }
            const sampleCount = samplesRef.current.length;
            const descriptor =
              sampleCount >= 2 ? averageDescriptors(samplesRef.current) || det.descriptor : det.descriptor;
            const match = identifyBestMatch(descriptor, registeredUsers);
            const currentScore = match ? match.score : 0;
            const isMatch = Boolean(match && currentScore >= MATCH_SCORE_THRESHOLD);
            const fullWindow = sampleCount >= SCAN_SAMPLE_WINDOW;

            if (!fullWindow) {
              stableRef.current = 0;
              badRef.current = 0;
            } else if (isMatch) {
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

            const scanElapsed = Date.now() - (faceSeenAtRef.current || Date.now());
            if (!isMatch && scanElapsed >= UNKNOWN_FACE_TIMEOUT_MS) {
              const unknownNotification = notificationFor('unknown');
          triggerError(unknownNotification.title, unknownNotification.subtitle, 'unknown');
            } else if (fullWindow && isMatch && stableRef.current >= SCAN_STABLE_FRAMES) {
              // Validasi per wajah: tipe absen harus sesuai status hari ini.
              const state = getDailyState(match.username, recordsRef.current, todayStr());
              if (requestedType === 'in' && state.nextType === 'out' && state.inRec) {
                triggerError(
                  'Anda sudah absen masuk',
                  'Silakan absen pulang.',
                  'schedule',
                );
              } else if (requestedType === 'out' && state.nextType === 'in') {
                triggerError(
                  state.outRec
                    ? 'Anda sudah absen pulang'
                    : 'Anda belum absen masuk hari ini',
                  state.outRec ? 'Silakan absen masuk kembali.' : 'Silakan absen masuk terlebih dahulu.',
                  'schedule',
                );
              } else {
                triggerSuccess(match);
              }
            }
            }
          }
        } else {
          // Deteksi bisa sesekali gagal satu bingkai; jangan langsung membuang
          // batas waktu wajah tidak dikenal kecuali wajah benar-benar hilang.
          if (!lastFaceAtRef.current || Date.now() - lastFaceAtRef.current >= 700) {
            clearFaceDeadline();
            padStartRef.current = 0;
            padObservationsRef.current = [];
            analysisStartRef.current = 0;
            descriptorJumpsRef.current = 0;
            boxJumpsRef.current = 0;
            prevDescriptorRef.current = null;
            prevBoxAreaRef.current = 0;
          }
          samplesRef.current = [];
          stableRef.current = 0;
          badRef.current = 0;
          scanStartRef.current = 0;
          setHintText('');
          setProgress(0);
          setPhase('ready');
        }
      } catch (err) {
        console.warn('face detect error', err);
        const n = notificationFor('processing');
        triggerError(n.title, n.subtitle, 'processing');
      } finally {
        busyRef.current = false;
        // Selalu jadwalkan ulang dari finally: semua return di dalam try tetap aman.
        if (runRef.current && !cancelled) timerRef.current = setTimeout(tick, SCAN_TICK_MS);
      }
    };

    (async () => {
      try {
        // Muat model bersamaan dengan membuka kamera agar scan pertama langsung cepat.
        const modelsPromise = loadFaceModels();
        modelsPromise.catch(() => {});
        const stream = await openCamera(videoRef.current, 'user');
        if (cancelled) {
          stopStream(stream);
          return;
        }
        streamRef.current = stream;
        setCameraOn(true);
        setPhase('ready');
        await modelsPromise;
        if (cancelled) return;
        runRef.current = true;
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
      if (unknownTimerRef.current) clearTimeout(unknownTimerRef.current);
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
          ? hintText || 'Memindai wajah...'
          : hintText || 'Posisikan wajah Anda';
  const statusTone = phase === 'error' ? 'error' : tone;
  const showToast = (phase === 'success' || phase === 'error') && !fatalError && toastInfo;

  return (
    <div className="scan-screen scan-simple">
      <div className="scan-simple-top">
        <button type="button" className="scan-simple-close" onClick={onClose} aria-label="Tutup pemindaian">
          <Icon name="x" size={22} />
        </button>
      </div>

      <div className="scan-simple-body">
        <div className="scan-circle-wrap relative flex items-center justify-center p-2.5">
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
          <div
            className={`scan-simple-circle${phase === 'success' ? ' is-success' : ''}`}
            ref={stageRef}
          >
            <video ref={videoRef} className="scan-simple-video" autoPlay playsInline muted />
            {!cameraOn && (
              <div className="scan-simple-loading">
                <span className="spinner" />
              </div>
            )}
            {fatalError && (
              <div className="scan-simple-fatal">
                <Icon name="alert" size={34} />
              </div>
            )}
          </div>
        </div>

        {phase === 'success' && verifiedUser && (
          <div className="scan-id-card" role="status" aria-live="polite">
            <div className="scan-id-head">
              <span className="scan-id-avatar" aria-hidden="true">{initials(verifiedUser.name)}</span>
              <div className="scan-id-who">
                <span className="scan-id-label">Nama Lengkap</span>
                <strong>{verifiedUser.name || '-'}</strong>
              </div>
              <span className="scan-id-badge">Terverifikasi</span>
            </div>
            <div className="scan-id-divider" aria-hidden="true" />
            <div className="scan-id-grid">
              <div className="scan-id-box">
                <span className="scan-id-box-label">NIP / ID</span>
                <strong className="scan-id-box-value mono">{verifiedUser.nip || '-'}</strong>
              </div>
              <div className="scan-id-box">
                <span className="scan-id-box-label">Departemen</span>
                <strong className="scan-id-box-value">{verifiedUser.department || '-'}</strong>
              </div>
            </div>
          </div>
        )}

        {!(phase === 'success' && !fatalError) && (
          <div className="scan-simple-caption">
            <p
              className={`scan-simple-status tone-${statusTone}${failed && !fatalError ? ' animate-face-shake' : ''}`}
            >
              {statusText}
            </p>
          </div>
        )}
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
