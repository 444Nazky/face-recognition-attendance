#!/usr/bin/env node
/**
 * Unduh ubin peta offline area operasional Karyamas Plantation ke
 * public/assets/maps/{z}/{x}/{y}.png.
 *
 * Pemakaian:
 *   npm run download-maps
 *   npm run download-maps -- --lat=-2.9547 --lng=112.2214 --radius-km=3
 *
 * Sumber ubin bawaan: tile.openstreetmap.de. Hormati kebijakan penyedia
 * ubin: unduhan ini untuk satu area operasional kecil, bukan seluruh dunia.
 * Sertakan atribusi "© OpenStreetMap" di aplikasi (sudah ada di peta).
 */
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');

const DEFAULTS = {
  lat: -2.9547,
  lng: 112.2214,
  'radius-km': 3,
  'min-zoom': 14,
  'max-zoom': 17,
  out: 'public/assets/maps',
  source: 'https://tile.openstreetmap.de',
  delay: 120,
  concurrency: 2,
};

function parseArgs(argv) {
  const args = {};
  for (const arg of argv) {
    if (!arg.startsWith('--')) continue;
    const [key, value] = arg.slice(2).split('=');
    args[key] = value ?? true;
  }
  return { ...DEFAULTS, ...args };
}

const opts = parseArgs(process.argv.slice(2));
const lat = Number(opts.lat);
const lng = Number(opts.lng);
const radiusKm = Number(opts['radius-km']);
const minZoom = Number(opts['min-zoom']);
const maxZoom = Number(opts['max-zoom']);
const outDir = path.resolve(ROOT, String(opts.out));
const source = String(opts.source).replace(/\/$/, '');
const delayMs = Number(opts.delay);
const concurrency = Math.max(1, Number(opts.concurrency));

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function lonToX(lon, zoom) {
  return Math.floor(((lon + 180) / 360) * 2 ** zoom);
}

function latToY(latDeg, zoom) {
  const rad = (latDeg * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * 2 ** zoom);
}

function fetchTile(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { 'User-Agent': 'AbsensiKaryamas/1.0 (offline map prefetch; contact admin@karyamas.co.id)' } },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode} untuk ${url}`));
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
      }
    );
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('timeout')));
  });
}

const jobs = [];
for (let z = minZoom; z <= maxZoom; z += 1) {
  const x0 = lonToX(lng - radiusKm / (111.32 * Math.cos((lat * Math.PI) / 180)), z);
  const x1 = lonToX(lng + radiusKm / (111.32 * Math.cos((lat * Math.PI) / 180)), z);
  const y0 = latToY(lat + radiusKm / 110.57, z);
  const y1 = latToY(lat - radiusKm / 110.57, z);
  for (let x = x0; x <= x1; x += 1) {
    for (let y = y0; y <= y1; y += 1) {
      jobs.push({ z, x, y });
    }
  }
}

console.log(`Ubin: ${jobs.length} (zoom ${minZoom}-${maxZoom}, radius ${radiusKm} km di ${lat},${lng})`);

let done = 0;
let skipped = 0;
async function worker() {
  while (jobs.length) {
    const { z, x, y } = jobs.shift();
    const dest = path.join(outDir, String(z), String(x), `${y}.png`);
    if (fs.existsSync(dest)) {
      skipped += 1;
      continue;
    }
    try {
      const buf = await fetchTile(`${source}/${z}/${x}/${y}.png`);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
      done += 1;
      if (done % 50 === 0) console.log(`  ...${done} terunduh, ${skipped} dilewati`);
    } catch (err) {
      console.error(`  Gagal ${z}/${x}/${y}: ${err.message}`);
    }
    await sleep(delayMs);
  }
}

await Promise.all(Array.from({ length: concurrency }, worker));
console.log(`Selesai: ${done} baru, ${skipped} sudah ada di ${outDir}`);
