import { useEffect, useRef, useState } from 'react';
import Icon from '../components/Icon.jsx';
import {
  ENROLL_MATCH_THRESHOLD,
  ENROLL_TARGET_SAMPLES,
  averageDescriptors,
  bestMatchForUser,
  cameraErrorMessage,
  captureSnapshot,
  checkFrameQuality,
  checkHeadPose,
  detectFace,
  euclideanDistance,
  loadFaceModels,
  openCamera,
  stopStream,
  trainFaceDescriptors,
} from '../lib/face.js';
import { LivenessSession, SPOOF_WARNING_TEXT } from '../lib/liveness.js';
import { loadAntiSpoofModel, predictAntiSpoof } from '../lib/antispoof.js';
import './enroll.css';

// Liveness aktif (tantangan acak: lurus, kiri, kanan, kedip, buka mulut) wajib
// selesai sebelum sampel wajah boleh dihitung. Sampel hanya diterima saat
// liveness terverifikasi dan tidak ada indikasi spoof.
const SETTLE_FRAMES = 5;
// Batas simpangan descriptor antar sampel agar wajah tidak bertukar saat perekaman.
const DESCRIPTOR_DRIFT_MAX = 0.6;
// Ring progres 360° di sekeliling bingkai kamera pendaftaran wajah.
const ENROLL_RING_RADIUS = 47;
const ENROLL_RING_CIRCUMFERENCE = 2 * Math.PI * ENROLL_RING_RADIUS;

function initials(name = '') {
  return (
    name
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase())
      .join('') || '?'
  );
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
  // Video ditampilkan mirror (scaleX(-1)), jadi koordinat x dibalik.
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

