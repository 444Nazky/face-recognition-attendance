const LS = {
  locations: 'absensi.locations',
  shifts: 'absensi.shifts',
  settings: 'absensi.settings',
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

const DEFAULT_SHIFTS = [
  { id: 'reguler', name: 'Reguler', start: '08:00', end: '17:00', tolerance: 15 },
  { id: 'pagi', name: 'Pagi', start: '06:00', end: '14:00', tolerance: 10 },
  { id: 'siang', name: 'Siang', start: '14:00', end: '22:00', tolerance: 10 },
  { id: 'malam', name: 'Malam', start: '22:00', end: '06:00', tolerance: 10 },
];

const DEFAULT_SETTINGS = {
  toleranceMinutes: 15,
  shiftStart: '08:00',
  deviceBinding: true,
  fakeGpsDetection: true,
  livenessDetection: true,
  selfieProof: false,
};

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

export function getShifts() {
  const list = read(LS.shifts, null);
  if (!Array.isArray(list)) {
    write(LS.shifts, DEFAULT_SHIFTS);
    return DEFAULT_SHIFTS;
  }
  return list;
}

export function saveShifts(list) {
  write(LS.shifts, list);
  return list;
}

export function getOfficeSettings() {
  const saved = read(LS.settings, null);
  return { ...DEFAULT_SETTINGS, ...(saved || {}) };
}

export function saveOfficeSettings(patch) {
  const next = { ...getOfficeSettings(), ...patch };
  write(LS.settings, next);
  return next;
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

export function minutesFromTimeStr(hhmm) {
  const [h, m] = String(hhmm || '08:00').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function minutesFromIso(iso) {
  const d = new Date(iso);
  return d.getHours() * 60 + d.getMinutes();
}

export function uid(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`;
}
