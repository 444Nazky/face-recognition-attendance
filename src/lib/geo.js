import { Capacitor, registerPlugin } from '@capacitor/core';
import { getLocations, isValidCoord } from './office.js';

const EARTH_RADIUS_M = 6371000;
const GEOFENCE_KEY = 'absensi.geofenceEnabled';
export const MAX_GPS_ACCURACY_M = 120;
const LocationSecurity = registerPlugin('LocationSecurity');

export function validateGpsAccuracy(accuracy, maxMeters = MAX_GPS_ACCURACY_M) {
  const value = Number(accuracy);
  if (!Number.isFinite(value) || value <= 0) {
    return { ok: false, reason: 'Akurasi GPS tidak tersedia. Pastikan GPS aktif dan izin lokasi diberikan.' };
  }
  if (value > maxMeters) {
    return {
      ok: false,
      reason: `Akurasi GPS terlalu rendah (${Math.round(value)} m, maksimal ${maxMeters} m). Pindah ke area terbuka lalu coba lagi.`,
    };
  }
  return { ok: true, accuracy: Math.round(value) };
}

export function validateCoordinates(lat, lng) {
  const latitude = Number(lat);
  const longitude = Number(lng);
  if (!isValidCoord(latitude, longitude)) {
    return { ok: false, reason: 'Koordinat GPS tidak valid.' };
  }
  return { ok: true, lat: latitude, lng: longitude };
}

export async function isMockLocationDetected() {
  if (Capacitor.isNativePlatform()) {
    try {
      const res = await LocationSecurity.check();
      return Boolean(res?.mock);
    } catch {
      throw new Error('Gagal memeriksa keamanan lokasi perangkat (fake GPS).');
    }
  }
  return Boolean(globalThis?.__LOCATION_MOCK__);
}

export function isGeofenceEnabled() {
  try {
    const raw = localStorage.getItem(GEOFENCE_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

export function setGeofenceEnabled(enabled) {
  try {
    localStorage.setItem(GEOFENCE_KEY, enabled ? 'true' : 'false');
  } catch {
    // abaikan
  }
}

// Jarak dua koordinat dalam meter (formula haversine).
export function distanceMeters(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function getActiveLocation() {
  const list = getLocations();
  return list.find((item) => item.active) || list[0] || null;
}

// Ambil koordinat GPS terkini untuk stempel foto bukti tanpa memblokir atau
// menggagalkan alur scan; null bila izin/lokasi tidak tersedia (tidak dipalsukan).
export function getCurrentCoordinates(options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 5000;
  const maximumAgeMs = Number.isFinite(Number(options.maximumAgeMs)) ? Number(options.maximumAgeMs) : 30000;
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      resolve(null);
      return;
    }
    let settled = false;
    let timer = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    timer = setTimeout(() => finish(null), timeoutMs + 250);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const coords = position?.coords || {};
        const lat = Number(coords.latitude);
        const lng = Number(coords.longitude);
        const accuracy = Number(coords.accuracy);
        if (!validateCoordinates(lat, lng).ok) {
          finish(null);
          return;
        }
        finish({
          lat,
          lng,
          accuracy: Number.isFinite(accuracy) && accuracy > 0 ? Math.round(accuracy) : null,
        });
      },
      () => finish(null),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: maximumAgeMs }
    );
  });
}

export const LOCATION_FRESH_MS = 30000;

