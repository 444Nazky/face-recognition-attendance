// Deteksi liveness aktif + anti-spoofing pasif untuk alur pendaftaran dan scan wajah.
// Semua perhitungan memakai landmark 68 titik dan crop video kecil (64x64)
// sehingga ringan berjalan real-time di WebView.

import { ANTISPOOF_FAKE_THRESHOLD } from './antispoof.js';

export const SPOOF_WARNING_TEXT =
  'Wajah tidak asli terdeteksi. Gunakan wajah asli secara langsung, bukan foto atau layar.';

// Ambang model CNN anti-spoofing (probabilitas kelas live).
const MODEL_FAKE_MAX = ANTISPOOF_FAKE_THRESHOLD;
const MODEL_FRESH_MS = 1500;
const MODEL_FAKE_STREAK = 2;
// Spoof pasif hanya dipicu bila sinyal bertahan cukup lama, bukan sekadar
// beberapa tick cepat yang bisa membaca frame kamera yang sama.
const FROZEN_HOLD_MS = 1200;
const ARTIFACT_HOLD_MS = 700;

export const LIVENESS_ACTIONS = [
  { key: 'front', label: 'Hadap lurus ke kamera', guide: 'Hadap lurus ke kamera' },
  { key: 'left', label: 'Tolehkan wajah ke kiri', guide: 'Tolehkan wajah ke kiri' },
  { key: 'right', label: 'Tolehkan wajah ke kanan', guide: 'Tolehkan wajah ke kanan' },
  { key: 'mouth', label: 'Buka mulut sedikit', guide: 'Buka mulut sedikit' },
];

const STEP_HOLD_FRAMES = { front: 3, left: 3, right: 3, mouth: 2 };
const MAX_CONSECUTIVE_SPOOF = 2;
const SPOOF_COOLDOWN_MS = 1300;
const RESTART_BLOCK_MS = 1800;
const MOTION_WINDOW_MS = 1400;
const MIN_SHAPE_MOTION = 0.0009;
const PARALLAX_MIN = 0.055;
const PARALLAX_MIN_SAMPLES = 4;
const PARALLAX_MIN_EXCURSION = 0.18;
const STEP_TIMEOUT_MS = 15000;
const SHAPE_INDICES = [0, 4, 8, 12, 16, 27, 30, 33, 36, 39, 42, 45, 48, 54, 57, 60, 64, 67];

