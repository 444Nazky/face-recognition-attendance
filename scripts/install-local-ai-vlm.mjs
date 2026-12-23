// Instalasi opsional runtime + model SmolVLM-500M-Instruct lokal (Q4 ONNX)
// ke data volume agar Local AI VLM dapat berjalan on-demand tanpa internet.
// Jalankan di server saat instalasi (butuh internet), lalu runtime bisa offline.
//
// Contoh: node scripts/install-local-ai-vlm.mjs
// Target default: data/models/local-ai/vlm dan data/models/local-ai/vlm-runtime
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const modelId = process.env.LOCAL_AI_VLM_MODEL_ID || 'HuggingFaceTB/SmolVLM-500M-Instruct';
const dataDir = process.env.ABSENSI_DATA_DIR || path.join(rootDir, 'data');
const vlmRoot = process.env.LOCAL_AI_VLM_CACHE_DIR || path.join(dataDir, 'models', 'local-ai', 'vlm');
const runtimeDir = process.env.LOCAL_AI_VLM_RUNTIME_DIR || path.join(dataDir, 'models', 'local-ai', 'vlm-runtime');
const base = `https://huggingface.co/${modelId}/resolve/main/`;
const wantedOnnx = new Set(['onnx/vision_encoder_q4.onnx', 'onnx/decoder_model_merged_q4.onnx', 'onnx/embed_tokens_q4.onnx']);

async function fetchRange(url, start, end, retries = 6) {
  for (let attempt = 0; attempt < retries; attempt += 1) {
    try {
      const res = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length === end - start + 1) return buf;
      throw new Error(`size ${buf.length}`);
    } catch (err) {
      if (attempt === retries - 1) throw err;
      await new Promise((r) => setTimeout(r, 1000 + attempt * 1000));
    }
  }
  throw new Error('unreachable');
}

async function downloadFile(relPath, size) {
  const dst = path.join(vlmRoot, ...modelId.split('/'), ...relPath.split('/'));
  if (fs.existsSync(dst) && fs.statSync(dst).size === size) {
    console.log('skip (sudah ada)', relPath);
    return;
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const url = base + relPath;
  console.log('download', relPath, `${(size / 1e6).toFixed(1)} MB`);
  const tmp = `${dst}.part`;
  const fd = fs.openSync(tmp, 'w');
  const fdRead = fs.openSync(tmp, 'r+');
  fs.ftruncateSync(fd, size);
  const chunk = 2 * 1024 * 1024;
  const ranges = [];
  for (let s = 0; s < size; s += chunk) ranges.push([s, Math.min(s + chunk - 1, size - 1)]);
  let next = 0;
  const workers = Array.from({ length: 8 }, async () => {
    while (next < ranges.length) {
      const [s, e] = ranges[next++];
      const buf = await fetchRange(url, s, e);
      fs.writeSync(fdRead, buf, 0, buf.length, s);
    }
  });
  await Promise.all(workers);
  fs.closeSync(fdRead); fs.closeSync(fd);
  if (fs.statSync(tmp).size !== size) throw new Error(`Ukuran ${relPath} tidak sesuai`);
  fs.renameSync(tmp, dst);
  const sha = crypto.createHash('sha256').update(fs.readFileSync(dst)).digest('hex');
  console.log('ok', relPath, 'sha256', sha.slice(0, 16));
}

async function main() {
  console.log(`Target model: ${path.join(vlmRoot, ...modelId.split('/'))}`);
  const treeRes = await fetch(`https://huggingface.co/api/models/${modelId}/tree/main?recursive=true`);
  if (!treeRes.ok) throw new Error(`Gagal membaca daftar file model: HTTP ${treeRes.status}`);
  const tree = await treeRes.json();
  const files = tree.filter((f) => f.type === 'file' && (
    !f.path.startsWith('onnx/') || wantedOnnx.has(f.path)
  ) && f.path !== 'model.safetensors');
  for (const f of files) await downloadFile(f.path, f.size);

  fs.mkdirSync(runtimeDir, { recursive: true });
  const pkgPath = path.join(runtimeDir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    fs.writeFileSync(pkgPath, JSON.stringify({ name: 'absensi-local-ai-vlm-runtime', private: true }, null, 2));
  }
  console.log('install runtime @huggingface/transformers@3.7.6 (butuh internet saat instalasi)...');
  const npm = spawnSync('npm', ['install', '--omit=dev', '--no-audit', '--no-fund', '@huggingface/transformers@3.7.6'], {
    cwd: runtimeDir, stdio: 'inherit',
  });
  if (npm.status !== 0) throw new Error('npm install runtime VLM gagal');
  console.log('SELESAI. Runtime VLM siap offline.');
  console.log(`Model : ${path.join(vlmRoot, ...modelId.split('/'))}`);
  console.log(`Runtime: ${runtimeDir}`);
}

main().catch((err) => { console.error('GAGAL:', err.message); process.exit(1); });
