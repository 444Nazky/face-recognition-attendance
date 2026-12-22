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
  PAD_INFERENCE_TIMEOUT_MS,
  PAD_MAX_OBSERVATION_MS,
  PadObservationSession,
  SCAN_COOLDOWN_DEFAULT_SEC,
  SCAN_DETECT_TIMEOUT_MS,
  SCAN_MAX_MS,
  SCAN_MIN_MS,
  ScanAttemptGate,
  SCAN_PROGRESS_RECOGNIZE_START,
  nextNotificationState,
  normalizeCooldownSec,
  notificationFor,
  padDebugLabel,
  padStageProgress,
  recognizeStageProgress,
  scanMaxElapsed,
  scanMinElapsed,
  scanTimeProgress,
  withTimeout,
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
// Jeda antar permintaan inferensi PAD agar kegagalan cepat tidak membuat busy-loop.
const PAD_PROBE_INTERVAL_MS = 120;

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
  const notificationRef = useRef({ kind: null, streak: 0 });
  const meshCanvasRef = useRef(null);
  // Debug sementara: data gambar terakhir untuk hitbox + facemesh.
  const debugRef = useRef({ box: null, landmarks: null, padProbability: null, padState: null });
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
    const gate = new ScanAttemptGate();
    const padSession = new PadObservationSession({ maxMs: padMaxObservationMs });
    const padEnabled = typeof padProvider === 'function';
    // Jika model PAD gagal dimuat, scan tetap boleh berjalan tanpa klaim spoof.
    let padActive = padEnabled;
    let scanStage = 'idle'; // idle -> pad -> recognize
    let nextPadProbeAt = 0;
    // Hasil PAD terminal yang ditahan sampai jendela minimal 3 detik tercapai.
    let pendingDecision = null;
    let detachTrack = () => {};

    runRef.current = false;
    busyRef.current = false;
    stableRef.current = 0;
    badRef.current = 0;
    samplesRef.current = [];
    skipUntilRef.current = 0;
    scanStartRef.current = 0;
    faceSeenAtRef.current = 0;
    lastFaceAtRef.current = 0;
    notificationRef.current = { kind: null, streak: 0 };
    if (unknownTimerRef.current) {
      clearTimeout(unknownTimerRef.current);
      unknownTimerRef.current = null;
    }
    gate.startNew();
    padSession.reset(gate.current());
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

    // Gambar hitbox + facemesh 68 titik + label PAD di atas video (mode selfie
    // dicerminkan, teks tetap terbaca). Hanya untuk diagnosis sementara.
    const drawDebugOverlay = () => {
      const canvas = meshCanvasRef.current;
      const video = videoRef.current;
      if (!canvas || !video || !video.videoWidth) return;
      // Samakan resolusi canvas dengan ukuran tampil supaya koordinat deteksi
      // bisa dipetakan persis seperti video yang dirender.
      const W = Math.round(canvas.clientWidth) || video.videoWidth;
      const H = Math.round(canvas.clientHeight) || video.videoHeight;
      if (canvas.width !== W || canvas.height !== H) {
        canvas.width = W;
        canvas.height = H;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, W, H);
      const dbg = debugRef.current;
      const box = dbg.box;
      if (!box) return;
      // Video memakai object-fit: cover, jadi hitung skala dan crop yang sama
      // agar hitbox/facemesh menempel tepat di wajah yang terlihat.
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const scale = Math.max(W / vw, H / vh);
      const offsetX = (W - vw * scale) / 2;
      const offsetY = (H - vh * scale) / 2;
      const px = (x) => offsetX + x * scale;
      const py = (y) => offsetY + y * scale;
      // Video selfie dicerminkan (scaleX(-1)); koordinat ikut dicerminkan.
      const mx = (x) => W - px(x);
      const mxr = (x, w) => mx(x + w);
      const color = dbg.padState === 'real' ? '#00e676' : dbg.padState === 'spoof' ? '#ff1744' : '#ffb300';

      const pts = dbg.landmarks;
      if (pts && pts.length >= 68) {
        const ranges = [[0, 16], [17, 21], [22, 26], [27, 30], [31, 35], [36, 41, true], [42, 47, true], [48, 59, true], [60, 67, true]];
        ctx.save();
        ctx.lineWidth = Math.max(1, W / 640);
        ctx.strokeStyle = 'rgba(0, 255, 200, 0.75)';
        for (const [a, b, closed] of ranges) {
          ctx.beginPath();
          for (let i = a; i <= b; i += 1) {
            const p = pts[i];
            if (!p) continue;
            if (i === a) ctx.moveTo(mx(p.x), py(p.y));
            else ctx.lineTo(mx(p.x), py(p.y));
          }
          if (closed) ctx.closePath();
          ctx.stroke();
        }
        ctx.fillStyle = 'rgba(0, 255, 200, 0.95)';
        for (const p of pts) {
          ctx.beginPath();
          ctx.arc(mx(p.x), py(p.y), Math.max(1, W / 900), 0, 2 * Math.PI);
          ctx.fill();
        }
        ctx.restore();
      }

      const line = Math.max(2, Math.round(W / 320));
      ctx.save();
      ctx.lineWidth = line;
      ctx.strokeStyle = color;
      ctx.strokeRect(mxr(box.x, box.width), py(box.y), box.width * scale, box.height * scale);

      const probability = dbg.padProbability;
      const label = padDebugLabel({ state: dbg.padState, realProbability: probability });
      const fontSize = Math.max(11, Math.round(W / 42));
      ctx.font = `bold ${fontSize}px monospace`;
      const textWidth = ctx.measureText(label).width;
      const labelX = mxr(box.x, box.width);
      const labelY = Math.max(0, py(box.y) - fontSize - 8);
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.9;
      ctx.fillRect(labelX, labelY, textWidth + 12, fontSize + 8);
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#000000';
      ctx.fillText(label, labelX + 6, labelY + fontSize);
      ctx.restore();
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
      scanStage = 'idle';
      pendingDecision = null;
      gate.startNew();
      padSession.reset(gate.current());
      nextPadProbeAt = 0;
      debugRef.current.padProbability = null;
      debugRef.current.padState = null;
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

    const triggerSuccess = (match, attemptId = gate.current()) => {
      if (!gate.settle(attemptId)) return;
      clearFaceDeadline();
      padSession.reset();
      scanStage = 'idle';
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

    const triggerError = (
      message = notificationFor('unknown').title,
      subtitle = notificationFor('unknown').subtitle,
      kind = 'unknown',
      attemptId = gate.current(),
    ) => {
      if (!gate.settle(attemptId)) return;
      clearFaceDeadline();
      padSession.reset();
      scanStage = 'idle';
      samplesRef.current = [];
      stableRef.current = 0;
      badRef.current = 0;
      scanStartRef.current = 0;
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
          type: kind === 'spoof' ? 'warning' : 'error',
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
    const scheduleUnknownDeadline = (attemptId) => {
      if (unknownTimerRef.current || !gate.isActive(attemptId)) return;
      const check = () => {
        unknownTimerRef.current = null;
        if (!runRef.current || cancelled || !gate.isActive(attemptId) || !faceSeenAtRef.current) return;
        const elapsed = Date.now() - faceSeenAtRef.current;
        if (scanMaxElapsed(elapsed)) {
          if (pendingDecision) {
            const n = notificationFor(pendingDecision);
            triggerError(n.title, n.subtitle, pendingDecision, attemptId);
          } else {
            const unknownNotification = notificationFor('unknown');
            triggerError(unknownNotification.title, unknownNotification.subtitle, 'unknown', attemptId);
          }
          return;
        }
        unknownTimerRef.current = setTimeout(check, Math.max(50, SCAN_MAX_MS - elapsed));
      };
      unknownTimerRef.current = setTimeout(check, SCAN_MAX_MS);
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
      const attemptId = gate.current();
      if (!gate.isActive(attemptId)) {
        timerRef.current = setTimeout(tick, SCAN_TICK_MS);
        return;
      }
      busyRef.current = true;
      try {
        const stage = scanStage;
        let det;
        try {
          det = await withTimeout(
            detectFace(video, {
              inputSize: 256,
              // During PAD observation only detection + landmarks run; the
              // recognition descriptor network runs after PAD decides real.
              withDescriptor: !padActive || stage === 'recognize',
            }),
            SCAN_DETECT_TIMEOUT_MS,
            'SCAN_INFERENCE_TIMEOUT',
          );
        } catch (err) {
          if (!runRef.current || cancelled || !gate.isActive(attemptId)) return;
          const isTimeout = err?.code === 'SCAN_INFERENCE_TIMEOUT';
          const n = notificationFor(isTimeout ? 'inference_timeout' : 'processing');
          triggerError(
            n.title,
            n.subtitle,
            isTimeout ? 'inference_timeout' : 'processing',
            attemptId,
          );
          return;
        }
        if (!runRef.current || cancelled || !gate.isActive(attemptId)) return;
        if (det) {
          const seenNow = Date.now();
          lastFaceAtRef.current = seenNow;
          if (!faceSeenAtRef.current) faceSeenAtRef.current = seenNow;
          scheduleUnknownDeadline(attemptId);
          const box = det.detection?.box;
          debugRef.current.box = box || null;
          debugRef.current.landmarks = det.landmarks?.positions || null;
          const quality = checkFrameQuality(video, box);
          const pose = checkScanPose(det);
          if (!quality.ok || !pose.ok) {
            pendingDecision = null;
            if (scanStage === 'pad') {
              padSession.reset(attemptId);
              scanStage = 'idle';
            }
            samplesRef.current = [];
            stableRef.current = 0;
            badRef.current = 0;
            scanStartRef.current = 0;
            setHintText(!quality.ok ? quality.reason : pose.guide);
            setProgress(0);
            setPhase('ready');
            return;
          }
          setHintText('');
          setPhase('scanning');
          if (!scanStartRef.current) scanStartRef.current = Date.now();

          if (padActive && scanStage === 'idle') {
            scanStage = 'pad';
            padSession.start(attemptId, Date.now());
            nextPadProbeAt = 0;
          }

          if (padActive && scanStage === 'pad') {
            let decision = padSession.evaluate(Date.now());
            if (decision.action === 'collect') {
              const remaining = padSession.remainingMs(Date.now());
              if (remaining > 0 && Date.now() >= nextPadProbeAt) {
                nextPadProbeAt = Date.now() + PAD_PROBE_INTERVAL_MS;
                try {
                  const observation = await withTimeout(
                    Promise.resolve().then(() => padProvider(video, det)),
                    Math.min(PAD_INFERENCE_TIMEOUT_MS, remaining),
                    'PAD_INFERENCE_TIMEOUT',
                  );
                  if (!runRef.current || cancelled || !gate.isActive(attemptId)) return;
                  const probability = Number(observation?.realProbability);
                  if (Number.isFinite(probability) && probability >= 0 && probability <= 1) {
                    padSession.recordResult(attemptId, probability);
                    debugRef.current.padProbability = probability;
                  } else {
                    padSession.recordError(attemptId);
                  }
                } catch (err) {
                  if (!runRef.current || cancelled || !gate.isActive(attemptId)) return;
                  padSession.recordError(attemptId);
                  if (err?.code === 'PAD_INFERENCE_TIMEOUT') {
                    try { padProvider.reset?.(); } catch { /* ignore */ }
                  }
                }
                if (!runRef.current || cancelled || !gate.isActive(attemptId)) return;
                decision = padSession.evaluate(Date.now());
              }
            }
            if (decision.action === 'collect') {
              const elapsed = Date.now() - (faceSeenAtRef.current || Date.now());
              setHintText('Memeriksa keaslian wajah...');
              setPhase('scanning');
              const progressPct = Math.max(
                padStageProgress(padSession.elapsed(Date.now()), padMaxObservationMs),
                scanTimeProgress(elapsed),
              );
              setProgress(progressPct);
              return;
            }
            const terminalKind =
              decision.action === 'error'
                ? 'pad_error'
                : decision.action === 'inconclusive'
                  ? 'pad_inconclusive'
                  : decision.verdict === 'spoof'
                    ? 'spoof'
                    : null;
            if (terminalKind) {
              if (terminalKind === 'pad_error') debugRef.current.padState = 'error';
              if (terminalKind === 'spoof') debugRef.current.padState = 'spoof';
              const elapsed = Date.now() - (faceSeenAtRef.current || Date.now());
              if (!scanMinElapsed(elapsed)) {
                pendingDecision = terminalKind;
                setHintText('Memeriksa keaslian wajah...');
                setPhase('scanning');
                setProgress(scanTimeProgress(elapsed));
                return;
              }
              const n = notificationFor(terminalKind);
              triggerError(n.title, n.subtitle, terminalKind, attemptId);
              return;
            }
            if (decision.verdict === 'real') {
              debugRef.current.padState = 'real';
              scanStage = 'recognize';
              setHintText('Memverifikasi identitas...');
              setProgress(SCAN_PROGRESS_RECOGNIZE_START);
              return;
            }
          }

          // face-api mengembalikan descriptor sebagai Float32Array, bukan Array
          // biasa; cukup cek panjangnya agar tidak selalu dianggap gagal.
          if (!det.descriptor || det.descriptor.length !== 128) {
            const n = notificationFor('processing');
            triggerError(n.title, n.subtitle, 'processing', attemptId);
            return;
          }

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

          // Progres ring naik cepat setelah wajah terdeteksi lalu melambat
          // mendekati akhir; 100% hanya saat verifikasi benar-benar berhasil.
          const sampleRatio = Math.min(1, sampleCount / SCAN_SAMPLE_WINDOW);
          const stableRatio = Math.min(1, stableRef.current / SCAN_STABLE_FRAMES);
          const scanElapsed = Date.now() - (faceSeenAtRef.current || Date.now());
          setProgress(Math.max(recognizeStageProgress(sampleRatio, stableRatio), scanTimeProgress(scanElapsed)));

          if (scanMaxElapsed(scanElapsed) && !(fullWindow && isMatch)) {
            const unknownNotification = notificationFor('unknown');
            triggerError(unknownNotification.title, unknownNotification.subtitle, 'unknown', attemptId);
          } else if (
            fullWindow &&
            isMatch &&
            stableRef.current >= SCAN_STABLE_FRAMES &&
            scanMinElapsed(scanElapsed)
          ) {
            // Validasi per wajah: tipe absen harus sesuai status hari ini.
            const state = getDailyState(match.username, recordsRef.current, todayStr());
            if (requestedType === 'in' && state.nextType === 'out' && state.inRec) {
              triggerError(
                'Anda sudah absen masuk',
                'Silakan absen pulang.',
                'schedule',
                attemptId,
              );
            } else if (requestedType === 'out' && state.nextType === 'in') {
              triggerError(
                state.outRec
                  ? 'Anda sudah absen pulang'
                  : 'Anda belum absen masuk hari ini',
                state.outRec ? 'Silakan absen masuk kembali.' : 'Silakan absen masuk terlebih dahulu.',
                'schedule',
                attemptId,
              );
            } else {
              triggerSuccess(match, attemptId);
            }
          }
        } else {
          // Deteksi bisa sesekali gagal satu bingkai; jangan langsung membuang
          // batas waktu wajah tidak dikenal kecuali wajah benar-benar hilang.
          debugRef.current.box = null;
          debugRef.current.landmarks = null;
          pendingDecision = null;
          if (scanStage === 'pad') {
            padSession.reset(attemptId);
            scanStage = 'idle';
            debugRef.current.padProbability = null;
            debugRef.current.padState = null;
          }
          if (!lastFaceAtRef.current || Date.now() - lastFaceAtRef.current >= 700) {
            clearFaceDeadline();
            if (scanStage === 'recognize') scanStage = 'idle';
            padSession.reset(attemptId);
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
        if (runRef.current && !cancelled && gate.isActive(attemptId)) {
          const n = notificationFor('processing');
          triggerError(n.title, n.subtitle, 'processing', attemptId);
        }
      } finally {
        busyRef.current = false;
        drawDebugOverlay();
        // Selalu jadwalkan ulang dari finally: semua return di dalam try tetap aman.
        if (runRef.current && !cancelled) timerRef.current = setTimeout(tick, SCAN_TICK_MS);
      }
    };

    (async () => {
      try {
        // Muat model bersamaan dengan membuka kamera agar scan pertama langsung cepat.
        const modelsPromise = loadFaceModels();
        modelsPromise.catch(() => {});
        const padLoadPromise = padEnabled && typeof padProvider.load === 'function'
          ? Promise.resolve().then(() => padProvider.load())
          : Promise.resolve();
        padLoadPromise.catch(() => {});
        const stream = await openCamera(videoRef.current, 'user');
        if (cancelled) {
          stopStream(stream);
          return;
        }
        streamRef.current = stream;
        const track = stream.getVideoTracks?.()[0];
        if (track) {
          const handleTrackEnded = () => {
            if (cancelled) return;
            runRef.current = false;
            gate.settle();
            padSession.reset();
            setFatalError('Kamera terputus. Tutup lalu buka kembali pemindaian.');
            setPhase('error');
          };
          track.addEventListener?.('ended', handleTrackEnded);
          detachTrack = () => track.removeEventListener?.('ended', handleTrackEnded);
        }
        setCameraOn(true);
        setPhase('ready');
        await modelsPromise;
        if (padEnabled && typeof padProvider.load === 'function') {
          try {
            await withTimeout(padLoadPromise, 10000, 'PAD_LOAD_TIMEOUT');
          } catch (err) {
            // Kunci keamanan: tanpa model PAD scan tidak boleh meloloskan absen.
            console.warn('PAD tidak tersedia:', err?.message || err);
            releaseStream();
            setFatalError('Pemeriksaan keaslian wajah tidak tersedia. Tutup lalu coba lagi.');
            setPhase('error');
            return;
          }
        }
        if (cancelled) return;
        runRef.current = true;
        tick();
      } catch (err) {
        if (!cancelled) {
          gate.settle();
          setFatalError(cameraErrorMessage(err));
          setPhase('error');
        }
      }
    })();

    return () => {
      cancelled = true;
      runRef.current = false;
      gate.settle();
      padSession.reset();
      detachTrack();
      if (timerRef.current) clearTimeout(timerRef.current);
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
      if (unknownTimerRef.current) clearTimeout(unknownTimerRef.current);
      if (padEnabled && padProvider.isBusy?.()) {
        try { padProvider.reset?.(); } catch { /* ignore */ }
      }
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
            {/* Debug sementara: hitbox + facemesh + label PAD. */}
            <canvas ref={meshCanvasRef} className="scan-debug-canvas" aria-hidden="true" />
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
          className={`scan-toast ${toastInfo.type === 'error' ? 'is-error' : toastInfo.type === 'warning' ? 'is-warning' : 'is-success'}`}
          role="status"
          aria-live="polite"
        >
          <div className="scan-toast-body">
            <span className="scan-toast-icon">
              <Icon name={toastInfo.type === 'error' || toastInfo.type === 'warning' ? 'alert' : 'check'} size={16} />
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
