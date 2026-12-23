import { Capacitor, registerPlugin } from '@capacitor/core';
import { getLocations, isValidCoord } from './office.js';

const EARTH_RADIUS_M = 6371000;
const GEOFENCE_KEY = 'absensi.geofenceEnabled';
export const MAX_GPS_ACCURACY_M = 50;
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
