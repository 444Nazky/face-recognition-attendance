import { getCsrfToken } from './ts/adminApi.ts';
const LS = {
  locations: 'absensi.locations',
};

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage penuh / diblokir
  }
}

const DEFAULT_LOCATIONS = [
  {
    id: 'kantor-kebun',
    name: 'Kantor Kebun Induk',
    lat: -2.9547,
    lng: 112.2214,
    radius: 100,
    note: 'Pusat administrasi kebun',
    active: true,
  },
  {
    id: 'afdeling-1',
    name: 'Afdeling I · Seberuang',
    lat: -2.9481,
    lng: 112.2358,
    radius: 150,
    note: 'Blok panen afdeling I',
    active: false,
  },
  {
    id: 'mill',
    name: 'Pabrik Kelapa Sawit (Mill)',
    lat: -2.9613,
    lng: 112.2149,
    radius: 200,
    note: 'Area pabrik dan timbangan',
    active: false,
  },
];

export function getLocations() {
  const list = read(LS.locations, null);
  if (!Array.isArray(list)) {
    write(LS.locations, DEFAULT_LOCATIONS);
    return DEFAULT_LOCATIONS;
  }
  return list;
}

export function saveLocations(list) {
  write(LS.locations, list);
  return list;
}

// Sinkronkan titik geofence lewat server agar dashboard admin dan aplikasi
// mobile memakai daftar lokasi yang sama.
export async function fetchLocationsFromServer() {
  const res = await fetch('/api/admin/locations');
  if (!res.ok) throw new Error('Gagal memuat lokasi dari server.');
  const data = await res.json();
  return Array.isArray(data.locations) ? data.locations : [];
}

export async function fetchGeofenceEnabled() {
  const res = await fetch('/api/admin/geofence');
  if (!res.ok) throw new Error('Gagal memuat status geofencing.');
  const data = await res.json();
  return data.geofenceEnabled !== false;
}

export async function saveGeofenceEnabled(enabled) {
  const res = await fetch('/api/admin/geofence', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
    body: JSON.stringify({ geofenceEnabled: enabled }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Gagal menyimpan status geofencing.');
  return data.geofenceEnabled !== false;
}

export async function saveLocationsToServer(list) {
  const res = await fetch('/api/admin/locations', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
    body: JSON.stringify({ locations: list }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Gagal menyimpan lokasi ke server.');
  return Array.isArray(data.locations) ? data.locations : list;
}

// Ekstrak koordinat dari link Google Maps yang ditempel.
// Mendukung format @lat,lng, ?q=lat,lng / ?query=lat,lng, dan "lat,lng" polos.
export function parseGmapsUrl(text) {
  const input = String(text || '').trim();
  if (!input) return null;
  const at = input.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  if (at) return { lat: Number(at[1]), lng: Number(at[2]) };
  const q = input.match(/[?&](?:q|query|destination)=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/i);
  if (q) return { lat: Number(q[1]), lng: Number(q[2]) };
  const plain = input.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (plain) return { lat: Number(plain[1]), lng: Number(plain[2]) };
  const place = input.match(/\/place\/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  if (place) return { lat: Number(place[1]), lng: Number(place[2]) };
  return null;
}

export function isValidCoord(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

export function uid(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`;
}
