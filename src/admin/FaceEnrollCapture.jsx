import { useEffect, useRef, useState } from 'react';
import Icon from '../components/Icon.jsx';
import {
  ENROLL_MATCH_THRESHOLD,
  ENROLL_TARGET_SAMPLES,
  bestMatchForUser,
  cameraErrorMessage,
  captureFaceThumb,
  captureSnapshot,
  checkFrameQuality,
  detectFace,
  loadFaceModels,
  openCamera,
  stopStream,
  trainFaceDescriptors,
} from '../lib/face.js';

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

// Area panduan wajah di tengah kamera, sejajar dengan lengkungan ( ).
// Hanya wajah yang pusatnya berada di dalam elips ini yang boleh dipindai.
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

export default function FaceEnrollCapture({ onReady }) {
  const [phase, setPhase] = useState('starting'); // starting | capture | training | test | error
  const [status, setStatus] = useState('Menyiapkan model pengenalan wajah...');
  const [detected, setDetected] = useState(false);
  const [qualityOk, setQualityOk] = useState(false);
  const [box, setBox] = useState(null);
  const [samples, setSamples] = useState([]); // { descriptor, thumb }
  const [recording, setRecording] = useState(false);
  const [trained, setTrained] = useState([]);
  const [trainedCount, setTrainedCount] = useState(0);
  const [testScore, setTestScore] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const [retryKey, setRetryKey] = useState(0);

  const videoRef = useRef(null);
  const stageRef = useRef(null);
  const streamRef = useRef(null);
  const timerRef = useRef(null);
  const runRef = useRef(false);
  const busyRef = useRef(false);

  const phaseRef = useRef('starting');
  const samplesRef = useRef([]);
  const trainedRef = useRef([]);
  const scoresRef = useRef([]);
  const recordingRef = useRef(false);
  const avatarRef = useRef('');

  function goPhase(next) {
    phaseRef.current = next;
    setPhase(next);
  }

  useEffect(() => {
    let cancelled = false;
    runRef.current = false;
    busyRef.current = false;
    samplesRef.current = [];
    trainedRef.current = [];
    scoresRef.current = [];
    recordingRef.current = false;
    avatarRef.current = '';
    phaseRef.current = 'starting';
    setSamples([]);
    setTrained([]);
    setTrainedCount(0);
    setTestScore(0);
    setRecording(false);
    setDetected(false);
    setQualityOk(false);
    setBox(null);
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
          const inGuide = isFaceInGuide(mapped);
          const quality = checkFrameQuality(video, rawBox);
          const ready = inGuide && quality.ok;
          const recOn = recordingRef.current;

          if (currentPhase === 'capture') {
            setQualityOk(ready);
            if (recOn && samplesRef.current.length < ENROLL_TARGET_SAMPLES) {
              if (!inGuide) {
                setBox(mapped ? { ...mapped, matched: false } : null);
                setStatus('Wajah di luar bingkai. Posisikan wajah di antara tanda kurung.');
              } else if (!quality.ok) {
                setBox(mapped ? { ...mapped, matched: false } : null);
                setStatus(`${quality.reason || 'Gambar kurang jelas'}. Posisikan wajah di bingkai`);
              } else {
                if (!avatarRef.current) avatarRef.current = captureSnapshot(video, 240);
                const thumb = captureFaceThumb(video, rawBox, 96);
                samplesRef.current.push({ descriptor: Array.from(det.descriptor), thumb });
                const count = samplesRef.current.length;
                setSamples(samplesRef.current.slice());
                setBox(mapped ? { ...mapped, matched: true } : null);
                setStatus(`Merekam... ${count} / ${ENROLL_TARGET_SAMPLES} sampel terkumpul`);
                if (count >= ENROLL_TARGET_SAMPLES) {
                  recordingRef.current = false;
                  setRecording(false);
                  goPhase('collected');
                  setStatus(
                    `${ENROLL_TARGET_SAMPLES} sampel terkumpul. Tekan "Next" untuk memproses data wajah.`
                  );
                }
              }
            } else {
              setBox(mapped ? { ...mapped, matched: ready } : null);
              if (!inGuide) {
                setStatus('Posisikan wajah lurus di tengah bingkai');
              } else if (!quality.ok) {
                setStatus(`${quality.reason || 'Gambar kurang jelas'}. Posisikan wajah di bingkai`);
              } else {
                setStatus(
                  recOn
                    ? 'Merekam... tahan posisi wajah lurus ke kamera'
                    : 'Wajah terdeteksi. Tekan Start untuk mulai menangkap sampel'
                );
              }
            }
          } else if (currentPhase === 'test') {
            if (!ready) {
              scoresRef.current = [];
              setTestScore(0);
              setQualityOk(false);
              setBox(mapped ? { ...mapped, matched: false } : null);
              setStatus(
                !inGuide
                  ? 'Posisikan wajah lurus di tengah bingkai'
                  : `${quality.reason || 'Gambar kurang jelas'}. Posisikan wajah di bingkai`
              );
            } else {
              const match = bestMatchForUser(det.descriptor, trainedRef.current);
              const score = match ? match.score : 0;
              const recent = [...scoresRef.current.slice(-4), score];
              scoresRef.current = recent;
              const avg = Math.round(recent.reduce((a, b) => a + b, 0) / recent.length);
              setTestScore(avg);
              setQualityOk(true);
              setBox(mapped ? { ...mapped, matched: avg >= ENROLL_MATCH_THRESHOLD } : null);
              setStatus(
                avg >= ENROLL_MATCH_THRESHOLD
                  ? `Uji live berhasil. Kecocokan ${avg}% dengan wajah yang baru didaftarkan.`
                  : `Kecocokan ${avg}%. Arahkan wajah lurus ke kamera (minimal ${ENROLL_MATCH_THRESHOLD}%).`
              );
            }
          } else {
            // Fase collected / training: hanya tampilkan tracking wajah.
            setQualityOk(ready);
            setBox(mapped ? { ...mapped, matched: ready } : null);
          }
        } else {
          setDetected(false);
          setQualityOk(false);
          setBox(null);
          if (currentPhase === 'capture') {
            if (recordingRef.current) setStatus('Wajah tidak terdeteksi. Posisikan wajah di dalam bingkai (perekaman tetap berjalan)');
            else setStatus('Posisikan wajah lurus ke kamera di dalam bingkai');
          } else if (currentPhase === 'test') {
            scoresRef.current = [];
            setTestScore(0);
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
        setStatus('Posisikan wajah lurus ke kamera di dalam bingkai');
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
  const count = samples.length;
  const progressPct = Math.min(100, Math.round((count / ENROLL_TARGET_SAMPLES) * 100));
  const canTrain = count >= ENROLL_TARGET_SAMPLES && (phase === 'capture' || phase === 'collected');
  const testReady = detected && qualityOk && testScore >= ENROLL_MATCH_THRESHOLD;
  const isRecording = phase === 'capture' && recording;
  const canRecord = phase === 'capture' && count < ENROLL_TARGET_SAMPLES;

  function toggleRecording() {
    if (recordingRef.current) {
      recordingRef.current = false;
      setRecording(false);
      if (phaseRef.current === 'capture' && samplesRef.current.length < ENROLL_TARGET_SAMPLES) {
        setStatus(
          samplesRef.current.length
            ? `Perekaman dijeda. ${samplesRef.current.length} / ${ENROLL_TARGET_SAMPLES} sampel terkumpul. Tekan Start untuk melanjutkan.`
            : 'Wajah terdeteksi. Wajah lurus ke kamera, tekan Start untuk mulai menangkap sampel'
        );
      }
      return;
    }
    if (!canRecord) return;
    scoresRef.current = [];
    setTestScore(0);
    recordingRef.current = true;
    setRecording(true);
    setStatus('Merekam dimulai. Wajah lurus ke kamera');
  }

  function clearSamples() {
    samplesRef.current = [];
    setSamples([]);
    recordingRef.current = false;
    setRecording(false);
    avatarRef.current = '';
    if (phaseRef.current === 'collected' || phaseRef.current === 'capture') {
      goPhase('capture');
      setStatus('Posisikan wajah lurus ke kamera di dalam bingkai');
    }
  }

  function train() {
    if (samplesRef.current.length < ENROLL_TARGET_SAMPLES) return;
    recordingRef.current = false;
    setRecording(false);
    goPhase('training');
    setStatus(`Melatih embedding wajah dari ${samplesRef.current.length} sampel...`);
    setTimeout(() => {
      const descriptors = trainFaceDescriptors(
        samplesRef.current.map((s) => s.descriptor),
        3
      );
      trainedRef.current = descriptors;
      scoresRef.current = [];
      setTrained(descriptors);
      setTrainedCount(samplesRef.current.length);
      setTestScore(0);
      goPhase('test');
      setStatus('Uji live. Arahkan wajah lurus ke kamera untuk mengukur kecocokan.');
    }, 80);
  }

  function retake() {
    samplesRef.current = [];
    trainedRef.current = [];
    scoresRef.current = [];
    recordingRef.current = false;
    avatarRef.current = '';
    setSamples([]);
    setTrained([]);
    setTrainedCount(0);
    setTestScore(0);
    setRecording(false);
    goPhase('capture');
    setStatus('Posisikan wajah lurus ke kamera di dalam bingkai');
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
        </div>
      </div>
    );
  }

  const isTest = phase === 'test';
  const showCaptureUi = !isTest;

  return (
    <div className="enroll-box">
      <div
        className={`enroll-camera ${detected && qualityOk ? 'is-detected' : ''}`}
        ref={stageRef}
      >
        <video ref={videoRef} className="enroll-video" autoPlay playsInline muted />
        {box && (
          <>
            <svg
              className="face-box-layer"
              viewBox={`0 0 ${box.width} ${box.height}`}
              preserveAspectRatio="none"
            >
              <rect
                className={`face-box-rect ${box.matched ? 'is-ok' : ''}`}
                x={box.box.x}
                y={box.box.y}
                width={box.box.w}
                height={box.box.h}
                rx="10"
              />
              {box.points.map((p, idx) => (
                <circle
                  key={idx}
                  className={`face-box-dot ${box.matched ? 'is-ok' : ''}`}
                  cx={p.x}
                  cy={p.y}
                  r="1.7"
                />
              ))}
            </svg>
          </>
        )}
        {phase === 'starting' && (
          <div className="enroll-loading">
            <span className="spinner" />
            <span>{status}</span>
          </div>
        )}
        <svg
          className={`enroll-guide${detected && qualityOk ? ' is-ok' : ''}`}
          viewBox="0 0 300 400"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path className="enroll-guide-arc" d="M 103 58 C 64 112, 64 288, 103 342" />
          <path className="enroll-guide-arc" d="M 197 58 C 236 112, 236 288, 197 342" />
        </svg>
        <div className="enroll-guide-pills">
          <span className={`enroll-guide-pill${detected && qualityOk ? ' is-ok' : ''}`}>
            <span className="live-dot" />
            Hadap depan
          </span>
          <span className="enroll-guide-pill">
            {count}/{ENROLL_TARGET_SAMPLES} sampel
          </span>
        </div>
        {isRecording && (
          <div className="enroll-rec-badge">
            <i />
            MEREKAM {count}/{ENROLL_TARGET_SAMPLES}
          </div>
        )}
        {isTest && (
          <div className={`enroll-match-badge${testReady ? ' is-ok' : ''}`}>
            <strong>{testScore}%</strong>
            <span>Match</span>
          </div>
        )}
        {detected && qualityOk && phase !== 'starting' && <div className="enroll-scanline" />}
      </div>

      {showCaptureUi && (
        <div className="enroll-info">
          <div className="enroll-progress-card">
            <div className="enroll-progress-head">
              <p className="enroll-status">
                <span className={`status-dot ${recording ? 'on' : detected && qualityOk ? 'on' : ''}`} />
                {status}
              </p>
              <span className={`pill sm ${count >= ENROLL_TARGET_SAMPLES ? 'success' : 'neutral-pill'}`}>
                Terkumpul: {count} / {ENROLL_TARGET_SAMPLES}
              </span>
            </div>
            <div
              className="enroll-progress"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={ENROLL_TARGET_SAMPLES}
              aria-valuenow={count}
            >
              <i style={{ width: `${progressPct}%` }} />
            </div>
          </div>

          <div className="enroll-samples-panel">
            <div className="enroll-samples-head">
              <span>Sampel gambar</span>
              <span>{count}/{ENROLL_TARGET_SAMPLES} foto</span>
            </div>
            {count === 0 ? (
              <div className="enroll-samples-empty">
                <Icon name="camera" size={18} />
                <span>Belum ada sampel. Tekan Start untuk menangkap gambar wajah secara beruntun.</span>
              </div>
            ) : (
              <div className="enroll-samples-grid">
                {samples.map((s, idx) => (
                  <div className="enroll-sample-thumb" key={idx} title={`Sampel ${idx + 1}`}>
                    {s.thumb ? (
                      <img src={s.thumb} alt={`Sampel ${idx + 1}`} />
                    ) : (
                      <Icon name="user" size={16} />
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="enroll-actions">
            {phase !== 'collected' && phase !== 'training' && (
              <button
                type="button"
                className={`btn primary enroll-hold-btn${recording ? ' is-recording' : ''}`}
                onClick={toggleRecording}
                disabled={!canRecord && !recording}
              >
                <Icon name="camera" size={14} />
                {recording ? 'Stop' : 'Start'}
              </button>
            )}
            {count > 0 && phase !== 'training' && (
              <button type="button" className="btn ghost sm" onClick={clearSamples}>
                Hapus Sampel
              </button>
            )}
            <button type="button" className="btn primary" onClick={train} disabled={!canTrain}>
              <Icon name="check" size={14} />
              Next
            </button>
          </div>
          {count < ENROLL_TARGET_SAMPLES && (
            <p className="enroll-hint">
              Tombol Next aktif setelah minimal {ENROLL_TARGET_SAMPLES} sampel terkumpul ({ENROLL_TARGET_SAMPLES - count} lagi).
            </p>
          )}
        </div>
      )}

      {isTest && (
        <div className="enroll-info">
          <div className="enroll-test-card">
            <div className="enroll-test-head">
              <div>
                <strong>Uji Live / Preview</strong>
                <span>
                  Kecocokan wajah live terhadap {trainedCount} sampel yang baru dilatih menjadi {trained.length} centroid embedding.
                </span>
              </div>
              <div className={`enroll-test-score${testReady ? ' is-ok' : ''}`}>
                {testScore}% <small>Match</small>
              </div>
            </div>
            <div className="enroll-progress">
              <i
                style={{
                  width: `${Math.max(4, Math.min(100, testScore))}%`,
                  background: testReady ? 'var(--success)' : 'var(--warning)',
                }}
              />
            </div>
            <p className="enroll-status">
              <span className={`status-dot ${testReady ? 'on' : ''}`} />
              {status}
            </p>
            <p className="enroll-hint">
              Minimal {ENROLL_MATCH_THRESHOLD}% kecocokan untuk dianggap akurat. Jika kurang akurat, tekan Ambil Ulang untuk merekam
              ulang sampel wajah.
            </p>
          </div>
          <div className="enroll-actions">
            <button type="button" className="btn ghost" onClick={retake}>
              <Icon name="refresh" size={14} />
              Ambil Ulang
            </button>
            <button type="button" className="btn primary" onClick={saveTrained} disabled={!testReady}>
              <Icon name="check" size={14} />
              Gunakan &amp; Simpan Wajah
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
