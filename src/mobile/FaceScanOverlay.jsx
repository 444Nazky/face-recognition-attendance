import { useEffect, useRef, useState } from 'react';
import Icon from '../components/Icon.jsx';
import {
  FACE_EMBEDDING_MODEL,
  MATCH_SCORE_THRESHOLD,
  averageDescriptors,
  cameraErrorMessage,
  captureEvidenceFrame,
  captureSnapshot,
  detectScanFace,
  euclideanDistance,
  identifyBestMatch,
  warmupFaceModels,
  openCamera,
  stopStream,
} from '../lib/face.js';
import { getDailyState, todayStr } from '../lib/store.js';
import { disableScanBrightness, enableScanBrightness } from '../lib/brightness.js';
import { SCAN_COOLDOWN_DEFAULT_SEC, attendanceRequestDecision, normalizeCooldownSec } from '../lib/scanPolicy.js';
import { getCurrentCoordinates } from '../lib/geo.js';

// Jendela sampel pendek agar pemindaian cepat, tetap dengan rata-rata beberapa
// bingkai supaya descriptor cukup stabil.
const SCAN_SAMPLE_WINDOW = 2;
const SCAN_STABLE_FRAMES = 1;
// Feedback sukses/gagal tampil sesuai jeda scan 1-10 detik (default 3 detik) lalu kamera kembali siap.
const SCAN_TICK_MS = 16;
// Batas simpangan descriptor antar bingkai agar wajah tidak bertukar di tengah scan.
const DESCRIPTOR_DRIFT_MAX = 0.55;
// Wajah tidak dikenal harus dilaporkan maksimal 3 detik (beri ruang untuk
// inferensi WebView yang lambat di perangkat kelas bawah).
const UNKNOWN_FACE_TIMEOUT_MS = 3000;
// Ring progres melingkar 360° di sekeliling lingkaran kamera.
const RING_RADIUS = 49;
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
  // Harus tetap berhitung mundur real-time dari waktu feedback scan.
  // dibuka, sehingga ring sudah mulai bergerak sebelum absen selesai.
  const [ringProgress, setRingProgress] = useState(0);
  const ringStartRef = useRef(0);
  const ringActiveRef = useRef(false);
  const ringDoneRef = useRef(false);
  const ringFillRef = useRef(false);
  const pendingResultRef = useRef(null);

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
  const evidenceRef = useRef([]);
  const lastEvidenceAtRef = useRef(0);
  const usersRef = useRef(users);
  const recordsRef = useRef(records);
  const guardRef = useRef(guardReady);
  usersRef.current = users;
  recordsRef.current = records;
  guardRef.current = guardReady;
  const geofenceRef = useRef(geofence);
  geofenceRef.current = geofence;
  const coordsRef = useRef(null);
  const coordsPromiseRef = useRef(null);

  useEffect(() => {
    const id = setInterval(() => {
      setRingProgress((prev) => {
        if (!ringActiveRef.current) return prev === 0 ? prev : 0;
        const elapsed = Date.now() - ringStartRef.current;
        const target = ringFillRef.current
          ? 100
          : Math.min(99, Math.floor((elapsed / 800) * 99));
        if (prev === target) return prev;
        return prev < target ? Math.min(target, prev + 1) : Math.max(target, prev - 1);
      });
    }, 8);
    return () => clearInterval(id);
  }, []);

  // Tampilkan hasil sukses/gagal hanya setelah ring loading biru mencapai 100%.
  useEffect(() => {
    if (ringProgress < 100 || !pendingResultRef.current) return;
    const commit = pendingResultRef.current;
    pendingResultRef.current = null;
    ringFillRef.current = false;
    Promise.resolve(commit()).catch(() => {});
  }, [ringProgress]);

  // Layar dibuat terang penuh selama halaman scan terbuka, lalu dikembalikan.
  // Latar putih berfungsi sebagai pemantul cahaya tambahan ke wajah.
  useEffect(() => {
    const apply = () => {
      if (document.visibilityState !== 'hidden') enableScanBrightness();
    };
    apply();
    document.addEventListener('visibilitychange', apply);
    return () => {
      document.removeEventListener('visibilitychange', apply);
      disableScanBrightness();
    };
  }, []);

  const sleepMs = 32;
  const waitVideoReady = async () => {
    for (let i = 0; i < 200; i += 1) {
      const video = videoRef.current;
      if (!video) return false;
      if (video.readyState >= 2 && video.videoWidth > 0) return true;
      await new Promise((resolve) => setTimeout(resolve, sleepMs));
    }
    return false;
  };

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
    evidenceRef.current = [];
    lastEvidenceAtRef.current = 0;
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

    // Mulai ambil koordinat lebih awal agar siap saat wajah berhasil dikenali.
    coordsRef.current = null;
    coordsPromiseRef.current = getCurrentCoordinates({ timeoutMs: 3500, maximumAgeMs: 30000 })
      .then((coords) => {
        if (coords) coordsRef.current = coords;
        return coords;
      })
      .catch(() => null);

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

    // Tunggu singkat GPS yang sudah berjalan; jangan mengarang koordinat bila gagal.
    const waitForCoordinates = async () => {
      if (coordsRef.current) return coordsRef.current;
      const pending = coordsPromiseRef.current;
      if (!pending) return null;
      let timer = null;
      try {
        const result = await Promise.race([
          pending,
          new Promise((resolve) => {
            timer = setTimeout(() => resolve(null), 1200);
          }),
        ]);
        if (result) coordsRef.current = result;
        return result || null;
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    const resetToReady = () => {
      if (cancelled) return;
      samplesRef.current = [];
      stableRef.current = 0;
      badRef.current = 0;
      scanStartRef.current = 0;
      settledRef.current = false;
      evidenceRef.current = [];
      lastEvidenceAtRef.current = 0;
      ringActiveRef.current = false;
      ringFillRef.current = false;
      pendingResultRef.current = null;
      ringStartRef.current = 0;
      setRingProgress(0);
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

    const queueResult = (commit) => {
      pendingResultRef.current = commit;
      ringActiveRef.current = true;
      if (!ringStartRef.current) ringStartRef.current = Date.now();
      ringFillRef.current = true;
    };

    const triggerSuccess = (match, descriptor) => {
      if (settledRef.current) return;
      settledRef.current = true;
      clearFaceDeadline();
      queueResult(async () => {
        const now = new Date();
        const date = todayStr(now);
        const mode = requestedType === 'out' ? 'out' : 'in';
        const resolvedCoords = await waitForCoordinates();
        if (cancelled) return;
        const currentGeofence = resolvedCoords || geofenceRef.current || null;
        const snapshot = captureSnapshot(videoRef.current, 640, {
          timestamp: now,
          lat: currentGeofence?.lat ?? null,
          lng: currentGeofence?.lng ?? null,
          accuracy: currentGeofence?.accuracy ?? null,
        });
        const recordId = `${now.getTime()}-${match.username}-${mode}`;
        const evidence = evidenceRef.current
          .map((frame) => ({ photo: frame.photo, box: frame.box, ts: frame.ts }))
          .slice(0, 3);
        const record = {
          id: recordId,
          eventUuid: recordId,
          username: match.username,
          name: match.name,
          type: mode,
          date,
          timestamp: now.toISOString(),
          matchScore: match.score,
          distance: Number(match.distance.toFixed(3)),
          photo: snapshot || '',
          descriptor: Array.isArray(descriptor) ? descriptor.map(Number) : [],
          embeddingModel: FACE_EMBEDDING_MODEL,
          evidence,
          lat: currentGeofence?.lat ?? null,
          lng: currentGeofence?.lng ?? null,
          accuracy: currentGeofence?.accuracy ?? null,
          geofence: geofenceRef.current?.locationName || '',
          locationId: geofenceRef.current?.locationId || '',
          pending: true,
        };

        samplesRef.current = [];
        stableRef.current = 0;
        badRef.current = 0;
        scanStartRef.current = 0;
        evidenceRef.current = [];
        lastEvidenceAtRef.current = 0;
        skipUntilRef.current = Date.now() + feedbackMs;
        setHintText('');
        setVerifiedUser({
          name: match.name || '',
          nip: match.nip || '',
          department: match.department || '',
          kemandoran: match.kemandoran || '',
          position: match.position || '',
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
      });
    };

    const triggerError = (message = 'Wajah tidak dikenal.', subtitle = '', toastTitle = message) => {
      if (settledRef.current) return;
      settledRef.current = true;
      clearFaceDeadline();
      queueResult(() => {
        samplesRef.current = [];
        stableRef.current = 0;
        badRef.current = 0;
        scanStartRef.current = 0;
        evidenceRef.current = [];
        lastEvidenceAtRef.current = 0;
        skipUntilRef.current = Date.now() + feedbackMs;
        setProgress(0);
        setHintText('');
        setVerifiedUser(null);
        setErrorText(message);
        setToastInfo({
          key: `error-${Date.now()}`,
          type: 'error',
          title: toastTitle,
          subtitle,
          time: formatWibTime(new Date()),
        });
        setPhase('error');
        scheduleReset();
      });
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
          triggerError('Wajah tidak dikenal.');
          return;
        }
        unknownTimerRef.current = setTimeout(check, Math.max(50, UNKNOWN_FACE_TIMEOUT_MS - elapsed));
      };
      unknownTimerRef.current = setTimeout(check, UNKNOWN_FACE_TIMEOUT_MS);
    };

    const tick = async () => {
      if (!runRef.current || cancelled || settledRef.current) return;
      if (Date.now() < skipUntilRef.current) {
        timerRef.current = setTimeout(tick, SCAN_TICK_MS);
        return;
      }
      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0) {
        timerRef.current = setTimeout(tick, 32);
        return;
      }
      if (busyRef.current) {
        timerRef.current = setTimeout(tick, SCAN_TICK_MS);
        return;
      }
      busyRef.current = true;
      try {
        const scan = await detectScanFace(video, { inputSize: 192 });
        if (!runRef.current || cancelled || settledRef.current) return;
        if (scan.ok) {
          const det = scan.det;
          const nowMs = Date.now();
          // Loading 360 baru mulai setelah wajah terdeteksi valid.
          if (!ringActiveRef.current) {
            ringActiveRef.current = true;
            ringStartRef.current = nowMs;
          }
          lastFaceAtRef.current = nowMs;
          if (!faceSeenAtRef.current) faceSeenAtRef.current = nowMs;
          scheduleUnknownDeadline();
          const box = det.detection?.box;
          setHintText('');
          setPhase('scanning');
          if (!scanStartRef.current) scanStartRef.current = nowMs;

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
          const readyMatch = fullWindow && isMatch && stableRef.current >= SCAN_STABLE_FRAMES;
          if (readyMatch) {
            // Kumpulkan bukti frame hanya setelah identitas cocok agar scan cepat.
            if (evidenceRef.current.length < 2 && nowMs - lastEvidenceAtRef.current >= 80) {
              const frame = captureEvidenceFrame(video, box, 640);
              if (frame?.photo) {
                evidenceRef.current.push({ ...frame, ts: nowMs });
                lastEvidenceAtRef.current = nowMs;
              }
            }
            // Validasi per wajah: tipe mengikuti tombol yang ditekan.
            // Sudah absen pagi -> notifikasi nama + jam, tidak jadi pulang.
            const state = getDailyState(match.username, recordsRef.current, todayStr());
            const attDecision = attendanceRequestDecision({ requestedType, state, name: match.name });
            if (!attDecision.ok) {
              triggerError(attDecision.title, '', attDecision.toastTitle || attDecision.title);
            } else if (scanElapsed >= UNKNOWN_FACE_TIMEOUT_MS) {
              if (!guardRef.current) {
                triggerError('Pemeriksaan lokasi belum selesai', 'Coba lagi.');
              } else if (evidenceRef.current.length >= 2) {
                triggerSuccess(match, descriptor);
              } else {
                triggerError('Pemindaian terlalu lama', 'Tahan posisi wajah lalu coba lagi.');
              }
            } else if (evidenceRef.current.length < 2) {
              setHintText('');
            } else if (!guardRef.current) {
              setHintText('Memeriksa lokasi & waktu...');
            } else {
              triggerSuccess(match, descriptor);
            }
          } else if (scanElapsed >= UNKNOWN_FACE_TIMEOUT_MS) {
            triggerError('Wajah tidak dikenal.');
          }
        } else {
          if ((scan.detectionCount || 0) > 0) {
            lastFaceAtRef.current = Date.now();
            // Wajah masih terlihat (kadang pose/kualitas gagal sesaat):
            // jangan menganggapnya wajah tak dikenal; mulai hitung ulang.
            clearFaceDeadline();
            if ((scan.detectionCount || 0) === 1 && scan.det?.descriptor?.length === 128) {
              const rawDescriptor = Array.from(scan.det.descriptor);
              const previousAvg =
                samplesRef.current.length >= 2 ? averageDescriptors(samplesRef.current) : null;
              if (!previousAvg || euclideanDistance(rawDescriptor, previousAvg) <= DESCRIPTOR_DRIFT_MAX) {
                samplesRef.current.push(rawDescriptor);
                if (samplesRef.current.length > SCAN_SAMPLE_WINDOW) samplesRef.current.shift();
              }
            } else {
              samplesRef.current = [];
            }
          } else {
            if (!lastFaceAtRef.current || Date.now() - lastFaceAtRef.current >= 700) {
              // Deteksi bisa sesekali gagal satu bingkai; jangan langsung membuang
              // batas waktu wajah tidak dikenal kecuali wajah benar-benar hilang.
              clearFaceDeadline();
            }
            samplesRef.current = [];
          }
          stableRef.current = 0;
          badRef.current = 0;
          scanStartRef.current = 0;
          evidenceRef.current = [];
          lastEvidenceAtRef.current = 0;
          ringActiveRef.current = false;
          ringStartRef.current = 0;
          setRingProgress(0);
          setHintText(scan.reason || '');
          setProgress(0);
          setPhase('ready');
        }
      } catch (err) {
        console.warn('face detect error', err);
        if (runRef.current && !cancelled && !settledRef.current) {
          setHintText('Pemindaian gagal — coba lagi');
          setPhase('ready');
        }
      } finally {
        busyRef.current = false;
      }
      if (runRef.current && !cancelled) timerRef.current = setTimeout(tick, SCAN_TICK_MS);
    };

    (async () => {
      try {
        // Muat + panaskan model bersamaan dengan membuka kamera agar scan cepat.
        const modelsPromise = warmupFaceModels();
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
        await waitVideoReady();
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
  ringDoneRef.current = ringDone;
  const ringColor = phase === 'success'
    ? '#10B981'
    : failed
      ? '#EF4444'
      : ringProgress > 0
        ? '#2563EB'
        : '#9CA3AF';
  const statusText = fatalError
    ? fatalError
    : phase === 'success'
      ? 'Verifikasi berhasil'
      : phase === 'error'
        ? errorText || 'Wajah tidak dikenal.'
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
        <div className="scan-circle-wrap relative flex items-center justify-center">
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
              strokeDasharray="100"
              strokeDashoffset={100 - ringProgress}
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
              <div className="scan-id-box">
                <span className="scan-id-box-label">Kemandoran</span>
                <strong className="scan-id-box-value">{verifiedUser.kemandoran || '-'}</strong>
              </div>
              <div className="scan-id-box">
                <span className="scan-id-box-label">Jabatan</span>
                <strong className="scan-id-box-value">{verifiedUser.position || '-'}</strong>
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
            <div className="scan-toast-bar" style={{ animationDuration: `${feedbackMs}ms` }} />
          </div>
        </div>
      )}
    </div>
  );
}