// Validasi lokasi mentah + geofence aktif. Dipakai monitor lokasi terus-menerus
// (gaya G-Trip) dan sebelum membuka/menyimpan absensi.
export function resolveLocationState({
  coords = null,
  locations = [],
  geofenceEnabled = true,
  now = Date.now(),
  maxAgeMs = LOCATION_FRESH_MS,
  maxAccuracy = MAX_GPS_ACCURACY_M,
} = {}) {
  if (!coords) {
    return {
      ok: false,
      status: 'missing',
      reason: 'Lokasi belum terdeteksi. Aktifkan GPS dan izin lokasi lalu tunggu hingga lokasi ditemukan.',
    };
  }
  const coordCheck = validateCoordinates(coords.lat, coords.lng);
  if (!coordCheck.ok) {
    return { ok: false, status: 'missing', reason: coordCheck.reason };
  }
  if (coords.timestamp && Number.isFinite(Number(coords.timestamp)) && now - Number(coords.timestamp) > maxAgeMs) {
    return {
      ok: false,
      status: 'stale',
      reason: 'Lokasi belum diperbarui. Menunggu sinyal GPS terbaru...',
    };
  }
  const accuracyCheck = validateGpsAccuracy(coords.accuracy, maxAccuracy);
  if (!accuracyCheck.ok) {
    return { ok: false, status: 'weak', reason: accuracyCheck.reason };
  }
  const cleanCoords = {
    lat: coordCheck.lat,
    lng: coordCheck.lng,
    accuracy: accuracyCheck.accuracy,
    timestamp: Number.isFinite(Number(coords.timestamp)) ? Number(coords.timestamp) : now,
  };
  if (geofenceEnabled === false) {
    return {
      ok: true,
      status: 'free',
      reason: '',
      coords: cleanCoords,
      lat: cleanCoords.lat,
      lng: cleanCoords.lng,
      accuracy: cleanCoords.accuracy,
      locationId: '',
      locationName: '',
      location: null,
      distance: null,
      radius: null,
      geofenceDisabled: true,
    };
  }
  const sites = (Array.isArray(locations) ? locations : []).filter((site) => {
    if (!site) return false;
    const lat = Number(site.lat);
    const lng = Number(site.lng);
    return isValidCoord(lat, lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  });
  const active =
    sites.find((site) => site.active === true || site.active === 1 || site.active === 'true') ||
    sites[0] ||
    null;
  if (!active) {
    return {
      ok: false,
      status: 'empty',
      reason: 'Lokasi kantor belum diatur. Minta admin mengisi titik geofence di dashboard Lokasi.',
    };
  }
  const distance = distanceMeters(cleanCoords.lat, cleanCoords.lng, Number(active.lat), Number(active.lng));
  const radius = Math.max(0, Number(active.radius) || 0);
  const base = {
    coords: cleanCoords,
    lat: cleanCoords.lat,
    lng: cleanCoords.lng,
    accuracy: cleanCoords.accuracy,
    locationId: active.id || '',
    locationName: active.name || '',
    location: active,
    distance: Math.round(distance),
    radius: Math.round(radius),
  };
  if (distance > radius) {
    return {
      ...base,
      ok: false,
      status: 'outside',
      reason: `Di luar area ${active.name || 'kantor'}: ${Math.round(distance)} m dari titik kantor (maksimal ${Math.round(radius)} m).`,
    };
  }
  return {
    ...base,
    ok: true,
    status: 'inside',
    reason: '',
  };
}

// Ambil satu fix GPS terbaru lengkap dengan alasan bila gagal.
export async function getLocationFix(options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 6000;
  const maximumAgeMs = Number.isFinite(Number(options.maximumAgeMs)) ? Number(options.maximumAgeMs) : 0;
  // Di Android native, pakai plugin LocationManager semua provider (network +
  // gps + fused). WebView geolocation high-accuracy sering menunggu GPS indoor
  // lalu timeout padahal fix network sudah tersedia.
  if (Capacitor.isNativePlatform()) {
    try {
      const res = await LocationSecurity.getCurrentLocation({ timeoutMs });
      const lat = Number(res?.latitude);
      const lng = Number(res?.longitude);
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        if (res?.isMock) {
          return { ok: false, status: 'mock', reason: 'Fake GPS terdeteksi. Matikan lokasi palsu lalu coba lagi.' };
        }
        const accuracy = Number(res?.accuracy);
        const ts = Number(res?.timestamp);
        return {
          ok: true,
          coords: {
            lat,
            lng,
            accuracy: Number.isFinite(accuracy) && accuracy > 0 ? Math.round(accuracy) : null,
            timestamp: Number.isFinite(ts) && ts > 0 ? ts : Date.now(),
          },
        };
      }
    } catch (err) {
      const code = err?.code || '';
      if (code === 'NO_PERMISSION') {
        return { ok: false, status: 'permission', reason: 'Izin lokasi ditolak. Aktifkan izin lokasi untuk aplikasi ini.' };
      }
      if (code === 'LOCATION_DISABLED') {
        return { ok: false, status: 'disabled', reason: 'GPS/lokasi perangkat tidak aktif. Aktifkan lokasi lalu coba lagi.' };
      }
      if (code === 'LOCATION_UNAVAILABLE' || code === 'LOCATION_FAILED') {
        return { ok: false, status: 'timeout', reason: 'Lokasi belum terdeteksi. Tunggu sinyal GPS lalu coba lagi.' };
      }
      // Plugin lama / error tak dikenal: coba fallback geolocation WebView.
    }
  }
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      resolve({ ok: false, status: 'unavailable', reason: 'Perangkat ini tidak mendukung GPS.' });
      return;
    }
    let settled = false;
    let timer = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    timer = setTimeout(
      () => finish({ ok: false, status: 'timeout', reason: 'Gagal membaca lokasi (timeout). Pindah ke area terbuka lalu coba lagi.' }),
      timeoutMs + 250,
    );
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const c = position?.coords || {};
        const lat = Number(c.latitude);
        const lng = Number(c.longitude);
        const accuracy = Number(c.accuracy);
        if (!validateCoordinates(lat, lng).ok) {
          finish({ ok: false, status: 'invalid', reason: 'Koordinat GPS tidak valid.' });
          return;
        }
        finish({
          ok: true,
          coords: {
            lat,
            lng,
            accuracy: Number.isFinite(accuracy) && accuracy > 0 ? Math.round(accuracy) : null,
            timestamp: Date.now(),
          },
        });
      },
      (err) => {
        if (err?.code === 1) {
          finish({ ok: false, status: 'permission', reason: 'Izin lokasi ditolak. Aktifkan izin lokasi untuk aplikasi ini.' });
        } else if (err?.code === 3) {
          finish({ ok: false, status: 'timeout', reason: 'Gagal membaca lokasi (timeout). Pindah ke area terbuka lalu coba lagi.' });
        } else {
          finish({ ok: false, status: 'unavailable', reason: 'Lokasi tidak tersedia. Pastikan GPS aktif.' });
        }
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: maximumAgeMs },
    );
  });
}

