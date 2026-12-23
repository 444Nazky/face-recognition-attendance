import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { decodeImageDataUrl } from './antispoof.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const VLM_MODEL_ID = process.env.LOCAL_AI_VLM_MODEL_ID || 'HuggingFaceTB/SmolVLM-500M-Instruct';
export const VLM_CACHE_DIR = process.env.LOCAL_AI_VLM_CACHE_DIR
  || path.join(__dirname, '..', '..', 'data', 'models', 'local-ai', 'vlm');
export const VLM_RUNTIME_DIR = process.env.LOCAL_AI_VLM_RUNTIME_DIR
  || path.join(__dirname, '..', '..', 'data', 'models', 'local-ai', 'vlm-runtime');
export const VLM_DTYPE = process.env.LOCAL_AI_VLM_DTYPE || 'q4';
const VLM_WORKER_PATH = path.join(__dirname, 'localAiVlmWorker.mjs');
const VLM_TIMEOUT_MS = Math.max(30000, Number(process.env.LOCAL_AI_VLM_TIMEOUT_MS || 240000) || 240000);

const require = createRequire(import.meta.url);
let entryCache;
let pipePromise = null;

// Runtime VLM opsional dipasang terpisah di data volume (tidak dibundel ke image
// produksi) agar aplikasi utama tetap ringan. Cari package di direktori runtime
// atau node_modules repo.
function resolveTransformersEntry() {
  if (entryCache !== undefined) return entryCache;
  const searchPaths = [VLM_RUNTIME_DIR, path.join(__dirname, '..', '..')];
  for (const base of searchPaths) {
    const direct = [
      path.join(base, 'node_modules', '@huggingface', 'transformers', 'dist', 'transformers.node.mjs'),
      path.join(base, '@huggingface', 'transformers', 'dist', 'transformers.node.mjs'),
    ];
    for (const candidate of direct) {
      if (fs.existsSync(candidate)) { entryCache = candidate; return entryCache; }
    }
    try {
      const resolved = require.resolve('@huggingface/transformers', { paths: [base] });
      const mjs = resolved.replace(/\.cjs$/, '.mjs');
      if (fs.existsSync(mjs)) { entryCache = mjs; return entryCache; }
      if (fs.existsSync(resolved)) { entryCache = resolved; return entryCache; }
    } catch { /* coba lokasi berikutnya */ }
  }
  entryCache = null;
  return entryCache;
}

function packageAvailable() {
  return Boolean(resolveTransformersEntry());
}

function modelFilesPresent() {
  const dir = path.join(VLM_CACHE_DIR, ...VLM_MODEL_ID.split('/'));
  const config = path.join(dir, 'config.json');
  const required = ['vision_encoder_q4.onnx', 'decoder_model_merged_q4.onnx', 'embed_tokens_q4.onnx'];
  if (!fs.existsSync(config)) return false;
  return required.every((name) => fs.existsSync(path.join(dir, 'onnx', name)));
}

export function getVlmStatus() {
  const pkg = packageAvailable();
  const files = modelFilesPresent();
  const enabled = process.env.LOCAL_AI_VLM_ENABLED !== '0';
  let reason = '';
  if (!enabled) reason = 'VLM dinonaktifkan via LOCAL_AI_VLM_ENABLED=0';
  else if (!pkg) reason = 'Runtime @huggingface/transformers belum terpasang';
  else if (!files) reason = 'Model SmolVLM lokal belum terpasang';
  return {
    enabled,
    available: enabled && pkg && files,
    modelId: VLM_MODEL_ID,
    dtype: VLM_DTYPE,
    mode: 'on_demand_secondary_review',
    reason,
  };
}

export function parseVlmAnswer(text) {
  const clean = String(text || '').trim();
  const start = clean.indexOf('{');
  const end = clean.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(clean.slice(start, end + 1));
      const allowed = ['live', 'screen', 'print', 'manipulated', 'unknown'];
      const verdict = allowed.includes(String(parsed.verdict || '').toLowerCase()) ? String(parsed.verdict).toLowerCase() : 'unknown';
      const confidence = Number.isFinite(Number(parsed.confidence))
        ? Math.max(0, Math.min(100, Math.round(Number(parsed.confidence))))
        : null;
      return { verdict, confidence, reason: String(parsed.reason || '').slice(0, 300) };
    } catch { /* jawaban tidak JSON valid; simpan teks mentah */ }
  }
  const lower = clean.toLowerCase();
  if (/(smartphone|phone) screen|screen displaying|photo of a screen/.test(lower)) {
    return { verdict: 'screen', confidence: null, reason: clean.slice(0, 300), heuristic: true };
  }
  if (/\bprinted\b|printout|\bpaper copy\b/.test(lower)) {
    return { verdict: 'print', confidence: null, reason: clean.slice(0, 300), heuristic: true };
  }
  return { verdict: 'unknown', confidence: null, reason: clean.slice(0, 300) };
}

/**
 * Pemeriksa tambahan (on-demand) memakai SmolVLM-500M-Instruct lokal.
 * Dijalankan di proses child terpisah agar onnxruntime VLM tidak bentrok
 * dengan onnxruntime aplikasi dan memori model langsung dilepas setelah selesai.
 * Sengaja tidak dipanggil otomatis untuk semua foto karena benchmark CPU
 * menunjukkan latency puluhan detik per foto. Tidak mengubah data absensi.
 */
export async function runVlmAnalysis(photo) {
  const started = performance.now();
  const status = getVlmStatus();
  if (!status.available) {
    return { status: 'unavailable', error: status.reason, modelId: VLM_MODEL_ID, latencyMs: 0 };
  }
  const entry = resolveTransformersEntry();
  let image;
  try {
    image = decodeImageDataUrl(photo);
  } catch (err) {
    return { status: 'error', modelId: VLM_MODEL_ID, error: String(err?.message || err).slice(0, 300), latencyMs: Math.round(performance.now() - started) };
  }
  const payload = JSON.stringify({ width: image.width, height: image.height, data: Buffer.from(image.data).toString('base64') });
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [VLM_WORKER_PATH], {
      env: {
        ...process.env,
        LOCAL_AI_VLM_ENTRY: entry,
        LOCAL_AI_VLM_CACHE_DIR: VLM_CACHE_DIR,
        LOCAL_AI_VLM_MODEL_ID: VLM_MODEL_ID,
        LOCAL_AI_VLM_DTYPE: VLM_DTYPE,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ...result,
        modelId: VLM_MODEL_ID,
        dtype: VLM_DTYPE,
        latencyMs: Math.round(performance.now() - started),
        evaluationOnly: true,
      });
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({ status: 'error', error: `VLM timeout setelah ${Math.round(VLM_TIMEOUT_MS / 1000)} detik` });
    }, VLM_TIMEOUT_MS);
    child.on('error', (err) => finish({ status: 'error', error: String(err?.message || err).slice(0, 300) }));
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('close', (code) => {
      if (settled) return;
      const marker = '__VLM_RESULT__';
      const line = stdout.split('\n').reverse().find((l) => l.startsWith(marker));
      if (!line) {
        finish({ status: 'error', error: (stderr || stdout || `Worker VLM keluar dengan kode ${code}`).slice(0, 300) });
        return;
      }
      try {
        finish(JSON.parse(line.slice(marker.length)));
      } catch (err) {
        finish({ status: 'error', error: String(err?.message || err).slice(0, 300) });
      }
    });
    child.stdin.end(payload);
  });
}
