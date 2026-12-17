import { getLocations } from './office.js';

const EARTH_RADIUS_M = 6371000;
const GEOFENCE_KEY = 'absensi.geofenceEnabled';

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
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  });
}

// Pastikan perangkat berada di dalam radius titik kantor yang aktif.
export async function verifyGeofence() {
  // Mode testing developer: admin mematikan geofencing di dashboard.
  if (!isGeofenceEnabled()) return null;
  const location = getActiveLocation();
  if (!location) {
    throw new Error('Lokasi kantor belum diatur. Minta admin mengisi titik geofence di dashboard Lokasi.');
  }
  const position = await getCurrentPosition();
  const distance = distanceMeters(
    position.coords.latitude,
    position.coords.longitude,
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
    locationId: location.id,
    locationName: location.name,
    lat: position.coords.latitude,
    lng: position.coords.longitude,
    accuracy: Number.isFinite(position.coords.accuracy) ? Math.round(position.coords.accuracy) : null,
    distance: Math.round(distance),
    radius: Math.round(Number(location.radius)),
  };
}
