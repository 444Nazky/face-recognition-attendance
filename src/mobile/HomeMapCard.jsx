import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../components/Icon.jsx';
import {
  TILE_SIZE,
  clearFailedTiles,
  ensureTile,
  getTile,
  metersPerPixelAt,
  project,
} from '../lib/offlineMap.js';
import { distanceMeters, getCurrentCoordinates } from '../lib/geo.js';

const MIN_ZOOM = 14;
const MAX_ZOOM = 17;
const MAP_HEIGHT = 190;
const POSITION_REFRESH_MS = 8000;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function validSites(locations) {
  return (Array.isArray(locations) ? locations : []).filter((site) => {
    if (!site) return false;
    const lat = Number(site.lat);
    const lng = Number(site.lng);
    return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  });
}

function fitView(fences, position, width, height) {
  const points = [];
  for (const site of fences) {
    const lat = Number(site.lat);
    const lng = Number(site.lng);
    const radius = Math.max(Number(site.radius) || 100, 40);
    const dLat = radius / 111320;
    const dLng = radius / (111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
    points.push({ lat: lat + dLat, lng: lng + dLng }, { lat: lat - dLat, lng: lng - dLng });
  }
  if (position) {
    const accuracy = Math.max(Number(position.accuracy) || 0, 25);
    const dLat = accuracy / 111320;
    const dLng = accuracy / (111320 * Math.max(0.2, Math.cos((position.lat * Math.PI) / 180)));
    points.push(
      { lat: position.lat + dLat, lng: position.lng + dLng },
      { lat: position.lat - dLat, lng: position.lng - dLng }
    );
  }
  if (!points.length || width <= 0 || height <= 0) return null;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const point of points) {
    minLat = Math.min(minLat, point.lat);
    maxLat = Math.max(maxLat, point.lat);
    minLng = Math.min(minLng, point.lng);
    maxLng = Math.max(maxLng, point.lng);
  }
  const lat = (minLat + maxLat) / 2;
  const lng = (minLng + maxLng) / 2;
  const pad = 18;
  for (let zoom = MAX_ZOOM; zoom >= MIN_ZOOM; zoom -= 1) {
    const worldSize = TILE_SIZE * 2 ** zoom;
    const a = project(minLng, maxLat, worldSize);
    const b = project(maxLng, minLat, worldSize);
    if (Math.abs(b.x - a.x) <= width - pad * 2 && Math.abs(b.y - a.y) <= height - pad * 2) {
      return { lat, lng, zoom };
    }
  }
  return { lat, lng, zoom: MIN_ZOOM };
}

