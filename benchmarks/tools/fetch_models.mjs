#!/usr/bin/env node
// Download model artifacts listed in benchmarks/models/manifest.json and verify SHA-256.
// Usage: node benchmarks/tools/fetch_models.mjs [--manifest path] [--out dir]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
let manifestPath = path.join(root, 'benchmarks', 'models', 'manifest.json');
let outDir = path.join(root, 'benchmarks', 'models');
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--manifest') manifestPath = path.resolve(process.argv[++i]);
  else if (process.argv[i] === '--out') outDir = path.resolve(process.argv[++i]);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
fs.mkdirSync(outDir, { recursive: true });

function sha256(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}

// Fetch upstream artifacts AND upstream source .pth for derived ONNX artifacts.
const targets = manifest.artifacts.map((a) => {
  if (!a.derived_from) return a;
  const sourceFile = path.basename(new URL(a.source_url).pathname);
  return { file: sourceFile, source_url: a.source_url, size_bytes: a.source_size_bytes, sha256: a.source_sha256 };
});
let failed = 0;
for (const artifact of targets) {
  const dest = path.join(outDir, artifact.file);
  let ok = false;
  if (fs.existsSync(dest)) {
    const actual = await sha256(dest);
    ok = actual === artifact.sha256 && fs.statSync(dest).size === artifact.size_bytes;
    console.log(`${ok ? 'OK  ' : 'BAD '} cached ${artifact.file} sha256=${actual}`);
  }
  if (!ok) {
    console.log(`GET  ${artifact.file} (${artifact.size_bytes} bytes)`);
    const res = await fetch(artifact.source_url, { redirect: 'follow' });
    if (!res.ok || !res.body) {
      console.error(`FAIL ${artifact.file}: HTTP ${res.status}`);
      failed += 1;
      continue;
    }
    const tmp = `${dest}.part`;
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
    const actual = await sha256(tmp);
    const size = fs.statSync(tmp).size;
    if (actual !== artifact.sha256 || size !== artifact.size_bytes) {
      fs.rmSync(tmp, { force: true });
      console.error(`FAIL ${artifact.file}: sha256/size mismatch actual=${actual} size=${size}`);
      failed += 1;
      continue;
    }
    fs.renameSync(tmp, dest);
    console.log(`OK   ${artifact.file} verified sha256=${actual}`);
  }
}
if (failed) process.exit(1);
console.log('All upstream artifacts verified. For MiniFASNet ONNX run: python benchmarks/tools/convert_minifas.py (requires torch).');
