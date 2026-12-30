import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../components/Icon.jsx';
import {
  TILE_SIZE,
  clampZoom,
  clearFailedTiles,
  ensureTile,
  getTile,
  metersPerPixelAt,
  pickScale,
  project,
  unproject,
} from '../lib/offlineMap.js';
import { loadIndonesiaMap } from '../lib/indonesiaMap.js';
import { distanceMeters, resolveLocationState } from '../lib/geo.js';

const MAP_HEIGHT = 260;
const MIN_ZOOM = 4;
const MAX_ZOOM = 17;
const PREFERRED_SCALE_METERS = 200;
// Ukuran dunia tetap untuk cache Path2D peta vektor (hemat CPU saat animasi).
const REF_WORLD_SIZE = TILE_SIZE * 2 ** 8;

function formatDistance(meters) {
  if (!Number.isFinite(Number(meters))) return '-';
  const value = Number(meters);
  return value >= 1000 ? `${(value / 1000).toFixed(1)} km` : `${Math.round(value)} m`;
}

function validPlaces(locations) {
  const list = Array.isArray(locations) ? locations : [];
  return list
    .filter((site) => {
      if (!site) return false;
      const lat = Number(site.lat);
      const lng = Number(site.lng);
      return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
    })
    .map((site) => ({
      id: String(site.id || `${site.name || 'lokasi'}-${site.lat}-${site.lng}`),
      name: String(site.name || 'Area geofence'),
      subtitle: String(site.note || ''),
      lat: Number(site.lat),
      lng: Number(site.lng),
      radiusMeters: Math.max(Number(site.radius) || 0, 25),
      active: site.active !== false && site.active !== 0 && site.active !== 'false',
    }));
}

function fitAllView(lat, lng, places, width, hasPosition = true) {
  const widthSafe = width > 0 ? width : 360;
  if (!places.length) {
    return hasPosition ? { lat, lng, zoom: 16 } : { lat: -2.95, lng: 112.22, zoom: 12 };
  }
  const startLat = hasPosition ? lat : places[0].lat;
  const startLng = hasPosition ? lng : places[0].lng;
  let minLat = startLat;
  let maxLat = startLat;
  let minLng = startLng;
  let maxLng = startLng;
  const include = (pLat, pLng, radiusMeters) => {
    const latPad = (radiusMeters + 60) / 111320;
    const lngPad = (radiusMeters + 60) / (111320 * Math.max(0.2, Math.cos((pLat * Math.PI) / 180)));
    minLat = Math.min(minLat, pLat - latPad);
    maxLat = Math.max(maxLat, pLat + latPad);
    minLng = Math.min(minLng, pLng - lngPad);
    maxLng = Math.max(maxLng, pLng + lngPad);
  };
  for (const place of places) include(place.lat, place.lng, place.radiusMeters);
  const centerLat = (minLat + maxLat) / 2;
  const centerLng = (minLng + maxLng) / 2;
  const latSpan = (maxLat - minLat) * 111320;
  const lngSpan = (maxLng - minLng) * 111320 * Math.cos((centerLat * Math.PI) / 180);
  const metersPerPixel = (Math.max(latSpan, lngSpan, 120) / Math.min(widthSafe, MAP_HEIGHT)) * 1.18;
  const rawZoom = Math.log2(
    (156543.03392 * Math.cos((centerLat * Math.PI) / 180)) / Math.max(metersPerPixel, 0.01),
  );
  return {
    lat: centerLat,
    lng: centerLng,
    zoom: clampZoom(Math.round(rawZoom * 10) / 10, MIN_ZOOM, MAX_ZOOM),
  };
}

function focusZoomForPlace(place) {
  const radius = Math.max(place.radiusMeters, 25);
  const metersPerPixel = radius / 48;
  const raw = Math.log2(
    (156543.03392 * Math.cos((place.lat * Math.PI) / 180)) / Math.max(metersPerPixel, 0.05),
  );
  return clampZoom(Math.max(12, Math.min(17, Math.round(raw * 10) / 10)), MIN_ZOOM, MAX_ZOOM);
}

