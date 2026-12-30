// Kebijakan pemindaian mobile yang murni agar mudah diuji.
// Catatan: heuristik presentasi di bawah BUKAN model PAD tersertifikasi.

export const SCAN_COOLDOWN_MIN_SEC = 1;
export const SCAN_COOLDOWN_MAX_SEC = 10;
export const SCAN_COOLDOWN_DEFAULT_SEC = 3;
export const PRESENTATION_ANALYSIS_MS = 2000;
export const PRESENTATION_JUMP_MAX = 3;
export const PRESENTATION_BOX_JUMP_MAX = 3;
export const SCAN_DETECT_TIMEOUT_MS = 4000;
export const PAD_INFERENCE_TIMEOUT_MS = 1800;

export function normalizeCooldownSec(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return SCAN_COOLDOWN_DEFAULT_SEC;
  return Math.min(SCAN_COOLDOWN_MAX_SEC, Math.max(SCAN_COOLDOWN_MIN_SEC, Math.round(n)));
}

/**
 * 'analyzing'  -> masih dalam jendela pengamatan 2 detik, belum boleh match
 * 'suspicious' -> lompatan descriptor/ukuran wajah berulang (kemungkinan objek digerakkan)
 * 'ready'      -> lanjut ke pencocokan identitas
 */
export function presentationVerdict({ analysisElapsedMs, descriptorJumps = 0, boxJumps = 0 }) {
  if (!Number.isFinite(analysisElapsedMs) || analysisElapsedMs < PRESENTATION_ANALYSIS_MS) return 'analyzing';
  if (descriptorJumps >= PRESENTATION_JUMP_MAX || boxJumps >= PRESENTATION_BOX_JUMP_MAX) return 'suspicious';
  return 'ready';
}

export function boxAreaJump(previousArea, currentArea) {
  const prev = Number(previousArea);
  const cur = Number(currentArea);
  if (!Number.isFinite(prev) || !Number.isFinite(cur) || prev <= 0 || cur <= 0) return false;
  const ratio = cur / prev;
  return ratio > 1.8 || ratio < 0.55;
}

// ---------------------------------------------------------------------------
// Jendela scan wajah: minimal 3 detik, maksimal 4 detik.
// Semua hasil akhir (sukses/spoof/gagal) baru diputuskan setelah SCAN_MIN_MS
// sejak wajah terdeteksi dan tidak pernah melewati SCAN_MAX_MS.
// ---------------------------------------------------------------------------
export const SCAN_MIN_MS = 3000;
export const SCAN_MAX_MS = 4000;
// Batas fase observasi PAD; sisanya untuk pencocokan identitas.
export const PAD_MAX_OBSERVATION_MS = 2000;
export const PAD_MIN_OBSERVATIONS_AT_TIMEOUT = 2;
// Ambang keputusan akhir: real cukup >=0.55 (buang outlier bawah + median),
// fake <=0.35 memakai rata-rata penuh. Band inconclusive dibuat sempit agar
// wajah asli tidak sering ditolak.
export const PAD_REAL_MEAN_MIN = 0.46;
export const PAD_REAL_FLOOR_MEAN = 0.40;
export const PAD_REAL_MEDIAN_MIN = 0.28;
export const PAD_SPOOF_MEAN_MAX = 0.35;
export const PAD_SPOOF_MEDIAN_MAX = 0.28;
export const PAD_WIDE_REAL_MEDIAN_MIN = 0.35;
export const PAD_WIDE_SPOOF_MEDIAN_MAX = 0.25;
export const PAD_MAX_WAIT_MS = 6000;
// Ambang pewarnaan box live per observasi (hijau >=0.5, merah <0.5).
export const PAD_DECISION_THRESHOLD = 0.5;
export const PAD_COLOR_REAL = '#00e676';
export const PAD_COLOR_FAKE = '#ff1744';
export const PAD_COLOR_NEUTRAL = '#ffb300';

/** State live box dari satu observasi PAD: hijau (real) atau merah (fake). */
export function padLiveState(probability) {
  const p = Number(probability);
  if (!Number.isFinite(p) || p < 0 || p > 1) return null;
  return p >= PAD_DECISION_THRESHOLD ? 'real' : 'spoof';
}

/** Warna bounding box: real hijau, fake merah, belum ada hasil netral. */
export function padBoxColor(state) {
  if (state === 'real') return PAD_COLOR_REAL;
  if (state === 'spoof') return PAD_COLOR_FAKE;
  return PAD_COLOR_NEUTRAL;
}

