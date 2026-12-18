// Kebijakan pemindaian mobile yang murni agar mudah diuji.
// Catatan: heuristik presentasi di bawah BUKAN model PAD tersertifikasi.

export const SCAN_COOLDOWN_MIN_SEC = 1;
export const SCAN_COOLDOWN_MAX_SEC = 10;
export const SCAN_COOLDOWN_DEFAULT_SEC = 3;
export const PRESENTATION_ANALYSIS_MS = 2000;
export const PRESENTATION_JUMP_MAX = 3;
export const PRESENTATION_BOX_JUMP_MAX = 3;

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
// PAD observation window (passive anti-spoofing)
// ---------------------------------------------------------------------------
export const PAD_MAX_OBSERVATION_MS = 2000;
export const PAD_MIN_OBSERVATIONS = 3;
export const PAD_MIN_OBSERVATIONS_AT_TIMEOUT = 2;
export const PAD_CONFIDENT_REAL = 0.7;
export const PAD_CONFIDENT_SPOOF = 0.3;
export const PAD_DECISION_THRESHOLD = 0.5;
export const PAD_INCONCLUSIVE_BAND = 0.1;

/**
 * Menentukan langkah berikutnya untuk jendela observasi PAD.
 * `observations` berisi probabilitas "wajah asli" yang valid (0..1).
 * - collect: masih boleh menambah frame
 * - decide: verdict 'real' | 'spoof'
 * - inconclusive: tidak ada keputusan yang dapat dipercaya -> tampilkan retry/error,
 *   JANGAN menganggap real atau spoof.
 * 2 detik adalah batas atas, bukan waktu tunggu wajib: keputusan dini hanya
 * diambil bila semua observasi sepakat dengan keyakinan tinggi.
 */
export function padWindowDecision({ elapsedMs, observations = [], maxMs = PAD_MAX_OBSERVATION_MS }) {
  const valid = (Array.isArray(observations) ? observations : []).filter((v) => Number.isFinite(v) && v >= 0 && v <= 1);
  if (valid.length >= PAD_MIN_OBSERVATIONS) {
    if (valid.every((v) => v >= PAD_CONFIDENT_REAL)) return { action: 'decide', verdict: 'real', reason: 'confident_real' };
    if (valid.every((v) => v <= PAD_CONFIDENT_SPOOF)) return { action: 'decide', verdict: 'spoof', reason: 'confident_spoof' };
  }
  const elapsed = Number.isFinite(elapsedMs) ? elapsedMs : 0;
  if (elapsed < maxMs) return { action: 'collect', count: valid.length };
  if (valid.length < PAD_MIN_OBSERVATIONS_AT_TIMEOUT) {
    return { action: 'inconclusive', reason: 'insufficient_observations', count: valid.length };
  }
  const mean = valid.reduce((a, b) => a + b, 0) / valid.length;
  if (mean >= PAD_DECISION_THRESHOLD + PAD_INCONCLUSIVE_BAND) return { action: 'decide', verdict: 'real', reason: 'mean_real', mean };
  if (mean <= PAD_DECISION_THRESHOLD - PAD_INCONCLUSIVE_BAND) return { action: 'decide', verdict: 'spoof', reason: 'mean_spoof', mean };
  return { action: 'inconclusive', reason: 'ambiguous_pad_score', mean, count: valid.length };
}

// ---------------------------------------------------------------------------
// Notifikasi hasil scan (dipisah per kategori)
// ---------------------------------------------------------------------------
export const SPOOF_NOTIFICATION_TEXT = 'absen jgn pake foto woi';

export function notificationFor(kind) {
  switch (kind) {
    case 'unknown':
      return { title: 'Wajah tidak dikenal', subtitle: 'Silakan coba lagi.' };
    case 'spoof':
      return { title: SPOOF_NOTIFICATION_TEXT, subtitle: 'Wajah asli diperlukan.' };
    case 'ambiguous':
      return { title: 'Wajah belum jelas', subtitle: 'Posisikan wajah lagi.' };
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