export default function HomeMapCard({ locations = [] }) {
  const wrapRef = useRef(null);
  const canvasRef = useRef(null);
  const canvasSizeRef = useRef({ width: 0, height: 0 });
  const viewRef = useRef(null);
  const fittedPositionRef = useRef(false);
  const fittedFenceRef = useRef(false);
  const [width, setWidth] = useState(0);
  const [view, setView] = useState(null);
  const [position, setPosition] = useState(null);
  const [positionLoaded, setPositionLoaded] = useState(false);
  const [tileTick, setTileTick] = useState(0);

  const sites = useMemo(() => validSites(locations), [locations]);
  const fences = useMemo(() => {
    const active = sites.filter((site) => site.active !== false && site.active !== 0);
    return active.length ? active : sites;
  }, [sites]);

  const fenceState = useMemo(
    () => fences.map((site) => {
      const inside = position
        ? distanceMeters(position.lat, position.lng, Number(site.lat), Number(site.lng)) <= Number(site.radius || 0)
        : null;
      return { site, inside };
    }),
    [fences, position]
  );

  const status = useMemo(() => {
    if (!fences.length) return { key: 'empty', label: 'Area belum diatur' };
    if (!position) return { key: 'waiting', label: 'Mencari lokasi...' };
    return fenceState.some((item) => item.inside)
      ? { key: 'inside', label: 'Di dalam area' }
      : { key: 'outside', label: 'Di luar area' };
  }, [fences.length, position, fenceState]);

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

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

  const refreshPosition = useCallback(async () => {
    const coords = await getCurrentCoordinates({ timeoutMs: 5000, maximumAgeMs: 10000 }).catch(() => null);
    if (coords) setPosition(coords);
    setPositionLoaded(true);
    return coords;
  }, []);

  useEffect(() => {
    let mounted = true;
    const load = async () => {
      const coords = await getCurrentCoordinates({ timeoutMs: 5000, maximumAgeMs: 15000 }).catch(() => null);
      if (!mounted) return;
      if (coords) setPosition(coords);
      setPositionLoaded(true);
    };
    load();
    const id = setInterval(load, POSITION_REFRESH_MS);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      mounted = false;
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    fittedPositionRef.current = false;
    fittedFenceRef.current = false;
  }, [locations]);

  useEffect(() => {
    if (width <= 0) return;
    if (position && !fittedPositionRef.current) {
      const next = fitView(fences, position, width, MAP_HEIGHT);
      if (next) {
        setView(next);
        fittedPositionRef.current = true;
        fittedFenceRef.current = true;
      }
      return;
    }
    if (!fittedFenceRef.current && fences.length) {
      const next = fitView(fences, null, width, MAP_HEIGHT);
      if (next) {
        setView(next);
        fittedFenceRef.current = true;
      }
    }
  }, [width, fences, position]);

  useEffect(() => {
    const retry = () => {
      clearFailedTiles();
      setTileTick((n) => n + 1);
    };
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, []);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const height = MAP_HEIGHT;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    canvasSizeRef.current = { width, height };

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#0b1120';
    ctx.fillRect(0, 0, width, height);

    const current = viewRef.current;
    if (!current) return;
    const zoom = clamp(current.zoom, MIN_ZOOM, MAX_ZOOM);
    const worldSize = TILE_SIZE * 2 ** zoom;
    const mpp = metersPerPixelAt(current.lat, zoom);
    const center = project(current.lng, current.lat, worldSize);
    const left = center.x - width / 2;
    const top = center.y - height / 2;

    const startX = Math.floor(left / TILE_SIZE);
    const endX = Math.floor((left + width) / TILE_SIZE);
    const startY = Math.floor(top / TILE_SIZE);
    const endY = Math.floor((top + height) / TILE_SIZE);
    const maxIndex = 2 ** zoom - 1;
    let drawn = 0;
    for (let tx = startX; tx <= endX; tx += 1) {
      for (let ty = startY; ty <= endY; ty += 1) {
        if (ty < 0 || ty > maxIndex) continue;
        const wrappedX = ((tx % (maxIndex + 1)) + maxIndex + 1) % (maxIndex + 1);
        const key = `${zoom}/${wrappedX}/${ty}`;
        const image = getTile(key);
        if (image) {
          ctx.drawImage(image, tx * TILE_SIZE - left, ty * TILE_SIZE - top, TILE_SIZE, TILE_SIZE);
          drawn += 1;
        } else {
          ensureTile(key, () => setTileTick((n) => n + 1));
        }
      }
    }

    // Selubung navy agar peta menyatu dengan tema gelap, tanpa menghilangkan jalan/label.
    ctx.fillStyle = drawn > 0 ? 'rgba(11, 17, 32, 0.56)' : '#0b1120';
    ctx.fillRect(0, 0, width, height);
    if (drawn === 0) {
      ctx.strokeStyle = 'rgba(30, 41, 59, 0.9)';
      ctx.lineWidth = 1;
      for (let ring = 1; ring <= 3; ring += 1) {
        ctx.beginPath();
        ctx.arc(width / 2, height / 2, ring * 42, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Lingkaran radius geofence + label nama area.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const item of fenceState) {
      const site = item.site;
      const point = project(Number(site.lng), Number(site.lat), worldSize);
      const x = point.x - left;
      const y = point.y - top;
      const radiusPx = Math.max(Number(site.radius) / mpp, 4);
      const color = !position ? '#94a3b8' : item.inside ? '#10b981' : '#ef4444';
      const fill = !position ? 'rgba(148, 163, 184, 0.10)' : item.inside ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.12)';
      ctx.beginPath();
      ctx.arc(x, y, radiusPx, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 5]);
      ctx.strokeStyle = color;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();

      const label = String(site.name || 'Area geofence').slice(0, 28);
      ctx.font = '600 10px system-ui, -apple-system, sans-serif';
      const textWidth = ctx.measureText(label).width;
      const lx = clamp(x - textWidth / 2 - 6, 6, Math.max(6, width - textWidth - 12));
      const ly = clamp(y - radiusPx - 22, 6, height - 22);
      ctx.fillStyle = 'rgba(11, 17, 32, 0.82)';
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') ctx.roundRect(lx, ly, textWidth + 12, 18, 9);
      else ctx.rect(lx, ly, textWidth + 12, 18);
      ctx.fill();
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(label, lx + (textWidth + 12) / 2, ly + 9.5);
    }

    // Titik biru pengguna + lingkaran akurasi GPS.
    if (position) {
      const point = project(position.lng, position.lat, worldSize);
      const x = point.x - left;
      const y = point.y - top;
      const accuracyPx = Math.max((Number(position.accuracy) || 0) / mpp, 6);
      ctx.beginPath();
      ctx.arc(x, y, accuracyPx, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(37, 99, 235, 0.16)';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(96, 165, 250, 0.55)';
      ctx.stroke();
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
      ctx.shadowBlur = 6;
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = '#2563eb';
      ctx.fill();
    }

    if (drawn > 0) {
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.font = '9px system-ui, -apple-system, sans-serif';
      ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
      ctx.fillText('© OpenStreetMap', 8, height - 6);
    }
  }, [width, view, fenceState, position, tileTick]);

  useEffect(() => {
    draw();
  }, [draw, tileTick]);

  function focusAll() {
    const next = fitView(fences, position, width, MAP_HEIGHT);
    if (next) setView(next);
  }

  async function focusMe() {
    const coords = (await refreshPosition()) || position;
    if (coords) setView({ lat: coords.lat, lng: coords.lng, zoom: MAX_ZOOM });
  }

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
        <canvas ref={canvasRef} className="home-map-canvas" role="img" aria-label="Peta lokasi offline" />
        {!view && positionLoaded && (
          <div className="home-map-empty">
            {fences.length ? 'Memuat peta...' : 'Belum ada lokasi geofence'}
          </div>
        )}
        <div className="home-map-tools">
          <button type="button" className="home-map-focus-btn" onClick={focusAll}>
            Fokus Semua
          </button>
          <button type="button" className="home-map-icon-btn" onClick={focusMe} aria-label="Fokus ke posisi GPS">
            <Icon name="target" size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}