/** True bila hasil terminal sudah boleh diputuskan (min 3 detik tercapai). */
export function scanMinElapsed(elapsedMs) {
  const elapsed = Number.isFinite(elapsedMs) ? elapsedMs : 0;
  return elapsed >= SCAN_MIN_MS;
}

/** True bila jendela scan sudah mencapai batas maksimal 4 detik. */
export function scanMaxElapsed(elapsedMs) {
  const elapsed = Number.isFinite(elapsedMs) ? elapsedMs : 0;
  return elapsed >= SCAN_MAX_MS;
}

/** Progres ring berbasis waktu: penuh (99%) tepat di SCAN_MIN_MS. */
export function scanTimeProgress(elapsedMs) {
  const elapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  const ratio = Math.min(1, elapsed / SCAN_MIN_MS);
  return Math.min(99, Math.round(ratio * 100));
}

// ---------------------------------------------------------------------------
// Kurva progres ring scan
// ---------------------------------------------------------------------------
// Progres sengaja tidak linear: setelah wajah terdeteksi ring bergerak cepat,
// lalu melambat di ekor selama pemeriksaan keaslian wajah (PAD) berjalan.
// Dengan begitu pengguna melihat respons instan tanpa progress bar "macet".
export const SCAN_PROGRESS_PAD_START = 8;
export const SCAN_PROGRESS_PAD_END = 55;
export const SCAN_PROGRESS_RECOGNIZE_START = 60;
export const SCAN_PROGRESS_RECOGNIZE_MAX = 99;

// Posisi wajah harus berada penuh di dalam bingkai lingkaran scan sebelum
// animasi loading 360° dan proses verifikasi dimulai/dilanjutkan.
export const SCAN_FRAME_FACE_RADIUS_RATIO = 0.46;
export function isFaceFullyInsideScanFrame(box, frameWidth, frameHeight) {
  if (!box) return false;
  const width = Number(frameWidth);
  const height = Number(frameHeight);
  const x = Number(box.x);
  const y = Number(box.y);
  const w = Number(box.width);
  const h = Number(box.height);
  if (![width, height, x, y, w, h].every((value) => Number.isFinite(value))) return false;
  if (width <= 0 || height <= 0 || w <= 0 || h <= 0) return false;
  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.min(width, height) * SCAN_FRAME_FACE_RADIUS_RATIO;
  const corners = [
    [x, y],
    [x + w, y],
    [x, y + h],
    [x + w, y + h],
  ];
  return corners.every(([px, py]) => Math.hypot(px - cx, py - cy) <= radius);
}

/** Ease-out kubik: cepat di awal, halus dan lambat di akhir (0..1). */
export function scanProgressEase(t) {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0));
  return 1 - (1 - clamped) ** 3;
}

/** Progres selama observasi PAD, hanya dipakai saat wajah benar-benar terdeteksi. */
export function padStageProgress(elapsedMs, maxMs = PAD_MAX_OBSERVATION_MS) {
  const span = Number.isFinite(maxMs) && maxMs > 0 ? maxMs : PAD_MAX_OBSERVATION_MS;
  const elapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  const eased = scanProgressEase(elapsed / span);
  return Math.round(
    SCAN_PROGRESS_PAD_START + (SCAN_PROGRESS_PAD_END - SCAN_PROGRESS_PAD_START) * eased,
  );
}

/** Progres saat descriptor dikumpulkan dan identitas dicocokkan. */
export function recognizeStageProgress(sampleRatio, stableRatio) {
  const sample = Math.min(1, Math.max(0, Number.isFinite(sampleRatio) ? sampleRatio : 0));
  const stable = Math.min(1, Math.max(0, Number.isFinite(stableRatio) ? stableRatio : 0));
  const eased = scanProgressEase(sample * 0.5 + stable * 0.5);
  return Math.min(
    SCAN_PROGRESS_RECOGNIZE_MAX,
    Math.round(
      SCAN_PROGRESS_RECOGNIZE_START +
        (SCAN_PROGRESS_RECOGNIZE_MAX - SCAN_PROGRESS_RECOGNIZE_START) * eased,
    ),
  );
}

