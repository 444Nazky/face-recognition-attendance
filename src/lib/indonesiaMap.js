import indonesiaRaw from '../mapdata/indonesia.json';

// Peta dasar vektor Indonesia (Natural Earth 1:10m, public domain) yang
// dibundel di APK, diadaptasi dari G-Trip Mobile agar peta tetap tampil
// saat offline total tanpa bergantung ubin raster.
export function parseIndonesiaMap(raw) {
  const empty = { land: [], provinces: [] };
  const features = raw?.features;
  if (!Array.isArray(features)) return empty;
  const land = [];
  const provinces = [];
  for (const item of features) {
    const geometry = item?.geometry;
    if (!geometry || (geometry.type !== 'Polygon' && geometry.type !== 'MultiPolygon')) continue;
    if (item?.properties?.kind === 'land') land.push(geometry);
    else if (item?.properties?.kind === 'province') provinces.push(geometry);
  }
  return { land, provinces };
}

let cached = null;

export function loadIndonesiaMap() {
  if (!cached) cached = parseIndonesiaMap(indonesiaRaw);
  return Promise.resolve(cached);
}
