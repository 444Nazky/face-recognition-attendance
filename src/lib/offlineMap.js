// Matematika ubin slippy-map + pemuat ubin offline untuk pratinjau peta admin.
// Ubin dibaca dari /assets/maps/{z}/{x}/{y}.png (hasil scripts/download-tiles.mjs)
// dan di-cache di memori selama sesi berjalan.

export const TILE_SIZE = 256;
const images = new Map();
const failed = new Set();

export function unproject(x, y, worldSize) {
  const lng = (x / worldSize) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / worldSize;
  const lat = (180 / Math.PI) * Math.atan(Math.sinh(n));
  return {
    lat: Math.max(-85, Math.min(85, lat)),
    lng: Math.max(-180, Math.min(180, lng)),
  };
}

export function clampZoom(zoom, min = 4, max = 17) {
  return Math.max(min, Math.min(max, zoom));
}

export function project(lng, lat, worldSize) {
  const clamped = Math.max(-85, Math.min(85, lat));
  const sin = Math.sin((clamped * Math.PI) / 180);
  return {
    x: ((lng + 180) / 360) * worldSize,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * worldSize,
  };
}

export function metersPerPixelAt(lat, zoom) {
  return (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;
}

export function clearFailedTiles() {
  failed.clear();
}

function loadTileImage(key) {
  return new Promise((resolve) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = `/assets/maps/${key}.png`;
  });
}

export function ensureTile(key, onReady) {
  if (images.has(key) || failed.has(key)) return;
  images.set(key, null); // tandai sedang dimuat
  void (async () => {
    const image = await loadTileImage(key);
    if (image) {
      images.set(key, image);
      onReady();
    } else {
      images.delete(key);
      failed.add(key);
    }
  })();
}

export function getTile(key) {
  return images.get(key) || null;
}

const SCALE_STEPS = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000];

export function pickScale(metersPerPixel) {
  let meters = SCALE_STEPS[0];
  for (const step of SCALE_STEPS) {
    meters = step;
    if (step / metersPerPixel >= 56) break;
  }
  return { meters, pixels: meters / metersPerPixel };
}