/**
 * Menentukan langkah berikutnya untuk jendela observasi PAD.
 * `observations` berisi probabilitas "wajah asli" yang valid (0..1).
 * - collect: masih boleh menambah frame
 * - decide: verdict 'real' | 'spoof'
 * - inconclusive: tidak ada keputusan yang dapat dipercaya -> tampilkan retry/error,
 *   JANGAN menganggap real atau spoof.
 * Keputusan selalu diambil setelah seluruh jendela observasi selesai (2 detik).
 * Untuk verdict real, satu observasi terendah dibuang bila ada >=3 observasi agar
 * kedipan/gerakan sesaat tidak menggagalkan wajah asli; verdict spoof tetap memakai
 * rata-rata semua observasi.
 */
export function padWindowDecision({ elapsedMs, observations = [], errors = 0, maxMs = PAD_MAX_OBSERVATION_MS, wideObservations = [] }) {
  const valid = (Array.isArray(observations) ? observations : []).filter((v) => Number.isFinite(v) && v >= 0 && v <= 1);
  const errorCount = Number.isFinite(Number(errors)) ? Math.max(0, Math.floor(Number(errors))) : 0;
  const elapsed = Number.isFinite(elapsedMs) ? elapsedMs : 0;
  if (elapsed < maxMs) return { action: 'collect', count: valid.length, errors: errorCount };
  if (valid.length < PAD_MIN_OBSERVATIONS_AT_TIMEOUT) {
    // Inference failures are a separate outcome from inconclusive valid frames
    // and must never be converted into a spoof or real classification.
    if (errorCount > 0) {
      return { action: 'error', reason: 'pad_inference_error', count: valid.length, errors: errorCount };
    }
    return { action: 'inconclusive', reason: 'insufficient_observations', count: valid.length };
  }
  const sorted = [...valid].sort((a, b) => a - b);
  const count = sorted.length;
  const mean = sorted.reduce((a, b) => a + b, 0) / count;
  const median = medianOf(sorted);
  // Skor real tahan outlier: untuk >=3 observasi buang nilai terendah lalu
  // ambil nilai lebih tinggi antara rata-rata terpangkas dan median.
  const realScore = count < 3
    ? (sorted[0] >= 0.5 ? mean : 0)
    : Math.max(sorted.slice(1).reduce((a, b) => a + b, 0) / (count - 1), median);
  const wideValid = (Array.isArray(wideObservations) ? wideObservations : [])
    .filter((v) => Number.isFinite(v) && v >= 0 && v <= 1)
    .sort((a, b) => a - b);
  const wideMedian = wideValid.length ? medianOf(wideValid) : null;
  if (wideMedian != null && wideMedian <= PAD_WIDE_SPOOF_MEDIAN_MAX) {
    return { action: 'decide', verdict: 'spoof', reason: 'wide_scale_spoof', mean, wideMedian };
  }
  if (
    realScore >= PAD_REAL_MEAN_MIN &&
    mean >= PAD_REAL_FLOOR_MEAN &&
    median >= PAD_REAL_MEDIAN_MIN &&
    (wideMedian == null || wideMedian >= PAD_WIDE_REAL_MEDIAN_MIN)
  ) {
    return { action: 'decide', verdict: 'real', reason: 'mean_real', mean: realScore };
  }
  if (mean <= PAD_SPOOF_MEAN_MAX && median <= PAD_SPOOF_MEDIAN_MAX) {
    return { action: 'decide', verdict: 'spoof', reason: 'mean_spoof', mean };
  }
  return { action: 'inconclusive', reason: 'ambiguous_pad_score', mean, count };
}

function medianOf(sorted) {
  const count = sorted.length;
  return count % 2 === 1 ? sorted[Math.floor(count / 2)] : (sorted[count / 2 - 1] + sorted[count / 2]) / 2;
}

// ---------------------------------------------------------------------------
// Notifikasi hasil scan (dipisah per kategori)
// ---------------------------------------------------------------------------
export const UNKNOWN_NOTIFICATION_TEXT = 'Wajah tidak dikenal.';
export const SPOOF_NOTIFICATION_TEXT = 'Absen dilarang menggunakan\nfoto/video';

/**
 * Label debug di atas hitbox. Probabilitas ditampilkan apa adanya dari model:
 * state real -> persen real, state spoof -> persen fake (1 - pReal).
 */