function buildMapPath(geometries, worldSize) {
  const path = new Path2D();
  for (const geometry of geometries) {
    const polygons =
      geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    for (const polygon of polygons) {
      for (const ring of polygon) {
        for (let i = 0; i < ring.length; i += 1) {
          const point = project(ring[i][0], ring[i][1], worldSize);
          if (i === 0) path.moveTo(point.x, point.y);
          else path.lineTo(point.x, point.y);
        }
        path.closePath();
      }
    }
  }
  return path;
}

export default function HomeMapCard({
  locations = [],
  position = null,
  locationPhase = 'checking',
  geofenceEnabled = true,
  theme = 'dark',
}) {
  const wrapRef = useRef(null);
  const canvasRef = useRef(null);
  const drawRef = useRef(() => {});
  const viewRef = useRef({ lat: -2.95, lng: 112.22, zoom: 14 });
  const viewReadyRef = useRef(false);
  const fittedKeyRef = useRef('');
  const hitTargetsRef = useRef([]);
  const dragRef = useRef(null);
  const pointersRef = useRef(new Map());
  const pinchRef = useRef(null);
  const animRef = useRef(null);
  const mapPathsRef = useRef(null);
  const pulseOnRef = useRef(
    typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );

  const [width, setWidth] = useState(0);
  const [tilesReady, setTilesReady] = useState(0);
  const [map, setMap] = useState(null);
  const [selectedId, setSelectedId] = useState(null);

  const places = useMemo(() => validPlaces(locations), [locations]);
  const selectedPlace = selectedId ? places.find((p) => p.id === selectedId) || null : null;
  const selectedDistance =
    selectedPlace && position
      ? distanceMeters(position.lat, position.lng, selectedPlace.lat, selectedPlace.lng)
      : null;
  const resolved = useMemo(
    () => resolveLocationState({ coords: position, locations, geofenceEnabled }),
    [position, locations, geofenceEnabled],
  );
  const dark = theme !== 'light';

  const status = useMemo(() => {
    if (!places.length) return { key: 'empty', label: 'Area belum diatur' };
    if (!position) {
      return locationPhase === 'checking'
        ? { key: 'waiting', label: 'Mencari lokasi...' }
        : { key: 'outside', label: 'Lokasi belum terdeteksi' };
    }
    if (!resolved.ok) {
      if (resolved.status === 'outside') return { key: 'outside', label: 'Di luar area' };
      if (resolved.status === 'weak') return { key: 'weak', label: 'GPS lemah' };
      return { key: 'waiting', label: 'Mencari lokasi...' };
    }
    return { key: 'inside', label: resolved.status === 'free' ? 'Lokasi terdeteksi' : 'Di dalam area' };
  }, [places.length, position, locationPhase, resolved]);

  useEffect(() => {
    let alive = true;
    void loadIndonesiaMap().then((data) => {
      if (alive) setMap(data);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const node = wrapRef.current;
    if (!node) return undefined;
    const update = () => setWidth(node.clientWidth);
    update();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const retry = () => {
      clearFailedTiles();
      setTilesReady((n) => n + 1);
    };
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, []);

  useEffect(() => {
    mapPathsRef.current = null;
  }, [map]);

  const animateViewTo = useCallback((target, duration = 260) => {
    if (animRef.current != null) cancelAnimationFrame(animRef.current);
    const start = { ...viewRef.current };
    if (!pulseOnRef.current || duration <= 0) {
      viewRef.current = { ...target };
      drawRef.current();
      return;
    }
    const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / duration);
      const ease = 1 - Math.pow(1 - p, 3);
      viewRef.current = {
        lat: start.lat + (target.lat - start.lat) * ease,
        lng: start.lng + (target.lng - start.lng) * ease,
        zoom: start.zoom + (target.zoom - start.zoom) * ease,
      };
      drawRef.current();
      if (p < 1) animRef.current = requestAnimationFrame(step);
      else {
        animRef.current = null;
        viewRef.current = { ...target };
        drawRef.current();
      }
    };
    animRef.current = requestAnimationFrame(step);
  }, []);

  useEffect(
    () => () => {
      if (animRef.current != null) cancelAnimationFrame(animRef.current);
    },
    [],
  );

  const placesKey = places
    .map((p) => `${p.id}:${p.lat}:${p.lng}:${p.radiusMeters}`)
    .join('|');
  // View hanya di-fit ke titik admin (bukan ke posisi GPS) agar titik tidak
  // terlihat berpindah saat GPS masuk/hilang atau akurasinya berubah.
  const fitKey = placesKey || 'empty';
  useEffect(() => {
    if (width <= 0) return;
    if (!viewReadyRef.current || fittedKeyRef.current !== fitKey) {
      fittedKeyRef.current = fitKey;
      viewReadyRef.current = true;
      viewRef.current = fitAllView(
        places[0]?.lat ?? -2.95,
        places[0]?.lng ?? 112.22,
        places,
        width,
        false,
      );
      drawRef.current();
    }
    // Sengaja tidak tergantung pada position/GPS agar peta stabil.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, width, places.length]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0) return;
    const context = canvas.getContext('2d');
    if (!context) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(MAP_HEIGHT * dpr);
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${MAP_HEIGHT}px`;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);

    const view = viewRef.current;
    const zoom = clampZoom(view.zoom, MIN_ZOOM, MAX_ZOOM);
    const worldSize = TILE_SIZE * 2 ** zoom;
    const metersPerPixel = metersPerPixelAt(view.lat, zoom);
    const centerPx = project(view.lng, view.lat, worldSize);
    const left = centerPx.x - width / 2;
    const top = centerPx.y - MAP_HEIGHT / 2;

    context.clearRect(0, 0, width, MAP_HEIGHT);
    context.fillStyle = dark ? '#0a1220' : '#f8fafc';
    context.fillRect(0, 0, width, MAP_HEIGHT);

    // Grid latar selalu ada, termasuk saat offline total.
    context.strokeStyle = dark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(148, 163, 184, 0.28)';
    context.lineWidth = 1;
    const grid = 32;
    for (let x = 0; x <= width; x += grid) {
      context.beginPath();
      context.moveTo(x + 0.5, 0);
      context.lineTo(x + 0.5, MAP_HEIGHT);
      context.stroke();
    }
    for (let y = 0; y <= MAP_HEIGHT; y += grid) {
      context.beginPath();
      context.moveTo(0, y + 0.5);
      context.lineTo(width, y + 0.5);
      context.stroke();
    }

    // Peta dasar vektor Indonesia (Natural Earth) yang dibundel di APK.
    if (map && map.land.length > 0) {
      if (!mapPathsRef.current) {
        mapPathsRef.current = {
          land: buildMapPath(map.land, REF_WORLD_SIZE),
          provinces: buildMapPath(map.provinces, REF_WORLD_SIZE),
        };
      }
      const paths = mapPathsRef.current;
      const scale = worldSize / REF_WORLD_SIZE;
      context.save();
      context.translate(-left, -top);
      context.scale(scale, scale);
      context.fillStyle = dark ? '#16243a' : '#e2e8f0';
      context.fill(paths.land, 'evenodd');
      context.strokeStyle = dark ? '#39506e' : '#94a3b8';
      context.lineWidth = 1.1 / Math.max(scale, 0.0001);
      context.stroke(paths.land);
      if (zoom >= 5 && map.provinces.length > 0) {
        context.strokeStyle = dark ? 'rgba(100, 135, 170, 0.55)' : 'rgba(148, 163, 184, 0.55)';
        context.lineWidth = 0.8 / Math.max(scale, 0.0001);
        context.stroke(paths.provinces);
      }
      context.restore();
    }

    // Ubin OSM offline hanya tersedia di z14–17; di luar itu cukup vektor+grid.
    const tileZoom = Math.floor(zoom);
    const tileScale = Math.pow(2, zoom - tileZoom);
    const tileScreenSize = TILE_SIZE * tileScale;
    let drawnTiles = 0;
    if (tileZoom >= 14 && tileZoom <= 17) {
      const startX = Math.floor(left / tileScreenSize);
      const endX = Math.floor((left + width) / tileScreenSize);
      const startY = Math.floor(top / tileScreenSize);
      const endY = Math.floor((top + MAP_HEIGHT) / tileScreenSize);
      const maxIndex = 2 ** tileZoom - 1;
      for (let tx = startX; tx <= endX; tx += 1) {
        for (let ty = startY; ty <= endY; ty += 1) {
          if (ty < 0 || ty > maxIndex) continue;
          const wrappedX = ((tx % (maxIndex + 1)) + maxIndex + 1) % (maxIndex + 1);
          const key = `${tileZoom}/${wrappedX}/${ty}`;
          const image = getTile(key);
          if (image) {
            context.drawImage(
              image,
              tx * tileScreenSize - left,
              ty * tileScreenSize - top,
              tileScreenSize,
              tileScreenSize,
            );
            drawnTiles += 1;
          } else {
            ensureTile(key, () => setTilesReady((n) => n + 1));
          }
        }
      }
    }
    if (drawnTiles > 0 && dark) {
      context.fillStyle = 'rgba(5, 8, 15, 0.36)';
      context.fillRect(0, 0, width, MAP_HEIGHT);
    }
    if (drawnTiles === 0) {
      context.strokeStyle = dark ? 'rgba(148, 163, 184, 0.16)' : 'rgba(100, 116, 139, 0.25)';
      for (let ring = 1; ring <= 3; ring += 1) {
        context.beginPath();
        context.arc(width / 2, MAP_HEIGHT / 2, ring * 42, 0, Math.PI * 2);
        context.stroke();
      }
    }

    const markers = [];

    // Layer 1: lingkaran radius semua lokasi (selalu hijau; lebih pekat saat
    // petugas berada di dalam radius).
    for (const place of places) {
      const px = project(place.lng, place.lat, worldSize);
      const x = px.x - left;
      const y = px.y - top;
      const dist = position
        ? distanceMeters(
            { latitude: position.lat, longitude: position.lng },
            { latitude: place.lat, longitude: place.lng },
          )
        : Number.POSITIVE_INFINITY;
      const inside = Boolean(position) && dist <= place.radiusMeters;
      const circleR = Math.max(place.radiusMeters / metersPerPixel, 4);
      const selected = place.id === selectedId;
      context.beginPath();
      context.arc(x, y, circleR, 0, Math.PI * 2);
      context.fillStyle = inside ? 'rgba(16, 185, 129, 0.20)' : 'rgba(16, 185, 129, 0.10)';
      context.fill();
      context.lineWidth = selected ? 2.8 : inside ? 2 : 1.7;
      context.strokeStyle = selected
        ? 'rgba(52, 211, 153, 0.98)'
        : inside
          ? 'rgba(5, 150, 105, 0.92)'
          : 'rgba(16, 185, 129, 0.72)';
      context.stroke();
      markers.push({ place, x, y, inside });
    }

    // Layer 2: pin lokasi + label nama singkat di samping pin.
    const hits = [];
    for (const marker of markers) {
      const { place, x, y, inside } = marker;
      const selected = place.id === selectedId;
      const pinColor = selected ? '#2563ea' : inside ? '#059669' : '#dc2626';
      context.save();
      context.shadowColor = 'rgba(15, 23, 42, 0.4)';
      context.shadowBlur = 6;
      context.beginPath();
      context.arc(x, y, 8, 0, Math.PI * 2);
      context.fillStyle = '#ffffff';
      context.fill();
      context.restore();
      context.beginPath();
      context.arc(x, y, 5.5, 0, Math.PI * 2);
      context.fillStyle = pinColor;
      context.fill();

      const label = place.name.length > 22 ? `${place.name.slice(0, 21)}…` : place.name;
      context.font = 'bold 10px system-ui, sans-serif';
      const textW = context.measureText(label).width;
      const bx = Math.min(width - textW - 10, x + 11);
      const by = Math.max(4, y - 18);
      if (bx > -20 && by < MAP_HEIGHT) {
        context.fillStyle = dark ? 'rgba(10, 18, 32, 0.78)' : 'rgba(255, 255, 255, 0.86)';
        if (typeof context.roundRect === 'function') {
          context.beginPath();
          context.roundRect(bx - 3, by, textW + 6, 13, 4);
          context.fill();
        } else {
          context.fillRect(bx - 3, by, textW + 6, 13);
        }
        context.fillStyle = dark ? '#e2e8f0' : '#0f172a';
        context.textAlign = 'left';
        context.textBaseline = 'middle';
        context.fillText(label, bx, by + 7);
      }
      hits.push({ id: place.id, x, y, r: 20 });
    }
    hitTargetsRef.current = hits;

    // Layer 3: posisi petugas (akurasi + titik biru + radar pulse).
    if (position) {
      const officerPx = project(position.lng, position.lat, worldSize);
      const officerX = officerPx.x - left;
      const officerY = officerPx.y - top;
      const accuracy = Number(position.accuracy) || 0;
      if (accuracy > 0) {
        context.beginPath();
        context.arc(officerX, officerY, Math.max(accuracy / metersPerPixel, 4), 0, Math.PI * 2);
        context.fillStyle = 'rgba(37, 99, 234, 0.14)';
        context.fill();
        context.strokeStyle = 'rgba(37, 99, 234, 0.45)';
        context.lineWidth = 1;
        context.stroke();
      }
      context.save();
      context.shadowColor = 'rgba(15, 23, 42, 0.35)';
      context.shadowBlur = 6;
      context.beginPath();
      context.arc(officerX, officerY, 8, 0, Math.PI * 2);
      context.fillStyle = '#ffffff';
      context.fill();
      context.restore();
      context.beginPath();
      context.arc(officerX, officerY, 5, 0, Math.PI * 2);
      context.fillStyle = '#2563ea';
      context.fill();

      if (pulseOnRef.current) {
        const cycle = (Date.now() % 2400) / 2400;
        for (let k = 0; k < 2; k += 1) {
          const phase = (cycle + k / 2) % 1;
          context.beginPath();
          context.arc(officerX, officerY, 9 + phase * 26, 0, Math.PI * 2);
          context.strokeStyle = `rgba(37, 99, 234, ${(0.5 * (1 - phase)).toFixed(3)})`;
          context.lineWidth = 2;
          context.stroke();
        }
      }
    }

    // Skala jarak di pojok kiri bawah.
    const maxScalePixels = Math.max(0, width - 16);
    const preferredPixels = PREFERRED_SCALE_METERS / metersPerPixel;
    const scale =
      preferredPixels >= 40 && preferredPixels <= maxScalePixels
        ? { meters: PREFERRED_SCALE_METERS, pixels: preferredPixels }
        : pickScale(metersPerPixel);
    const scaleY = MAP_HEIGHT - 14;
    context.strokeStyle = dark ? 'rgba(226, 232, 240, 0.7)' : 'rgba(15, 23, 42, 0.55)';
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(12, scaleY);
    context.lineTo(12 + scale.pixels, scaleY);
    context.stroke();
    context.fillStyle = dark ? 'rgba(226, 232, 240, 0.85)' : 'rgba(15, 23, 42, 0.75)';
    context.font = '10px system-ui, sans-serif';
    context.textAlign = 'left';
    context.textBaseline = 'alphabetic';
    context.fillText(
      scale.meters >= 1000 ? `${scale.meters / 1000} km` : `${scale.meters} m`,
      12,
      scaleY - 5,
    );
  }, [dark, map, places, position, selectedId, tilesReady, width]);

  useEffect(() => {
    drawRef.current = draw;
    draw();
  }, [draw]);

  // Render ulang berkala untuk radar pulse & animasi view.
  useEffect(() => {
    if (!pulseOnRef.current) return undefined;
    let raf = 0;
    let last = 0;
    let alive = true;
    const loop = (now) => {
      if (!alive) return;
      if (!document.hidden && now - last > 50) {
        last = now;
        drawRef.current();
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, []);

  const recenterToUser = () => {
    if (!position) return;
    setSelectedId(null);
    animateViewTo({ lat: position.lat, lng: position.lng, zoom: 16 }, 240);
  };

  const fitAll = () => {
    animateViewTo(
      fitAllView(
        position?.lat ?? places[0]?.lat ?? -2.95,
        position?.lng ?? places[0]?.lng ?? 112.22,
        places,
        width || 360,
        Boolean(position),
      ),
      260,
    );
  };

  const localPoint = (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const startPinch = () => {
    const points = [...pointersRef.current.values()];
    if (points.length < 2) return;
    const [a, b] = points;
    const view = viewRef.current;
    pinchRef.current = {
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      zoom: view.zoom,
      lat: view.lat,
      lng: view.lng,
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2,
    };
    dragRef.current = null;
  };

  const onPointerDown = (event) => {
    const point = localPoint(event);
    pointersRef.current.set(event.pointerId, point);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* abaikan */
    }
    if (pointersRef.current.size === 1) {
      dragRef.current = { x: point.x, y: point.y, moved: false, startView: { ...viewRef.current } };
    } else {
      startPinch();
    }
  };

  const onPointerMove = (event) => {
    const point = localPoint(event);
    if (!pointersRef.current.has(event.pointerId)) return;
    pointersRef.current.set(event.pointerId, point);
    if (pointersRef.current.size >= 2) {
      const pinch = pinchRef.current;
      if (!pinch) {
        startPinch();
        return;
      }
      const points = [...pointersRef.current.values()];
      const [a, b] = points;
      const distance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      const nextZoom = clampZoom(pinch.zoom + Math.log2(distance / pinch.distance), MIN_ZOOM, MAX_ZOOM);
      const ratio = Math.pow(2, nextZoom - pinch.zoom);
      const oldWorld = TILE_SIZE * Math.pow(2, pinch.zoom);
      const newWorld = TILE_SIZE * Math.pow(2, nextZoom);
      const oldCenter = project(pinch.lng, pinch.lat, oldWorld);
      const oldLeft = oldCenter.x - width / 2;
      const oldTop = oldCenter.y - MAP_HEIGHT / 2;
      const anchorWorldX = oldLeft + pinch.midX;
      const anchorWorldY = oldTop + pinch.midY;
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      const newLeft = anchorWorldX * ratio - midX;
      const newTop = anchorWorldY * ratio - midY;
      const center = unproject(newLeft + width / 2, newTop + MAP_HEIGHT / 2, newWorld);
      viewRef.current = { lat: center.lat, lng: center.lng, zoom: nextZoom };
      drawRef.current();
      return;
    }
    const drag = dragRef.current;
    if (!drag) return;
    const dx = point.x - drag.x;
    const dy = point.y - drag.y;
    if (Math.hypot(dx, dy) > 6) drag.moved = true;
    const worldSize = TILE_SIZE * Math.pow(2, drag.startView.zoom);
    const startPx = project(drag.startView.lng, drag.startView.lat, worldSize);
    const center = unproject(startPx.x - dx, startPx.y - dy, worldSize);
    viewRef.current = { lat: center.lat, lng: center.lng, zoom: drag.startView.zoom };
    drawRef.current();
  };

  const endDrag = (event) => {
    const point = localPoint(event);
    const wasSingle = pointersRef.current.size === 1;
    const drag = dragRef.current;
    pointersRef.current.delete(event.pointerId);
    if (pointersRef.current.size === 0) {
      pinchRef.current = null;
      dragRef.current = null;
      if (wasSingle && drag && !drag.moved) {
        const hit = [...hitTargetsRef.current]
          .reverse()
          .find((t) => Math.hypot(t.x - point.x, t.y - point.y) <= t.r);
        if (hit) {
          setSelectedId(hit.id);
          const target = places.find((p) => p.id === hit.id);
          if (target) {
            animateViewTo({ lat: target.lat, lng: target.lng, zoom: focusZoomForPlace(target) }, 240);
          }
        } else {
          setSelectedId(null);
        }
      }
      return;
    }
    const remaining = [...pointersRef.current.values()][0];
    pinchRef.current = null;
    if (remaining) {
      dragRef.current = { x: remaining.x, y: remaining.y, moved: true, startView: { ...viewRef.current } };
    }
  };

  const onWheel = (event) => {
    event.preventDefault();
    const point = localPoint(event);
    const view = viewRef.current;
    const nextZoom = clampZoom(view.zoom - event.deltaY * 0.002, MIN_ZOOM, MAX_ZOOM);
    if (nextZoom === view.zoom) return;
    const oldWorld = TILE_SIZE * Math.pow(2, view.zoom);
    const newWorld = TILE_SIZE * Math.pow(2, nextZoom);
    const oldCenter = project(view.lng, view.lat, oldWorld);
    const oldLeft = oldCenter.x - width / 2;
    const oldTop = oldCenter.y - MAP_HEIGHT / 2;
    const anchorX = oldLeft + point.x;
    const anchorY = oldTop + point.y;
    const ratio = newWorld / oldWorld;
    const center = unproject(
      anchorX * ratio - point.x + width / 2,
      anchorY * ratio - point.y + MAP_HEIGHT / 2,
      newWorld,
    );
    viewRef.current = { lat: center.lat, lng: center.lng, zoom: nextZoom };
    drawRef.current();
  };

  return (
    <div className="card home-map-card">
      <div className="home-map-head">
        <div className="home-map-title">
          <Icon name="pin" size={15} />
          <strong>Peta Lokasi</strong>
        </div>
        <span className={`home-map-status ${status.key}`}>
          <i />
          {status.label}
        </span>
      </div>
      <div className="home-map-canvas-wrap" ref={wrapRef}>
        <canvas
          ref={canvasRef}
          className="home-map-canvas"
          style={{ height: `${MAP_HEIGHT}px` }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onWheel={onWheel}
          role="img"
          aria-label="Peta interaktif lokasi aktif dan area geofence"
        />

        {selectedPlace && (
          <div className="home-map-info">
            <div className="home-map-info-head">
              <div className="home-map-info-who">
                <strong>{selectedPlace.name}</strong>
                {selectedPlace.subtitle && <span>{selectedPlace.subtitle}</span>}
              </div>
              <button
                type="button"
                className="home-map-info-close"
                onClick={() => setSelectedId(null)}
                aria-label="Tutup info lokasi"
              >
                <Icon name="x" size={11} />
              </button>
            </div>
            <div className="home-map-info-body">
              <p>
                Radius: <b>{Math.round(selectedPlace.radiusMeters)} m</b>
              </p>
              <p className="mono">
                {selectedPlace.lat.toFixed(5)}, {selectedPlace.lng.toFixed(5)}
              </p>
              <p>
                Jarak: <b>{formatDistance(selectedDistance)}</b>
              </p>
            </div>
          </div>
        )}

        <div className="home-map-tools">
          <button type="button" className="home-map-focus-btn" onClick={fitAll} title="Fokus semua area">
            Fokus Semua
          </button>
          <button
            type="button"
            className="home-map-icon-btn"
            onClick={recenterToUser}
            disabled={!position}
            aria-label="Fokus ke posisi GPS"
            title={position ? 'Kembali ke posisi GPS' : 'GPS belum tersedia'}
          >
            <Icon name="target" size={16} />
          </button>
        </div>
        <span className="home-map-credit">© OpenStreetMap</span>
      </div>
    </div>
  );
}