export default function FaceEnrollCapture({ onReady, onClose, profile = {} }) {
  const [phase, setPhase] = useState('starting'); // starting | capture | collected | training | test | error
  const [status, setStatus] = useState('Menyiapkan model pengenalan wajah...');
  const [detected, setDetected] = useState(false);
  const [qualityOk, setQualityOk] = useState(false);
  const [mesh, setMesh] = useState(null);
  const [count, setCount] = useState(0);
  const [recording, setRecording] = useState(false);
  const [trained, setTrained] = useState([]);
  const [trainedCount, setTrainedCount] = useState(0);
  const [testScore, setTestScore] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const [retryKey, setRetryKey] = useState(0);
  const [livenessStep, setLivenessStep] = useState(null);
  const [warningMsg, setWarningMsg] = useState('');
  const [warningLevel, setWarningLevel] = useState('');

  const videoRef = useRef(null);
  const stageRef = useRef(null);
  const streamRef = useRef(null);
  const timerRef = useRef(null);
  const runRef = useRef(false);
  const busyRef = useRef(false);

  const phaseRef = useRef('starting');
  const descriptorsRef = useRef([]);
  const trainedRef = useRef([]);
  const scoresRef = useRef([]);
  const recordingRef = useRef(false);
  const avatarRef = useRef('');
  const settleRef = useRef(0);
  const captureSessionRef = useRef(null);
  const testSessionRef = useRef(null);
  const lastAntiRef = useRef(0);
  if (!captureSessionRef.current) captureSessionRef.current = new LivenessSession({ autoRestart: false });
  if (!testSessionRef.current) testSessionRef.current = new LivenessSession({ autoRestart: true });

  function goPhase(next) {
    phaseRef.current = next;
    setPhase(next);
  }

  function clearWarning() {
    setWarningMsg('');
    setWarningLevel('');
  }

  useEffect(() => {
    let cancelled = false;
    runRef.current = false;
    busyRef.current = false;
    descriptorsRef.current = [];
    trainedRef.current = [];
    scoresRef.current = [];
    recordingRef.current = false;
    avatarRef.current = '';
    phaseRef.current = 'starting';
    settleRef.current = 0;
    lastAntiRef.current = 0;
    captureSessionRef.current.startFresh();
    testSessionRef.current.startFresh();
    setCount(0);
    setTrained([]);
    setTrainedCount(0);
    setTestScore(0);
    setRecording(false);
    setDetected(false);
    setQualityOk(false);
    setMesh(null);
    setLivenessStep(null);
    setWarningMsg('');
    setWarningLevel('');
    setPhase('starting');
    setStatus('Menyiapkan model pengenalan wajah...');
    setErrorMsg('');

    const loop = async () => {
      if (!runRef.current || cancelled) return;
      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0) {
        timerRef.current = setTimeout(loop, 200);
        return;
      }
      if (busyRef.current) {
        timerRef.current = setTimeout(loop, 100);
        return;
      }
      busyRef.current = true;
      try {
        const currentPhase = phaseRef.current;
        const det = await detectFace(video);
        if (!runRef.current || cancelled) return;
        if (det && det.descriptor) {
          setDetected(true);
          const rawBox = det.detection.box;
          const mapped = mapDetectionToScreen(det, video, stageRef.current);
          const quality = checkFrameQuality(video, rawBox);
          const ready = quality.ok;
          const recOn = recordingRef.current;
          const collected = descriptorsRef.current.length;
          const now = Date.now();
          let antiSpoof = null;
          if ((currentPhase === 'capture' && recOn) || currentPhase === 'test') {
            if (now - lastAntiRef.current >= 250) {
              lastAntiRef.current = now;
              try {
                antiSpoof = await predictAntiSpoof(video, rawBox);
              } catch (err) {
                console.warn('antispoof error', err);
              }
              if (!runRef.current || cancelled) return;
            }
          }

          if (currentPhase === 'capture') {
            setQualityOk(ready);
            if (recOn && collected < ENROLL_TARGET_SAMPLES) {
              const lv = captureSessionRef.current.evaluate({
                detection: det,
                video,
                box: rawBox,
                now,
                antiSpoof,
              });
              setLivenessStep(lv.step);
              if (lv.blocked || lv.spoof) {
                settleRef.current = 0;
                setMesh(mapped);
                setWarningMsg(SPOOF_WARNING_TEXT);
                setWarningLevel(lv.restartRequired || lv.spoofLevel === 'reset' ? 'reset' : 'warn');
                if (lv.restartRequired) {
                  recordingRef.current = false;
                  setRecording(false);
                  setStatus('Verifikasi liveness dihentikan. Tekan Start untuk memulai ulang verifikasi.');
                } else {
                  setStatus(SPOOF_WARNING_TEXT);
                }
              } else {
                clearWarning();
                if (!lv.challengeDone) {
                  settleRef.current = 0;
                  setMesh(mapped);
                  setStatus(
                    `Verifikasi liveness ${lv.step.index + 1}/${lv.step.total}: ${lv.step.label}`
                  );
                } else if (!lv.livenessOk) {
                  settleRef.current = 0;
                  setMesh(mapped);
                  setStatus('Memeriksa keaslian wajah...');
                } else if (!quality.ok) {
                  settleRef.current = 0;
                  setMesh(mapped);
                  setStatus(`${quality.reason || 'Gambar kurang jelas'}. Posisikan wajah di depan kamera.`);
                } else {
                  const pose = checkHeadPose(det, 'front');
                  setMesh(mapped);
                  if (!pose.ok) {
                    settleRef.current = 0;
                    setStatus(`Sesuaikan posisi: ${pose.guide || 'arahkan wajah lurus ke kamera'}`);
                  } else if (settleRef.current < SETTLE_FRAMES) {
                    settleRef.current += 1;
                    setStatus(`Tahan posisi (${settleRef.current}/${SETTLE_FRAMES})...`);
                  } else {
                    const rawDescriptor = Array.from(det.descriptor);
                    const meanDescriptor = averageDescriptors(descriptorsRef.current.slice(-30));
                    if (
                      meanDescriptor &&
                      descriptorsRef.current.length >= 5 &&
                      euclideanDistance(rawDescriptor, meanDescriptor) > DESCRIPTOR_DRIFT_MAX
                    ) {
                      settleRef.current = 0;
                      setStatus('Wajah tidak konsisten — tahan posisi wajah yang sama.');
                    } else {
                      if (!avatarRef.current) avatarRef.current = captureSnapshot(video, 240);
                      descriptorsRef.current.push(rawDescriptor);
                      const next = descriptorsRef.current.length;
                      setCount(next);
                      setStatus(`Merekam depan... ${next} / ${ENROLL_TARGET_SAMPLES} sampel`);
                      if (next >= ENROLL_TARGET_SAMPLES) {
                        recordingRef.current = false;
                        setRecording(false);
                        goPhase('collected');
                        setStatus('100 sampel berhasil dikumpulkan. Simpan wajah atau uji live terlebih dahulu.');
                      }
                    }
                  }
                }
              }
            } else {
              setMesh(mapped);
              clearWarning();
              setLivenessStep(null);
              if (!quality.ok) {
                setStatus(`${quality.reason || 'Gambar kurang jelas'}. Posisikan wajah di depan kamera`);
              } else {
                setStatus(
                  recOn
                    ? 'Merekam... tahan posisi wajah sesuai instruksi'
                    : collected >= ENROLL_TARGET_SAMPLES
                      ? 'Sampel lengkap. Uji live atau simpan wajah.'
                      : 'Wajah terdeteksi. Tekan Start untuk mulai verifikasi liveness'
                );
              }
            }
          } else if (currentPhase === 'test') {
            const lv = testSessionRef.current.evaluate({
              detection: det,
              video,
              box: rawBox,
              now,
              antiSpoof,
            });
            setLivenessStep(lv.step);
            if (lv.blocked || lv.spoof) {
              scoresRef.current = [];
              setTestScore(0);
              setQualityOk(false);
              setMesh(mapped);
              setWarningMsg(SPOOF_WARNING_TEXT);
              setWarningLevel(lv.restartRequired || lv.spoofLevel === 'reset' ? 'reset' : 'warn');
              setStatus(SPOOF_WARNING_TEXT);
            } else if (!lv.challengeDone) {
              scoresRef.current = [];
              setTestScore(0);
              setQualityOk(false);
              setMesh(mapped);
              clearWarning();
              setStatus(`Verifikasi liveness ${lv.step.index + 1}/${lv.step.total}: ${lv.step.label}`);
            } else if (!lv.livenessOk) {
              scoresRef.current = [];
              setTestScore(0);
              setQualityOk(false);
              setMesh(mapped);
              clearWarning();
              setStatus('Memeriksa keaslian wajah...');
            } else {
              clearWarning();
              const pose = checkHeadPose(det, 'front');
              if (!ready || !pose.ok) {
                scoresRef.current = [];
                setTestScore(0);
                setQualityOk(false);
                setMesh(mapped);
                setStatus(
                  !quality.ok
                    ? `${quality.reason || 'Gambar kurang jelas'}. Posisikan wajah di depan kamera`
                    : `Sesuaikan posisi: ${pose.guide || 'arahkan wajah lurus ke kamera'}`
                );
              } else {
                const match = bestMatchForUser(det.descriptor, trainedRef.current);
                const score = match ? match.score : 0;
                const recent = [...scoresRef.current.slice(-4), score];
                scoresRef.current = recent;
                const avg = Math.round(recent.reduce((a, b) => a + b, 0) / recent.length);
                setTestScore(avg);
                setQualityOk(true);
                setMesh(mapped);
                setStatus(
                  avg >= ENROLL_MATCH_THRESHOLD
                    ? `Uji live berhasil. Kecocokan ${avg}% dengan wajah yang baru didaftarkan.`
                    : `Kecocokan ${avg}%. Arahkan wajah lurus ke kamera (minimal ${ENROLL_MATCH_THRESHOLD}%).`
                );
              }
            }
          } else {
            setQualityOk(ready);
            setMesh(mapped);
          }
        } else {
          setDetected(false);
          setQualityOk(false);
          setMesh(null);
          if (currentPhase === 'capture') {
            setWarningMsg('');
            setWarningLevel('');
            setLivenessStep(null);
            if (recordingRef.current) {
              setStatus('Wajah tidak terdeteksi. Posisikan wajah di depan kamera (verifikasi liveness menunggu)');
            } else {
              setStatus('Posisikan wajah lurus ke kamera');
            }
          } else if (currentPhase === 'test') {
            scoresRef.current = [];
            setTestScore(0);
            setWarningMsg('');
            setWarningLevel('');
            setLivenessStep(null);
            setStatus('Wajah tidak terdeteksi. Arahkan wajah lurus ke kamera');
          }
        }
      } catch (err) {
        console.warn('enroll detect error', err);
      }
      busyRef.current = false;
      if (runRef.current && !cancelled) {
        const fast = recordingRef.current || phaseRef.current === 'test';
        timerRef.current = setTimeout(loop, fast ? 40 : 140);
      }
    };

    (async () => {
      try {
        await Promise.all([loadFaceModels(), loadAntiSpoofModel()]);
        if (cancelled) return;
        setStatus('Membuka kamera depan...');
        const stream = await openCamera(videoRef.current, 'user');
        if (cancelled) {
          stopStream(stream);
          return;
        }
        streamRef.current = stream;
        runRef.current = true;
        goPhase('capture');
        setStatus('Posisikan wajah lurus ke kamera');
        loop();
      } catch (err) {
        if (!cancelled) {
          goPhase('error');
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
  }, [retryKey]);

  const retry = () => setRetryKey((k) => k + 1);
  const complete = count >= ENROLL_TARGET_SAMPLES;
  const progressPct = Math.min(100, Math.max(0, Math.round((count / ENROLL_TARGET_SAMPLES) * 100)));
  const ringOffset = ENROLL_RING_CIRCUMFERENCE * (1 - progressPct / 100);
  const testReady = detected && qualityOk && testScore >= ENROLL_MATCH_THRESHOLD;
  const isTest = phase === 'test';
  const busy = phase === 'training';
  const challengeActive = Boolean(livenessStep && livenessStep.key !== 'done');
  const directionLabel = complete
    ? 'Sampel lengkap'
    : isTest
      ? challengeActive
        ? `Liveness ${livenessStep.index + 1}/${livenessStep.total}: ${livenessStep.label}`
        : 'Uji live kecocokan wajah'
      : recording
        ? challengeActive
          ? `Liveness ${livenessStep.index + 1}/${livenessStep.total}: ${livenessStep.label}`
          : complete
            ? 'Sampel lengkap'
            : 'Verifikasi liveness selesai'
        : 'Verifikasi liveness sebelum merekam';

  function toggleRecording() {
    if (recordingRef.current) {
      recordingRef.current = false;
      setRecording(false);
      if (phaseRef.current === 'capture' && descriptorsRef.current.length < ENROLL_TARGET_SAMPLES) {
        setStatus(
          descriptorsRef.current.length
            ? `${descriptorsRef.current.length} / ${ENROLL_TARGET_SAMPLES} sampel terkumpul. Tekan Start untuk melanjutkan.`
            : 'Wajah terdeteksi. Tekan Start untuk mulai verifikasi liveness'
        );
      }
      return;
    }
    if (complete || phaseRef.current !== 'capture') return;
    scoresRef.current = [];
    setTestScore(0);
    settleRef.current = 0;
    lastAntiRef.current = 0;
    captureSessionRef.current.startFresh();
    clearWarning();
    setLivenessStep(null);
    recordingRef.current = true;
    setRecording(true);
    setStatus('Verifikasi liveness dimulai. Ikuti instruksi gerakan wajah');
  }

  function resetSamples() {
    descriptorsRef.current = [];
    setCount(0);
    settleRef.current = 0;
    recordingRef.current = false;
    setRecording(false);
    avatarRef.current = '';
    trainedRef.current = [];
    setTrained([]);
    setTrainedCount(0);
    setTestScore(0);
    captureSessionRef.current.startFresh();
    testSessionRef.current.startFresh();
    clearWarning();
    setLivenessStep(null);
    if (phaseRef.current !== 'training') {
      goPhase('capture');
      setStatus('Posisikan wajah lurus ke kamera');
    }
  }

  function trainDescriptors() {
    const descriptors = trainFaceDescriptors(
      descriptorsRef.current.map((d) => d),
      3
    );
    trainedRef.current = descriptors;
    setTrained(descriptors);
    setTrainedCount(descriptorsRef.current.length);
    return descriptors;
  }

  function saveNow() {
    if (descriptorsRef.current.length < ENROLL_TARGET_SAMPLES) return;
    recordingRef.current = false;
    setRecording(false);
    goPhase('training');
    setStatus('Memproses embedding wajah...');
    setTimeout(() => {
      const descriptors = trainDescriptors();
      onReady({
        descriptors,
        avatar: avatarRef.current || captureSnapshot(videoRef.current, 240),
      });
    }, 80);
  }

  function startLiveTest() {
    if (descriptorsRef.current.length < ENROLL_TARGET_SAMPLES) return;
    recordingRef.current = false;
    setRecording(false);
    testSessionRef.current.startFresh();
    clearWarning();
    setLivenessStep(null);
    goPhase('training');
    setStatus(`Melatih embedding wajah dari ${descriptorsRef.current.length} sampel...`);
    setTimeout(() => {
      trainDescriptors();
      scoresRef.current = [];
      setTestScore(0);
      goPhase('test');
      setStatus('Uji live. Selesaikan verifikasi liveness untuk mengukur kecocokan.');
    }, 80);
  }

  function retake() {
    resetSamples();
    scoresRef.current = [];
  }

  function saveTrained() {
    if (!trained.length || !testReady) return;
    onReady({
      descriptors: trained,
      avatar: avatarRef.current || captureSnapshot(videoRef.current, 240),
    });
  }

  if (phase === 'error') {
    return (
      <div className="enroll-box error-box">
        <div className="enroll-error-ic">
          <Icon name="alert" size={26} />
        </div>
        <strong>Kamera tidak tersedia</strong>
        <p>{errorMsg}</p>
        <div className="enroll-actions">
          <button type="button" className="btn primary" onClick={retry}>
            <Icon name="refresh" size={14} />
            Coba Lagi
          </button>
          {onClose && (
            <button type="button" className="btn ghost" onClick={onClose}>
              Tutup
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="enroll-box">
      <div className="enroll-profile">
        <span className="enroll-avatar">{initials(profile.name)}</span>
        <div className="enroll-profile-info">
          <strong>{profile.name || 'Karyawan baru'}</strong>
          <span>{profile.username ? `@${profile.username}` : 'Akun baru'}</span>
        </div>
        <span className={`enroll-counter${complete ? ' is-done' : ''}`}>{count}/{ENROLL_TARGET_SAMPLES} sampel</span>
        {onClose && (
          <button type="button" className="enroll-close" onClick={onClose} aria-label="Tutup pendaftaran wajah">
            <Icon name="x" size={18} />
          </button>
        )}
      </div>

      <div className="enroll-fill">
        <div className="enroll-circle-wrap">
          <svg className="enroll-ring" viewBox="0 0 100 100" aria-hidden="true">
            <circle
              className={`enroll-ring-track${warningLevel ? ` is-${warningLevel}` : ''}`}
              cx="50"
              cy="50"
              r={ENROLL_RING_RADIUS}
            />
            <circle
              className={`enroll-ring-progress${complete ? ' is-complete' : ''}${warningLevel ? ` is-${warningLevel}` : ''}`}
              cx="50"
              cy="50"
              r={ENROLL_RING_RADIUS}
              strokeDasharray={ENROLL_RING_CIRCUMFERENCE}
              strokeDashoffset={ringOffset}
            />
          </svg>
          <div
            className={`enroll-circle${recording ? ' is-capturing' : ''}${warningLevel ? ` is-${warningLevel}` : ''}`}
            ref={stageRef}
          >
            <video ref={videoRef} className="enroll-video" autoPlay playsInline muted />
            {mesh && (
              <svg
                className="enroll-mesh-layer"
                viewBox={`0 0 ${mesh.width} ${mesh.height}`}
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <g className={`enroll-mesh${recording ? ' is-capturing' : ''}`}>
                  {mesh.points.map((p, idx) => (
                    <circle key={idx} className="enroll-mesh-dot" cx={p.x} cy={p.y} r="1.7" />
                  ))}
                </g>
              </svg>
            )}
            {phase === 'starting' && (
              <div className="enroll-circle-loading">
                <span className="spinner dark" />
                <span>{status}</span>
              </div>
            )}
          </div>
        </div>

        <div className="enroll-direction">
          <Icon name={complete ? 'check' : 'target'} size={15} />
          <strong>{directionLabel}</strong>
        </div>
        {(isTest || recording) && !warningLevel && (
          <p className="enroll-direction-sub">
            {isTest
              ? `Selesaikan gerakan liveness lalu tahan wajah lurus. Minimal ${ENROLL_MATCH_THRESHOLD}% kecocokan agar wajah bisa disimpan.`
              : 'Wajah asli dicek gerakan, kedalaman, dan artefak layar sebelum sampel dihitung.'}
          </p>
        )}
      </div>

      {!isTest ? (
        <div className="enroll-panel">
          <div className="enroll-panel-head">
            <p className="enroll-status">
              <span className={`status-dot ${recording || complete ? 'on' : ''}`} />
              {status}
            </p>
            <span className={`enroll-counter sm${complete ? ' is-done' : ''}`}>
              {count}/{ENROLL_TARGET_SAMPLES}
            </span>
          </div>
          {warningMsg && (
            <div className={`enroll-warning${warningLevel === 'reset' ? ' is-reset' : ''}`} role="alert">
              <Icon name="alert" size={15} />
              <span>{warningMsg}</span>
            </div>
          )}
          {complete && !warningMsg && (
            <p className="enroll-done-label">
              <Icon name="check" size={13} />
              100 sampel berhasil dikumpulkan
            </p>
          )}
          <div className="enroll-actions">
            <button
              type="button"
              className={`btn ${recording ? 'ghost' : 'primary'} sm`}
              onClick={toggleRecording}
              disabled={complete || busy || phase !== 'capture'}
            >
              <Icon name="camera" size={14} />
              {recording ? 'Jeda' : 'Start'}
            </button>
            <button
              type="button"
              className="btn ghost sm"
              onClick={resetSamples}
              disabled={(!count && !warningMsg) || busy}
            >
              <Icon name="refresh" size={14} />
              Reset
            </button>
            {complete && (
              <button type="button" className="btn ghost sm" onClick={startLiveTest} disabled={busy}>
                <Icon name="eye" size={14} />
                Uji Live
              </button>
            )}
            <button
              type="button"
              className={`btn sm ${complete ? 'success' : 'primary'}`}
              onClick={saveNow}
              disabled={!complete || busy}
            >
              <Icon name="check" size={14} />
              Simpan
            </button>
          </div>
        </div>
      ) : (
        <div className="enroll-panel">
          <div className="enroll-panel-head">
            <p className="enroll-status">
              <span className={`status-dot ${testReady ? 'on' : ''}`} />
              {status}
            </p>
            <span className="enroll-counter sm">{testScore}%</span>
          </div>
          {warningMsg && (
            <div className={`enroll-warning${warningLevel === 'reset' ? ' is-reset' : ''}`} role="alert">
              <Icon name="alert" size={15} />
              <span>{warningMsg}</span>
            </div>
          )}
          <p className="enroll-direction-sub">
            Pembanding: {trainedCount} sampel menjadi {trained.length} centroid embedding.
          </p>
          <div className="enroll-actions">
            <button type="button" className="btn ghost sm" onClick={retake}>
              <Icon name="refresh" size={14} />
              Ambil Ulang
            </button>
            <button type="button" className="btn success sm" onClick={saveTrained} disabled={!testReady}>
              <Icon name="check" size={14} />
              Gunakan &amp; Simpan Wajah
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
