const EARTH_RADIUS_M = 6371000;

export const MAX_GPS_ACCURACY_M = 50;

export function distanceMeters(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function validateLocation({
  lat,
  lng,
  accuracy,
  locations = [],
  geofenceEnabled = true,
  maxAccuracyMeters = MAX_GPS_ACCURACY_M,
}) {
  if (!geofenceEnabled) {
    const latitude = Number(lat);
    const longitude = Number(lng);
    const acc = Number(accuracy);
    return {
      ok: true,
      reason: '',
      geofenceSkipped: true,
      lat: Number.isFinite(latitude) && Math.abs(latitude) <= 90 ? latitude : null,
      lng: Number.isFinite(longitude) && Math.abs(longitude) <= 180 ? longitude : null,
      accuracy: Number.isFinite(acc) && acc > 0 ? Math.round(acc) : null,
    };
  }
  const latitude = Number(lat);
  const longitude = Number(lng);
  const acc = Number(accuracy);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    return { ok: false, reason: 'Koordinat GPS tidak valid.' };
  }
  if (!Number.isFinite(acc) || acc <= 0) {
    return { ok: false, reason: 'Akurasi GPS tidak tersedia.' };
  }
  if (acc > maxAccuracyMeters) {
    return {
      ok: false,
      reason: `Akurasi GPS terlalu rendah (${Math.round(acc)} m, maksimal ${maxAccuracyMeters} m).`,
    };
  }
  const active = (locations || []).find((loc) => loc.active === 1 || loc.active === true);
  if (!active) {
    return { ok: false, reason: 'Lokasi kantor aktif belum diatur di server.' };
  }
  const distance = distanceMeters(latitude, longitude, Number(active.lat), Number(active.lng));
  const radius = Number(active.radius || 0);
  if (distance > radius) {
    return {
      ok: false,
      reason: `Di luar area ${active.name}: ${Math.round(distance)} m dari titik kantor (maksimal ${Math.round(radius)} m).`,
      distance: Math.round(distance),
    };
  }
  return {
    ok: true,
    reason: '',
    locationId: active.id,
    locationName: active.name,
    distance: Math.round(distance),
    radius: Math.round(radius),
    lat: latitude,
    lng: longitude,
    accuracy: Math.round(acc),
  };
}