export function getCurrentPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Perangkat ini tidak mendukung GPS.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      resolve,
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          reject(new Error('Izin lokasi ditolak. Aktifkan izin lokasi untuk aplikasi ini.'));
        } else if (err.code === err.TIMEOUT) {
          reject(new Error('Gagal membaca lokasi (timeout). Coba lagi di area terbuka.'));
        } else {
          reject(new Error('Lokasi tidak tersedia. Pastikan GPS aktif.'));
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 }
    );
  });
}

// Pastikan perangkat bukan memakai fake GPS, akurasi koordinat memadai,
// dan (jika geofencing aktif) berada di dalam radius titik kantor aktif.
export async function verifyGeofence() {
  if (await isMockLocationDetected()) {
    throw new Error('Fake GPS terdeteksi. Matikan aplikasi lokasi palsu lalu coba lagi.');
  }
  const geofenceEnabled = isGeofenceEnabled();
  // Mode development: geofencing dimatikan admin -> tidak menunggu fix GPS.
  if (!geofenceEnabled) {
    return {
      lat: null,
      lng: null,
      accuracy: null,
      locationId: '',
      locationName: '',
      distance: null,
      radius: null,
      geofenceDisabled: true,
    };
  }
  const location = getActiveLocation();
  if (!location) {
    throw new Error('Lokasi kantor belum diatur. Minta admin mengisi titik geofence di dashboard Lokasi.');
  }
  const position = await getCurrentPosition();
  const coord = validateCoordinates(position.coords.latitude, position.coords.longitude);
  if (!coord.ok) throw new Error(coord.reason);
  const accuracy = validateGpsAccuracy(position.coords.accuracy);
  if (!accuracy.ok) throw new Error(accuracy.reason);
  const base = {
    lat: coord.lat,
    lng: coord.lng,
    accuracy: accuracy.accuracy,
  };
  const distance = distanceMeters(
    coord.lat,
    coord.lng,
    Number(location.lat),
    Number(location.lng)
  );
  const inside = distance <= Number(location.radius || 0);
  if (!inside) {
    throw new Error(
      `Di luar area ${location.name}: ${Math.round(distance)} m dari titik kantor (maksimal ${Math.round(
        Number(location.radius)
      )} m).`
    );
  }
  return {
    ...base,
    locationId: location.id,
    locationName: location.name,
    distance: Math.round(distance),
    radius: Math.round(Number(location.radius)),
  };
}