function avg(points) {
  let x = 0;
  let y = 0;
  for (const p of points) {
    x += p.x;
    y += p.y;
  }
  return { x: x / points.length, y: y / points.length };
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function shuffledActions() {
  const list = LIVENESS_ACTIONS.map((a) => ({ ...a }));
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

// Estimasi pose kepala (yaw, pitch, roll), bukaan mata/mulut, dan rasio
// kedalaman hidung terhadap kontur pipi/rahang dari landmark 68 titik.
export function estimateFaceGeometry(detection) {
  const positions = detection?.landmarks?.positions;
  if (!positions || positions.length < 68) return null;
  const leftEyePts = positions.slice(36, 42);
  const rightEyePts = positions.slice(42, 48);
  const eyeLeft = avg(leftEyePts);
  const eyeRight = avg(rightEyePts);
  const eyeDist = dist(eyeLeft, eyeRight);
  if (!eyeDist || eyeDist < 16) return null;

  const noseTip = positions[30];
  const eyeMid = { x: (eyeLeft.x + eyeRight.x) / 2, y: (eyeLeft.y + eyeRight.y) / 2 };
  const yaw = (noseTip.x - eyeMid.x) / eyeDist;
  const roll = (Math.atan2(eyeRight.y - eyeLeft.y, eyeRight.x - eyeLeft.x) * 180) / Math.PI;

  const mouthCenter = avg(positions.slice(48, 68));
  const eyeMouthSpan = Math.max(mouthCenter.y - eyeMid.y, 1);
  const pitch = (noseTip.y - eyeMid.y) / eyeMouthSpan;

  const earLeft =
    (dist(leftEyePts[1], leftEyePts[5]) + dist(leftEyePts[2], leftEyePts[4])) /
    (2 * Math.max(dist(leftEyePts[0], leftEyePts[3]), 1));
  const earRight =
    (dist(rightEyePts[1], rightEyePts[5]) + dist(rightEyePts[2], rightEyePts[4])) /
    (2 * Math.max(dist(rightEyePts[0], rightEyePts[3]), 1));
  const earAvg = (earLeft + earRight) / 2;

  const mouthInnerVertical = dist(positions[62], positions[66]);
  const mouthWidth = Math.max(dist(positions[60], positions[64]), 1);
  const mouthOpen = mouthInnerVertical / mouthWidth;

  const leftJaw = positions[0];
  const rightJaw = positions[16];
  const jawSpan = Math.max(Math.abs(rightJaw.x - leftJaw.x), 1);
  const faceWidth = Math.hypot(rightJaw.x - leftJaw.x, rightJaw.y - leftJaw.y) || eyeDist * 3;
  const noseRel = clamp((noseTip.x - leftJaw.x) / jawSpan, -0.5, 1.5);
  const cheekLeft = positions[2];
  const cheekRight = positions[14];
  const cheekDepthRatio = (dist(noseTip, cheekLeft) + dist(noseTip, cheekRight)) / (2 * faceWidth);

  const shape = SHAPE_INDICES.map((i) => ({
    x: (positions[i].x - eyeMid.x) / eyeDist,
    y: (positions[i].y - eyeMid.y) / eyeDist,
  }));

  return {
    yaw,
    pitch,
    roll,
    eyeDist,
    earAvg,
    mouthOpen,
    faceWidth,
    noseRel,
    cheekDepthRatio,
    noseTip,
    eyeMid,
    shape,
  };
}

export function checkActionMatch(geometry, actionKey) {
  if (!geometry) return { ok: false, guide: 'Posisikan wajah di dalam bingkai' };
  const { yaw, roll, mouthOpen } = geometry;
  if (actionKey === 'left') {
    return yaw >= 0.15
      ? { ok: true, guide: '' }
      : { ok: false, guide: 'Tolehkan wajah sedikit ke kiri' };
  }
  if (actionKey === 'right') {
    return yaw <= -0.15
      ? { ok: true, guide: '' }
      : { ok: false, guide: 'Tolehkan wajah sedikit ke kanan' };
  }
  if (actionKey === 'mouth') {
    return mouthOpen >= 0.24
      ? { ok: true, guide: '' }
      : { ok: false, guide: 'Buka mulut sedikit' };
  }
  const frontOk = Math.abs(yaw) <= 0.16 && Math.abs(roll) <= 16;
  return frontOk
    ? { ok: true, guide: '' }
    : { ok: false, guide: 'Luruskan wajah menghadap kamera' };
}

// Crop kecil area wajah (dengan margin) untuk cek artefak layar/foto:
// moire, silau, tepi persegi, tekstur datar, dan bingkai beku.
function analyzeArtifacts(videoEl, box, prevGray) {
  if (!videoEl || !videoEl.videoWidth || !box) return null;
  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  const size = 64;
  if (!analyzeArtifacts.canvas) analyzeArtifacts.canvas = document.createElement('canvas');
  const canvas = analyzeArtifacts.canvas;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const side = Math.min(vw, vh, Math.max(box.width, box.height) * 1.7);
  const sx = clamp(cx - side / 2, 0, Math.max(0, vw - side));
  const sy = clamp(cy - side / 2, 0, Math.max(0, vh - side));
  ctx.drawImage(videoEl, sx, sy, side, side, 0, 0, size, size);
  const data = ctx.getImageData(0, 0, size, size).data;
  const gray = new Float32Array(size * size);
  let sum = 0;
  let glare = 0;
  for (let i = 0; i < gray.length; i += 1) {
    const p = i * 4;
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const v = 0.299 * r + 0.587 * g + 0.114 * b;
    gray[i] = v;
    sum += v;
    if (v > 246 || (r > 250 && g > 250 && b > 250)) glare += 1;
  }
  const mean = sum / gray.length;
  let varSum = 0;
  for (let i = 0; i < gray.length; i += 1) {
    const d = gray[i] - mean;
    varSum += d * d;
  }
  const variance = varSum / gray.length;

  // Varians Laplacian sebagai ukuran tekstur.
  let lapSum = 0;
  let lapSq = 0;
  let lapCount = 0;
  for (let y = 1; y < size - 1; y += 1) {
    for (let x = 1; x < size - 1; x += 1) {
      const i = y * size + x;
      const lap = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - size] - gray[i + size];
      lapSum += lap;
      lapSq += lap * lap;
      lapCount += 1;
    }
  }
  const lapMean = lapSum / lapCount;
  const textureVariance = Math.max(0, lapSq / lapCount - lapMean * lapMean);

  // Energi frekuensi tinggi (kandidat moire layar) dibanding gradien dasar.
  let d1 = 0;
  let d2 = 0;
  let gradCount = 0;
  const strongLine = 26;
  let strongRows = 0;
  let strongCols = 0;
  const rowFrac = new Float32Array(size);
  const colFrac = new Float32Array(size);
  for (let y = 0; y < size; y += 1) {
    let rowStrong = 0;
    for (let x = 1; x < size - 1; x += 1) {
      const i = y * size + x;
      const g1 = Math.abs(gray[i + 1] - gray[i - 1]) * 0.5;
      d1 += g1;
      d2 += Math.abs(gray[i - 1] - 2 * gray[i] + gray[i + 1]);
      gradCount += 1;
      if (g1 > strongLine) rowStrong += 1;
    }
    rowFrac[y] = rowStrong / Math.max(1, size - 2);
  }
  for (let x = 0; x < size; x += 1) {
    let colStrong = 0;
    for (let y = 1; y < size - 1; y += 1) {
      const i = y * size + x;
      const g1 = Math.abs(gray[i + size] - gray[i - size]) * 0.5;
      if (g1 > strongLine) colStrong += 1;
    }
    colFrac[x] = colStrong / Math.max(1, size - 2);
  }
  for (let i = 0; i < size; i += 1) {
    if (rowFrac[i] > 0.55) strongRows += 1;
    if (colFrac[i] > 0.55) strongCols += 1;
  }
  const gradMean = gradCount ? d1 / gradCount : 0;
  const d2Mean = gradCount ? d2 / gradCount : 0;
  const moireScore = d2Mean / (gradMean + 2.5);
  const screenEdgeScore = (strongRows + strongCols) / (2 * size);
  const glareRatio = glare / gray.length;

  let frameDiff = 255;
  let frozen = false;
  if (prevGray && prevGray.length === gray.length) {
    let diffSum = 0;
    for (let i = 0; i < gray.length; i += 1) diffSum += Math.abs(gray[i] - prevGray[i]);
    frameDiff = diffSum / gray.length;
    frozen = frameDiff < 0.45;
  }

  const moireFlag = moireScore > 1.15 && textureVariance < 80;
  const glareFlag = glareRatio > 0.38;
  const edgeFlag = screenEdgeScore > 0.1;
  const flatTextureFlag = textureVariance < 4;
  const artifactScore =
    (moireFlag ? 1 : 0) + (glareFlag ? 1 : 0) + (edgeFlag ? 1 : 0) + (flatTextureFlag ? 1 : 0);
  const artifactFlag = artifactScore >= 2;

  return {
    gray,
    mean,
    variance,
    textureVariance,
    moireScore,
    moireFlag,
    glareRatio,
    glareFlag,
    screenEdgeScore,
    edgeFlag,
    flatTextureFlag,
    artifactScore,
    artifactFlag,
    frameDiff,
    frozen,
  };
}

export class LivenessSession {
  constructor({ autoRestart = false, passive = false } = {}) {
    this.autoRestart = autoRestart;
    this.passive = passive;
    this.passiveFrames = 0;
    this.spoofCount = 0;
    this.spoofUntil = 0;
    this.restartRequired = false;
    this.restartAt = 0;
    this.cleanFrames = 0;
    this.modelResult = null;
    this.modelFakeStreak = 0;
    this.lastAntiRef = null;
    this.prevGray = null;
    this.prevShape = null;
    this.motionWindow = [];
    this.frozenSince = 0;
    this.artifactSince = 0;
    this.baseYaw = null;
    this.baseNoseRel = null;
    this.parallaxRatios = [];
    this.lastReason = '';
    this._newChallenge();
  }

  _newChallenge() {
    this.challenge = this.passive ? [] : shuffledActions();
    this.stepIndex = 0;
    this.stepHold = 0;
    this.stepStart = Date.now();
    this.completed = Boolean(this.passive);
    this.lastGuide = '';
    this.prevShape = null;
    this.motionWindow = [];
    this.baseYaw = null;
    this.baseNoseRel = null;
    this.parallaxRatios = [];
    this.modelFakeStreak = 0;
    this.frozenSince = 0;
    this.artifactSince = 0;
  }

  startFresh() {
    this.spoofCount = 0;
    this.spoofUntil = 0;
    this.restartRequired = false;
    this.restartAt = 0;
    this.cleanFrames = 0;
    this.frozenSince = 0;
    this.artifactSince = 0;
    this.lastReason = '';
    this.passiveFrames = 0;
    this.modelFakeStreak = 0;
    this.lastAntiRef = null;
    this._newChallenge();
  }

  _stepInfo() {
    const total = this.challenge.length || 1;
    if (this.completed) {
      return {
        key: 'done',
        label: this.passive ? 'Pemeriksaan keaslian selesai' : 'Verifikasi liveness selesai',
        guide: '',
        index: total,
        total,
        progress: 1,
      };
    }
    const step = this.challenge[Math.min(this.stepIndex, total - 1)];
    const need = STEP_HOLD_FRAMES[step.key] || 2;
    return {
      key: step.key,
      label: step.label,
      guide: this.lastGuide || step.guide,
      index: this.stepIndex,
      total,
      progress: Math.min(1, this.stepHold / need),
    };
  }

  _blockedResult({ spoof = false, level = 'warn', reason = '', restartRequired = false } = {}) {
    return {
      ok: false,
      livenessOk: false,
      blocked: true,
      spoof,
      spoofLevel: level,
      reason,
      warning: SPOOF_WARNING_TEXT,
      challengeDone: false,
      step: this._stepInfo(),
      guide: SPOOF_WARNING_TEXT,
      consecutiveSpoof: this.spoofCount,
      restartRequired,
    };
  }

  _triggerSpoof(reason, now) {
    this.spoofCount += 1;
    this.spoofUntil = now + SPOOF_COOLDOWN_MS;
    this.cleanFrames = 0;
    this.lastReason = reason;
    const level = this.spoofCount >= MAX_CONSECUTIVE_SPOOF ? 'reset' : 'warn';
    this._newChallenge();
    if (level === 'reset') {
      this.restartRequired = true;
      this.restartAt = now;
    }
    return this._blockedResult({
      spoof: true,
      level,
      reason,
      restartRequired: this.restartRequired,
    });
  }

  evaluate({ detection, video, box, now = Date.now(), antiSpoof = null } = {}) {
    const total = this.challenge.length;
    if (this.restartRequired) {
      if (this.autoRestart && now - this.restartAt >= RESTART_BLOCK_MS) {
        const keep = this.spoofCount;
        this.startFresh();
        this.spoofCount = keep;
      }
      if (this.restartRequired) {
        return this._blockedResult({ level: 'reset', reason: this.lastReason, restartRequired: true });
      }
    }

    if (now < this.spoofUntil) {
      const level = this.spoofCount >= MAX_CONSECUTIVE_SPOOF ? 'reset' : 'warn';
      return this._blockedResult({ level, reason: this.lastReason, restartRequired: this.restartRequired });
    }

    const geometry = estimateFaceGeometry(detection);
    if (!geometry) {
      this.prevShape = null;
      return {
        ok: false,
        livenessOk: false,
        blocked: false,
        spoof: false,
        spoofLevel: 'none',
        reason: '',
        warning: '',
        challengeDone: false,
        step: this._stepInfo(),
        guide: 'Posisikan wajah di dalam bingkai',
        consecutiveSpoof: this.spoofCount,
        restartRequired: false,
      };
    }

    const artifacts = analyzeArtifacts(video, box, this.prevGray);
    if (artifacts) this.prevGray = artifacts.gray;

    if (
      antiSpoof &&
      typeof antiSpoof.real === 'number' &&
      antiSpoof !== this.lastAntiRef
    ) {
      this.lastAntiRef = antiSpoof;
      this.modelResult = { real: antiSpoof.real, at: now };
      this.modelFakeStreak = antiSpoof.real < MODEL_FAKE_MAX ? this.modelFakeStreak + 1 : 0;
    }
    const modelFresh = Boolean(this.modelResult && now - this.modelResult.at <= MODEL_FRESH_MS);
    const modelSpoof =
      modelFresh &&
      this.modelResult.real < MODEL_FAKE_MAX &&
      this.modelFakeStreak >= MODEL_FAKE_STREAK;
    // Terima wajah asli sejak ambang bawah agar skor di zona abu-abu tidak membuat scan macet.
    const modelLive = Boolean(
      modelFresh && !modelSpoof && this.modelResult.real >= MODEL_FAKE_MAX
    );

    let shapeMotion = 0;
    if (this.prevShape && this.prevShape.length === geometry.shape.length) {
      let sum = 0;
      for (let i = 0; i < geometry.shape.length; i += 1) {
        sum += Math.hypot(
          geometry.shape[i].x - this.prevShape[i].x,
          geometry.shape[i].y - this.prevShape[i].y
        );
      }
      shapeMotion = sum / geometry.shape.length;
    }
    this.prevShape = geometry.shape;
    this.motionWindow.push({ t: now, motion: shapeMotion });
    while (this.motionWindow.length && this.motionWindow[0].t < now - MOTION_WINDOW_MS) {
      this.motionWindow.shift();
    }

    if (artifacts) {
      if (artifacts.frozen) {
        if (!this.frozenSince) this.frozenSince = now;
      } else {
        this.frozenSince = 0;
      }
      if (artifacts.artifactFlag) {
        if (!this.artifactSince) this.artifactSince = now;
      } else {
        this.artifactSince = 0;
      }
    }
    const frozenSpoof =
      this.frozenSince > 0 && now - this.frozenSince >= FROZEN_HOLD_MS;
    const artifactSpoof =
      this.artifactSince > 0 && now - this.artifactSince >= ARTIFACT_HOLD_MS;

    const motionSpan = this.motionWindow.length > 1 ? now - this.motionWindow[0].t : 0;
    let avgMotion = 0;
    if (this.motionWindow.length) {
      avgMotion = this.motionWindow.reduce((s, f) => s + f.motion, 0) / this.motionWindow.length;
    }
    const staticSpoof = !this.passive && motionSpan >= 1100 && avgMotion < MIN_SHAPE_MOTION;

    // Parallax hidung vs kontur rahang: bidang 2D datar menjaga rasio posisi
    // hidung relatif kontur konstan saat menoleh; wajah asli bergeser karena hidung menonjol.
    if (this.baseYaw === null || Math.abs(geometry.yaw) < Math.abs(this.baseYaw)) {
      this.baseYaw = geometry.yaw;
      this.baseNoseRel = geometry.noseRel;
    }
    if (
      this.baseYaw !== null &&
      Math.abs(geometry.yaw) >= 0.16 &&
      Math.abs(geometry.yaw - this.baseYaw) >= PARALLAX_MIN_EXCURSION
    ) {
      const ratio =
        Math.abs(geometry.noseRel - this.baseNoseRel) / Math.abs(geometry.yaw - this.baseYaw);
      this.parallaxRatios.push(ratio);
      if (this.parallaxRatios.length > 24) this.parallaxRatios.shift();
    }
    const parallaxFlat =
      this.parallaxRatios.length >= PARALLAX_MIN_SAMPLES &&
      median(this.parallaxRatios) < PARALLAX_MIN;

    let spoofReason = '';
    if (frozenSpoof) spoofReason = 'frozen';
    else if (modelSpoof) spoofReason = 'model';
    else if (artifactSpoof) spoofReason = 'artifact';
    else if (!this.passive && parallaxFlat) spoofReason = 'flat';
    else if (staticSpoof) spoofReason = 'static';

    if (spoofReason) {
      return this._triggerSpoof(spoofReason, now);
    }

    this.cleanFrames += 1;
    if (this.cleanFrames >= 10 && this.spoofCount > 0) {
      this.spoofCount = 0;
      this.cleanFrames = 0;
    }

    if (!this.passive && !this.completed) {
      const step = this.challenge[Math.min(this.stepIndex, total - 1)];
      const match = checkActionMatch(geometry, step.key);
      this.lastGuide = match.guide || step.guide;
      if (match.ok) {
        this.stepHold += 1;
        const need = STEP_HOLD_FRAMES[step.key] || 2;
        if (this.stepHold >= need) {
          this.stepIndex += 1;
          this.stepHold = 0;
          this.stepStart = now;
          if (this.stepIndex >= total) {
            this.completed = true;
            this.lastGuide = '';
          }
        }
      } else {
        this.stepHold = Math.max(0, this.stepHold - 1);
      }
      if (!this.completed && now - this.stepStart > STEP_TIMEOUT_MS) {
        this.stepStart = now;
        this.stepHold = 0;
      }
    }

    if (this.passive) this.passiveFrames += 1;
    const step = this._stepInfo();
    const livenessOk =
      this.completed &&
      now >= this.spoofUntil &&
      modelLive &&
      (!this.passive || this.passiveFrames >= 1);
    return {
      ok: livenessOk,
      livenessOk,
      blocked: false,
      spoof: false,
      spoofLevel: 'none',
      reason: '',
      warning: '',
      challengeDone: this.completed,
      step,
      guide: this.completed ? '' : step.guide || step.label,
      consecutiveSpoof: this.spoofCount,
      restartRequired: false,
      debug: {
        yaw: geometry.yaw,
        pitch: geometry.pitch,
        roll: geometry.roll,
        ear: geometry.earAvg,
        mouth: geometry.mouthOpen,
        motion: avgMotion,
        parallax: this.parallaxRatios.length ? median(this.parallaxRatios) : null,
        artifacts,
      },
    };
  }
}
