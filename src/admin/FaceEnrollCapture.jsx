import { useEffect, useRef, useState } from 'react';
import Icon from '../components/Icon.jsx';
import {
  ENROLL_ANGLES,
  ENROLL_SAMPLES_PER_ANGLE,
  averageDescriptors,
  cameraErrorMessage,
  captureSnapshot,
  checkEnrollPose,
  detectFace,
  loadFaceModels,
  openCamera,
  stopStream,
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

export default function FaceEnrollCapture({ onReady }) {
  const [phase, setPhase] = useState('starting'); // starting | scanning | complete | error
  const [status, setStatus] = useState('Menyiapkan model pengenalan wajah...');
  const [detected, setDetected] = useState(false);
  const [poseOk, setPoseOk] = useState(false);
  const [box, setBox] = useState(null);
  const [step, setStep] = useState(0);
  const [captures, setCaptures] = useState([]);
  const [errorMsg, setErrorMsg] = useState('');
  const [retryKey, setRetryKey] = useState(0);

  const videoRef = useRef(null);
  const stageRef = useRef(null);
  const streamRef = useRef(null);
  const timerRef = useRef(null);
  const runRef = useRef(false);
  const busyRef = useRef(false);
  const stableRef = useRef(0);
  const stepRef = useRef(0);
  const capturesRef = useRef([]);
  const samplesRef = useRef([]);
  const cooldownRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    runRef.current = false;
    busyRef.current = false;
    stableRef.current = 0;
    stepRef.current = 0;
    capturesRef.current = [];
    samplesRef.current = [];
    cooldownRef.current = 0;
    setStep(0);
    setCaptures([]);
    setDetected(false);
    setPoseOk(false);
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
        timerRef.current = setTimeout(loop, 120);
        return;
      }
      busyRef.current = true;
      try {
        const det = await detectFace(video);
        if (!runRef.current || cancelled) return;
        if (det && det.descriptor) {
          setDetected(true);
          const angle = ENROLL_ANGLES[stepRef.current];
          const pose = checkEnrollPose(det, angle?.key);
          const mapped = mapDetectionToScreen(det, video, stageRef.current);
          setBox(mapped ? { ...mapped, matched: pose.ok } : null);
          if (Date.now() < cooldownRef.current) {
            stableRef.current = 0;
            samplesRef.current = [];
            setPoseOk(false);
            setStatus('Sampel tersimpan — siapkan posisi berikutnya...');
          } else if (!pose.ok) {
            stableRef.current = 0;
            samplesRef.current = [];
            setPoseOk(false);
            setStatus(pose.guide);
          } else {
            setPoseOk(true);
            samplesRef.current.push(Array.from(det.descriptor));
            stableRef.current += 1;
            setStatus(
              `Wajah ${angle.label.toLowerCase()} terdeteksi — tahan posisi (${stableRef.current}/${ENROLL_SAMPLES_PER_ANGLE})...`
            );
            if (stableRef.current >= ENROLL_SAMPLES_PER_ANGLE) {
              const descriptor = averageDescriptors(samplesRef.current) || Array.from(det.descriptor);
              const snapshot = captureSnapshot(video, 240);
              const nextCaptures = [
                ...capturesRef.current,
                {
                  descriptor,
                  snapshot,
                  angle: angle?.key || `s${stepRef.current}`,
                },
              ];
              capturesRef.current = nextCaptures;
              setCaptures(nextCaptures);
              stableRef.current = 0;
              samplesRef.current = [];
              setPoseOk(false);
              cooldownRef.current = Date.now() + 1100;
              stepRef.current += 1;
              if (stepRef.current >= ENROLL_ANGLES.length) {
                runRef.current = false;
                stopStream(streamRef.current);
                streamRef.current = null;
                setDetected(false);
                setPhase('complete');
                return;
              }
              setStep(stepRef.current);
            }
          }
        } else {
          setDetected(false);
          setPoseOk(false);
          setBox(null);
          stableRef.current = 0;
          samplesRef.current = [];
          if (Date.now() >= cooldownRef.current) setStatus('Posisikan wajah di dalam bingkai');
        }
      } catch (err) {
        console.warn('enroll detect error', err);
      }
      busyRef.current = false;
      if (runRef.current && !cancelled) timerRef.current = setTimeout(loop, 220);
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
        setPhase('scanning');
        setStatus('Posisikan wajah di dalam bingkai');
        loop();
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
      stopStream(streamRef.current);
      streamRef.current = null;
    };
  }, [retryKey]);

  const retry = () => setRetryKey((k) => k + 1);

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

  if (phase === 'complete') {
    return (
      <div className="enroll-box complete-box">
        <div className="enroll-success-head">
          <span className="success-circle">
            <Icon name="check" size={18} />
          </span>
          <div>
            <strong>3 sudut wajah berhasil diambil</strong>
            <p>Tiap sudut dirata-rata dari {ENROLL_SAMPLES_PER_ANGLE} bingkai — siap dipakai untuk verifikasi absensi.</p>
          </div>
        </div>
        <div className="enroll-thumbs">
          {captures.map((c, idx) => (
            <div className="enroll-thumb" key={idx}>
              {c.snapshot ? <img src={c.snapshot} alt={`Sampel ${idx + 1}`} /> : <Icon name="user" size={22} />}
              <span>{idx + 1}</span>
            </div>
          ))}
        </div>
        <div className="enroll-actions">
          <button type="button" className="btn ghost" onClick={retry}>
            <Icon name="refresh" size={14} />
            Ambil Ulang
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() =>
              onReady({
                descriptors: captures.map((c) => c.descriptor),
                avatar: captures[0]?.snapshot || '',
              })
            }
          >
            <Icon name="check" size={14} />
            Gunakan &amp; Simpan Wajah
          </button>
        </div>
      </div>
    );
  }

  const angle = ENROLL_ANGLES[step] || ENROLL_ANGLES[ENROLL_ANGLES.length - 1];

  return (
    <div className="enroll-box">
      <div className={`enroll-camera ${poseOk ? 'is-detected' : ''}`} ref={stageRef}>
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
            <div
              className={`face-tag ${box.matched ? 'is-ok' : ''}`}
              style={{
                left: Math.max(10, Math.min(box.width - 150, box.box.x)),
                top: box.box.y > 60 ? box.box.y - 8 : box.box.y + box.box.h + 12,
                transform: box.box.y > 60 ? 'translateY(-100%)' : 'none',
              }}
            >
              <strong>{angle.label}</strong>
              <span>
                {stableRef.current}/{ENROLL_SAMPLES_PER_ANGLE} bingkai
              </span>
            </div>
          </>
        )}
        {phase === 'starting' && (
          <div className="enroll-loading">
            <span className="spinner" />
            <span>{status}</span>
          </div>
        )}
        <div className="enroll-oval" />
        <div className="enroll-cam-badge">
          <span className="live-dot" />
          Kamera depan · tracking real-time
        </div>
        {detected && phase === 'scanning' && <div className="enroll-scanline" />}
      </div>

      <div className="enroll-info">
        <div className="enroll-steps">
          {ENROLL_ANGLES.map((a, idx) => (
            <div key={a.key} className={`enroll-step ${idx < step ? 'done' : idx === step ? 'active' : ''}`}>
              <span>{idx < step ? <Icon name="check" size={10} /> : idx + 1}</span>
              {a.label}
            </div>
          ))}
        </div>
        <div className="enroll-current">
          <div>
            <strong>{angle.label}</strong>
            <span>{angle.hint} · wajah ditangkap otomatis</span>
          </div>
          <span className={`pill sm ${poseOk ? 'success' : 'neutral-pill'}`}>
            {poseOk ? 'Arah wajah sesuai' : detected ? 'Sesuaikan arah wajah' : 'Menunggu wajah'}
          </span>
        </div>
        <p className="enroll-status">
          <span className={`status-dot ${poseOk ? 'on' : ''}`} />
          {status}
        </p>
        <div className="enroll-thumbs small">
          {ENROLL_ANGLES.map((_, idx) => (
            <div className={`enroll-thumb ${idx < captures.length ? 'filled' : ''}`} key={idx}>
              {captures[idx]?.snapshot ? <img src={captures[idx].snapshot} alt={`Sampel ${idx + 1}`} /> : <span>{idx + 1}</span>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