export function padDebugLabel({ state = null, realProbability = null } = {}) {
  const p = realProbability === null || realProbability === undefined ? NaN : Number(realProbability);
  const pct = Number.isFinite(p) && p >= 0 && p <= 1 ? Math.round(p * 100) : null;
  if (state === 'real') return pct === null ? 'REAL' : `REAL ${pct}%`;
  if (state === 'spoof') return pct === null ? 'FAKE' : `FAKE ${100 - pct}%`;
  if (state === 'error') return 'PAD ERROR';
  if (pct === null) return 'FACE';
  return `ANALYZING ${pct}%`;
}

export const SCAN_TERMINAL_OUTCOMES = [
  'matched',
  'unknown',
  'spoof',
  'ambiguous',
  'pad_inconclusive',
  'pad_error',
  'inference_timeout',
  'camera_error',
  'processing',
];

export function notificationFor(kind) {  switch (kind) {
    case 'unknown':
      return { title: UNKNOWN_NOTIFICATION_TEXT, subtitle: '' };
    case 'spoof':
      return { title: SPOOF_NOTIFICATION_TEXT, subtitle: '' };
    case 'ambiguous':
      return { title: 'Wajah belum jelas', subtitle: 'Posisikan wajah lagi.' };
    case 'pad_inconclusive':
      return { title: 'Keaslian wajah belum dapat dipastikan', subtitle: 'Coba lagi dengan pencahayaan cukup.' };
    case 'pad_error':
      return { title: 'Pemeriksaan keaslian wajah gagal', subtitle: 'Coba lagi.' };
    case 'inference_timeout':
      return { title: 'Pemindaian waktu habis', subtitle: 'Coba lagi.' };
    case 'camera':
      return { title: 'Kamera bermasalah', subtitle: 'Periksa izin kamera lalu coba lagi.' };
    case 'processing':
      return { title: 'Pemindaian gagal', subtitle: 'Coba lagi.' };
    default:
      return { title: 'Pemindaian selesai', subtitle: '' };
  }
}

/**
 * Anti-spam: streak kategori yang sama hanya memunculkan toast sekali.
 * State disimpan sebagai {kind, streak}.
 */
export function nextNotificationState(previous, kind) {
  const prev = previous && typeof previous === 'object' ? previous : { kind: null, streak: 0 };
  if (!kind) return { state: { kind: null, streak: 0 }, notify: false };
  if (prev.kind === kind) return { state: { kind, streak: (prev.streak || 0) + 1 }, notify: false };
  return { state: { kind, streak: 1 }, notify: true };
}

// ---------------------------------------------------------------------------
// Attempt gating: hasil inference terlambat dari attempt lama harus diabaikan.
// ---------------------------------------------------------------------------
export function nextAttemptId(current) {
  const n = Number(current);
  return (Number.isFinite(n) ? n : 0) + 1;
}

export function isLateResult(attemptId, currentAttemptId) {
  return attemptId !== currentAttemptId;
}

export function withTimeout(promise, ms, code = 'INFERENCE_TIMEOUT') {
  return new Promise((resolve, reject) => {
    let settled = false;
    const waitMs = Number.isFinite(ms) ? Math.max(1, Math.round(ms)) : 1;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const err = new Error(code);
      err.code = code;
      reject(err);
    }, waitMs);
    Promise.resolve(promise).then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Tracks one scan attempt id + settled flag. Every terminal outcome calls
 * settle(), incrementing the id so late PAD/detection results from the old
 * attempt are rejected by isActive(). startNew() always restores recoverability.
 */
export class ScanAttemptGate {
  constructor() {
    this.attemptId = 0;
    this.settled = false;
  }

  startNew() {
    this.attemptId = nextAttemptId(this.attemptId);
    this.settled = false;
    return this.attemptId;
  }

  current() {
    return this.attemptId;
  }

  isActive(attemptId) {
    return !this.settled && !isLateResult(attemptId, this.attemptId);
  }

  isSettled() {
    return this.settled;
  }

  settle(attemptId) {
    if (attemptId !== undefined && isLateResult(attemptId, this.attemptId)) return false;
    if (this.settled) return false;
    this.settled = true;
    this.attemptId = nextAttemptId(this.attemptId);
    return true;
  }
}

/**
 * Bounded PAD observation session. Rejects late results from previous
 * attempts, never runs past maxMs, and keeps inference errors separate.
 */
export class PadObservationSession {
  constructor({ maxMs = PAD_MAX_OBSERVATION_MS } = {}) {
    this.maxMs = Number.isFinite(maxMs) && maxMs > 0 ? maxMs : PAD_MAX_OBSERVATION_MS;
    this.activeAttemptId = null;
    this.startMs = 0;
    this.observations = [];
    this.errors = 0;
  }

  start(attemptId, nowMs) {
    if (this.activeAttemptId !== attemptId || !this.startMs) {
      this.activeAttemptId = attemptId;
      this.startMs = nowMs;
      this.observations = [];
      this.errors = 0;
    }
    return this;
  }

  reset(attemptId = null) {
    this.activeAttemptId = attemptId;
    this.startMs = 0;
    this.observations = [];
    this.errors = 0;
  }

  recordResult(attemptId, probability) {
    if (this.activeAttemptId !== attemptId) return false;
    const value = Number(probability);
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      this.errors += 1;
      return false;
    }
    this.observations.push(value);
    return true;
  }

  recordError(attemptId) {
    if (this.activeAttemptId !== attemptId) return false;
    this.errors += 1;
    return true;
  }

  elapsed(nowMs) {
    if (!this.startMs) return 0;
    return Math.max(0, nowMs - this.startMs);
  }

  remainingMs(nowMs) {
    if (!this.startMs) return this.maxMs;
    return Math.max(0, this.maxMs - this.elapsed(nowMs));
  }

  evaluate(nowMs) {
    return padWindowDecision({
      elapsedMs: this.elapsed(nowMs),
      observations: this.observations,
      errors: this.errors,
      maxMs: this.maxMs,
    });
  }
}

