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
  createBlinkTracker,
  detectFace,
  euclideanDistance,
  eyeOpenness,
  loadFaceModels,
  openCamera,
  stopStream,
  trainFaceDescriptors,
} from '../lib/face.js';
import './enroll.css';

// Perekaman dipecah per instruksi liveness: hadap depan, kiri, kanan, lalu kedip.
// Sampel hanya direkam setelah posisi wajah sesuai instruksi (perekaman dijeda
// selama pengguna bergerak), supaya model tidak menerima bingkai dari posisi lama.
const ENROLL_STEPS = (() => {
  const base = [
    { key: 'front', label: 'Hadap lurus ke kamera' },
    { key: 'left', label: 'Toleh sedikit ke kiri' },
    { key: 'right', label: 'Toleh sedikit ke kanan' },
    { key: 'blink', label: 'Kedipkan mata' },
  ];
  const per = Math.ceil(ENROLL_TARGET_SAMPLES / base.length);
  return base.map((step, idx) => ({
    ...step,
    target: idx === base.length - 1 ? ENROLL_TARGET_SAMPLES - per * (base.length - 1) : per,
  }));
})();
const TOTAL_STEPS = ENROLL_STEPS.length;
const SETTLE_FRAMES = 5;
// Batas simpangan descriptor antar sampel agar wajah tidak bertukar saat perekaman.
const DESCRIPTOR_DRIFT_MAX = 0.6;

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
  const [stepIndex, setStepIndex] = useState(0);
  const [recording, setRecording] = useState(false);
  const [trained, setTrained] = useState([]);
  const [trainedCount, setTrainedCount] = useState(0);
  const [testScore, setTestScore] = useState(0);
  const [testLiveness, setTestLiveness] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [retryKey, setRetryKey] = useState(0);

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
  const stepRef = useRef(0);
  const stepSamplesRef = useRef(0);
  const settleRef = useRef(0);
  const blinkRef = useRef(createBlinkTracker());
  const blinkDoneRef = useRef(false);
  const testBlinkRef = useRef(createBlinkTracker());
  const testBlinkDoneRef = useRef(false);

  function goPhase(next) {
    phaseRef.current = next;
    setPhase(next);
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
    stepRef.current = 0;
    stepSamplesRef.current = 0;
    settleRef.current = 0;
    blinkRef.current = createBlinkTracker();
    blinkDoneRef.current = false;
    testBlinkRef.current = createBlinkTracker();
    testBlinkDoneRef.current = false;
    setStepIndex(0);
    setCount(0);
    setTrained([]);
    setTrainedCount(0);
    setTestScore(0);
    setTestLiveness(false);
    setRecording(false);
    setDetected(false);
    setQualityOk(false);
    setMesh(null);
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

          if (currentPhase === 'capture') {
            setQualityOk(ready);
            if (recOn && collected < ENROLL_TARGET_SAMPLES) {
              if (!quality.ok) {
                settleRef.current = 0;
                setMesh(mapped);
                setStatus(`${quality.reason || 'Gambar kurang jelas'}. Posisikan wajah di depan kamera.`);
              } else {
                const step = ENROLL_STEPS[Math.min(stepRef.current, TOTAL_STEPS - 1)];
                const pose = checkHeadPose(det, step.key === 'blink' ? 'front' : step.key);
                let stepReady = pose.ok;
                let guide = pose.guide;
                if (stepReady && step.key === 'blink') {
                  if (blinkRef.current.update(eyeOpenness(det)).blinked) blinkDoneRef.current = true;
                  if (!blinkDoneRef.current) {
                    stepReady = false;
                    guide = 'Kedipkan mata sekali untuk melanjutkan';
                  }
                }

                setMesh(mapped);
                if (!stepReady) {
                  // Tidak ada sampel yang masuk saat pengguna bergerak.
                  settleRef.current = 0;
                  setStatus(`Sesuaikan posisi: ${guide || 'arahkan wajah ke kamera'}`);
                } else if (settleRef.current < SETTLE_FRAMES) {
                  settleRef.current += 1;
                  setStatus(
                    `Tahan posisi (${settleRef.current}/${SETTLE_FRAMES})...`
                  );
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
                    stepSamplesRef.current += 1;
                    const next = descriptorsRef.current.length;
                    setCount(next);
                    setStatus(
                      `Merekam ${step.label.toLowerCase()}... ${next} / ${ENROLL_TARGET_SAMPLES} sampel`
                    );
                    if (stepSamplesRef.current >= step.target && stepRef.current < TOTAL_STEPS - 1) {
                      stepRef.current += 1;
                      stepSamplesRef.current = 0;
                      settleRef.current = 0;
                      blinkRef.current.reset();
                      blinkDoneRef.current = false;
                      setStepIndex(stepRef.current);
                      setStatus(`Bersiap: ${ENROLL_STEPS[stepRef.current].label}`);
                    }
                    if (next >= ENROLL_TARGET_SAMPLES) {
                      recordingRef.current = false;
                      setRecording(false);
                      goPhase('collected');
                      setStatus('100 sampel berhasil dikumpulkan. Simpan wajah atau uji live terlebih dahulu.');
                    }
                  }
                }
              }
            } else {
              setMesh(mapped);
              if (!quality.ok) {
                setStatus(`${quality.reason || 'Gambar kurang jelas'}. Posisikan wajah di depan kamera`);
              } else {
                setStatus(
                  recOn
                    ? 'Merekam... tahan posisi wajah sesuai instruksi'
                    : 'Wajah terdeteksi. Tekan Start untuk mulai menangkap sampel'
                );
              }
            }
          } else if (currentPhase === 'test') {
            const pose = checkHeadPose(det, 'front');
            if (!ready || !pose.ok) {
              scoresRef.current = [];
              setTestScore(0);
              setTestLiveness(false);
              testBlinkRef.current.reset();
              testBlinkDoneRef.current = false;
              setQualityOk(false);
              setMesh(mapped);
              setStatus(
                !quality.ok
                  ? `${quality.reason || 'Gambar kurang jelas'}. Posisikan wajah di depan kamera`
                  : `Sesuaikan posisi: ${pose.guide || 'arahkan wajah lurus ke kamera'}`
              );
            } else {
              if (testBlinkRef.current.update(eyeOpenness(det)).blinked) testBlinkDoneRef.current = true;
              setTestLiveness(testBlinkDoneRef.current);
              const match = bestMatchForUser(det.descriptor, trainedRef.current);
              const score = match ? match.score : 0;
              const recent = [...scoresRef.current.slice(-4), score];
              scoresRef.current = recent;
              const avg = Math.round(recent.reduce((a, b) => a + b, 0) / recent.length);
              setTestScore(avg);
              setQualityOk(true);
              setMesh(mapped);
              setStatus(
                !testBlinkDoneRef.current
                  ? `Kedipkan mata untuk verifikasi liveness... (kecocokan ${avg}%)`
                  : avg >= ENROLL_MATCH_THRESHOLD
                    ? `Uji live berhasil. Kecocokan ${avg}% dengan wajah yang baru didaftarkan.`
                    : `Kecocokan ${avg}%. Arahkan wajah lurus ke kamera (minimal ${ENROLL_MATCH_THRESHOLD}%).`
              );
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
            if (recordingRef.current) {
              setStatus('Wajah tidak terdeteksi. Posisikan wajah di depan kamera (perekaman tetap berjalan)');
            } else {
              setStatus('Posisikan wajah lurus ke kamera');
            }
          } else if (currentPhase === 'test') {
            scoresRef.current = [];
            setTestScore(0);
            setTestLiveness(false);
            testBlinkRef.current.reset();
            testBlinkDoneRef.current = false;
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
  const progressPct = Math.min(100, Math.round((count / ENROLL_TARGET_SAMPLES) * 100));
  const testReady = detected && qualityOk && testLiveness && testScore >= ENROLL_MATCH_THRESHOLD;
  const isTest = phase === 'test';
  const busy = phase === 'training';
  const direction = ENROLL_STEPS[Math.min(stepIndex, TOTAL_STEPS - 1)].label;

  function toggleRecording() {
    if (recordingRef.current) {
      recordingRef.current = false;
      setRecording(false);
      if (phaseRef.current === 'capture' && descriptorsRef.current.length < ENROLL_TARGET_SAMPLES) {
        setStatus(
          descriptorsRef.current.length
            ? `${descriptorsRef.current.length} / ${ENROLL_TARGET_SAMPLES} sampel terkumpul. Tekan Start untuk melanjutkan.`
            : 'Wajah terdeteksi. Tekan Start untuk mulai menangkap sampel'
        );
      }
      return;
    }
    if (complete || phaseRef.current !== 'capture') return;
    scoresRef.current = [];
    setTestScore(0);
    recordingRef.current = true;
    setRecording(true);
    setStatus('Merekam dimulai. Ikuti instruksi arah kepala');
  }

  function resetSamples() {
    descriptorsRef.current = [];
    setCount(0);
    stepRef.current = 0;
    stepSamplesRef.current = 0;
    settleRef.current = 0;
    blinkRef.current = createBlinkTracker();
    blinkDoneRef.current = false;
    testBlinkRef.current = createBlinkTracker();
    testBlinkDoneRef.current = false;
    setTestLiveness(false);
    setStepIndex(0);
    recordingRef.current = false;
    setRecording(false);
    avatarRef.current = '';
    trainedRef.current = [];
    setTrained([]);
    setTrainedCount(0);
    setTestScore(0);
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
    goPhase('training');
    setStatus(`Melatih embedding wajah dari ${descriptorsRef.current.length} sampel...`);
    setTimeout(() => {
      trainDescriptors();
      scoresRef.current = [];
      setTestScore(0);
      testBlinkRef.current = createBlinkTracker();
      testBlinkDoneRef.current = false;
      setTestLiveness(false);
      goPhase('test');
      setStatus('Uji live. Arahkan wajah lurus ke kamera lalu kedipkan mata.');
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
            <circle className="enroll-ring-track" cx="50" cy="50" r="47" />
            <circle
              className={`enroll-ring-progress${(isTest ? testReady : complete) ? ' is-done' : ''}`}
              cx="50"
              cy="50"
              r="47"
              strokeDasharray="295.31"
              strokeDashoffset={295.31 * (1 - Math.min(100, Math.max(0, isTest ? testScore : progressPct)) / 100)}
            />
          </svg>
          <div className={`enroll-circle${recording ? ' is-capturing' : ''}`} ref={stageRef}>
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
          <strong>{complete ? 'Sampel lengkap' : isTest ? 'Uji live kecocokan wajah' : direction}</strong>
        </div>
        {isTest && (
          <p className="enroll-direction-sub">
            Minimal {ENROLL_MATCH_THRESHOLD}% kecocokan agar wajah bisa disimpan.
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
          {complete && (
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
            <button type="button" className="btn ghost sm" onClick={resetSamples} disabled={!count || busy}>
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