// Format jam dari timestamp absensi sebagai HH.MM (WIB), sama seperti
// stempel foto bukti. Kosong bila timestamp tidak valid.
export function formatAttendanceClock(timestamp) {
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Jakarta',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const get = (type) => parts.find((p) => p.type === type)?.value || '00';
    return `${get('hour')}.${get('minute')}`;
  } catch {
    return `${String(date.getHours()).padStart(2, '0')}.${String(date.getMinutes()).padStart(2, '0')}`;
  }
}

// Format jam ringkas HH:MM (WIB) untuk status/toast scan modern.
export function formatAttendanceClockShort(timestamp) {
  const clock = formatAttendanceClock(timestamp);
  return clock ? clock.replace('.', ':') : '';
}

/**
 * Keputusan tipe absen berdasarkan tombol yang ditekan pengguna.
 * Tipe TIDAK pernah dibalik otomatis: Absen Masuk yang ditekan saat sudah
 * ada absen pagi hari ini ditolak dengan pesan nama + jam absen pagi,
 * bukan diam-diam dicatat sebagai absen pulang. Sebaliknya untuk pulang.
 * state berbentuk getDailyState() dari store.js (inRec/outRec terakhir).
 * @param {{ requestedType?: string, state?: { inRec?: { timestamp?: string } | null, outRec?: { timestamp?: string } | null } | null, name?: string }} input
 * @returns {{ ok: boolean, type?: string, kind?: string, title?: string, subtitle?: string }}
 */
export function attendanceRequestDecision({ requestedType, state, name = '' } = {}) {
  const type = requestedType === 'out' ? 'out' : 'in';
  if (!state) return { ok: true, type };
  const inTs = state.inRec?.timestamp || '';
  const outTs = state.outRec?.timestamp || '';
  if (type === 'in') {
    const alreadyIn = Boolean(state.inRec) && (!state.outRec || String(inTs) >= String(outTs));
    if (alreadyIn) {
      const jam = formatAttendanceClockShort(inTs);
      return {
        ok: false,
        kind: 'already_in',
        title: jam ? `Sudah Absen Pagi • ${jam}` : 'Sudah Absen Pagi',
        toastTitle: 'Sudah absen pagi',
        subtitle: 'Tercatat hari ini.',
      };
    }
    return { ok: true, type };
  }
  const alreadyOut = Boolean(state.outRec) && (!state.inRec || String(outTs) > String(inTs));
  if (alreadyOut) {
    const jam = formatAttendanceClockShort(outTs);
    return {
      ok: false,
      kind: 'already_out',
      title: jam ? `Sudah Absen Pulang • ${jam}` : 'Sudah Absen Pulang',
      toastTitle: 'Sudah absen pulang',
      subtitle: 'Tercatat hari ini.',
    };
  }
  if (!state.inRec) {
    return {
      ok: false,
      kind: 'not_checked_in',
      title: 'Belum Absen Pagi',
      toastTitle: 'Belum absen pagi',
      subtitle: 'Silakan absen masuk dulu.',
    };
  }
  return { ok: true, type };
}
