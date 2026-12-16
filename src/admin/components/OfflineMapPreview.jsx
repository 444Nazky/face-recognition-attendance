import { useCallback, useEffect, useRef, useState } from 'react';
import Icon from '../../components/Icon.jsx';
import {
  TILE_SIZE,
  clearFailedTiles,
  ensureTile,
  getTile,
  metersPerPixelAt,
  pickScale,
  project,
} from '../../lib/offlineMap.js';

// Rasio A4 landscape (297 × 210 mm) agar peta tidak gepeng di layar lebar.
const A4_LANDSCAPE_RATIO = 297 / 210;
const MIN_ZOOM = 14;
const MAX_ZOOM = 17;
// Zoom bingkai dibatasi 16 agar konteks sekitar (jalan/label) ikut terlihat;
// pengguna tetap bisa memperbesar manual sampai 17.
const FIT_MAX_ZOOM = 16;

function mapHeight(width) {
  return Math.max(1, Math.round(width / A4_LANDSCAPE_RATIO));
}

function clampZoom(z) {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
}

// Pilih zoom agar lingkaran geofence muat di kanvas dengan margin.
function fitZoom(lat, radiusMeters, width) {
  const span = Math.max(radiusMeters * 2 + 80, 200);
  const height = mapHeight(width);
  const mpp = Math.max(span / height, width > 0 ? span / width : 0);
  const raw = Math.log2(metersPerPixelAt(lat, 0) / mpp);
  return clampZoom(Math.min(Math.round(raw), FIT_MAX_ZOOM));
}

export default function OfflineMapPreview({ sites = [], activeId, radius }) {
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const [width, setWidth] = useState(0);
  const [tilesReady, setTilesReady] = useState(0);
  const [zoomAdjust, setZoomAdjust] = useState(0);
  const panRef = useRef({ x: 0, y: 0 });
  const dragRef = useRef(null);
  const drawRef = useRef(() => {});

  const active = sites.find((s) => s.id === activeId) || sites[0] || null;

  useEffect(() => {
    const node = wrapRef.current;
    if (!node) return;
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
    panRef.current = { x: 0, y: 0 };
    setZoomAdjust(0);
  }, [activeId]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0 || !active) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const height = mapHeight(width);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const zoom = clampZoom(fitZoom(active.lat, radius, width) + zoomAdjust);
    const worldSize = TILE_SIZE * 2 ** zoom;
    const mpp = metersPerPixelAt(active.lat, zoom);

    const center = project(active.lng, active.lat, worldSize);
    const pan = panRef.current;
    const left = center.x - width / 2 + pan.x;
    const top = center.y - height / 2 + pan.y;

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#eef2f6';
    ctx.fillRect(0, 0, width, height);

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
          ensureTile(key, () => setTilesReady((n) => n + 1));
        }
      }
    }

    if (drawn === 0) {
      ctx.strokeStyle = 'rgba(100, 116, 139, 0.35)';
      ctx.lineWidth = 1;
      for (let ring = 1; ring <= 3; ring += 1) {
        ctx.beginPath();
        ctx.arc(width / 2, height / 2, ring * 42, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Titik operasional lain + label (tetap berguna saat ubin OSM kosong)
    ctx.textAlign = 'center';
    for (const site of sites) {
      if (site.id === active.id) continue;
      const p = project(site.lng, site.lat, worldSize);
      const x = p.x - left;
      const y = p.y - top;
      if (x < -80 || y < -20 || x > width + 80 || y > height + 20) continue;
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#64748b';
      ctx.fill();
      ctx.font = '600 10px system-ui, sans-serif';
      ctx.fillStyle = 'rgba(51, 65, 85, 0.9)';
      ctx.fillText(site.name, x, y - 10);
    }

    // Lingkaran geofence titik aktif (hijau = batas area tugas)
    const gx = center.x - left;
    const gy = center.y - top;
    const gr = Math.max(radius / mpp, 3);
    ctx.beginPath();
    ctx.arc(gx, gy, gr, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(16, 185, 129, 0.14)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.setLineDash([7, 5]);
    ctx.strokeStyle = 'rgba(5, 150, 105, 0.9)';
    ctx.stroke();
    ctx.setLineDash([]);

    // Titik biru = posisi titik aktif
    ctx.save();
    ctx.shadowColor = 'rgba(15, 23, 42, 0.35)';
    ctx.shadowBlur = 6;
    ctx.beginPath();
    ctx.arc(gx, gy, 8, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();
    ctx.beginPath();
    ctx.arc(gx, gy, 5, 0, Math.PI * 2);
    ctx.fillStyle = '#2563eb';
    ctx.fill();
    ctx.font = '700 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
    ctx.fillText(active.name, gx, gy - 14);

    // Skala
    const scale = pickScale(mpp);
    const scaleY = height - 14;
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(12, scaleY);
    ctx.lineTo(12 + scale.pixels, scaleY);
    ctx.stroke();
    ctx.fillStyle = 'rgba(15, 23, 42, 0.75)';
    ctx.font = '10px system-ui, sans-serif';
    ctx.fillText(scale.meters >= 1000 ? `${scale.meters / 1000} km` : `${scale.meters} m`, 12, scaleY - 5);
  }, [active, radius, sites, tilesReady, width, zoomAdjust]);

  useEffect(() => {
    drawRef.current = draw;
    draw();
  }, [draw]);

  function recenter() {
    panRef.current = { x: 0, y: 0 };
    setZoomAdjust(0);
    drawRef.current();
  }

  function onPointerDown(e) {
    dragRef.current = { x: e.clientX, y: e.clientY, panX: panRef.current.x, panY: panRef.current.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e) {
    const drag = dragRef.current;
    if (!drag) return;
    panRef.current = { x: drag.panX + (e.clientX - drag.x), y: drag.panY + (e.clientY - drag.y) };
    drawRef.current();
  }

  function endDrag() {
    dragRef.current = null;
  }

  if (!active) return null;

  return (
    <div ref={wrapRef} className="offline-map">
      <canvas
        ref={canvasRef}
        className="offline-map-canvas"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        role="img"
        aria-label={`Pratinjau peta offline ${active.name}`}
      />
      <span className="offline-map-badge">Peta offline</span>
      <div className="offline-map-tools">
        <button type="button" className="icon-btn" onClick={() => setZoomAdjust((z) => clampZoom(fitZoom(active.lat, radius, width) + z + 1) - fitZoom(active.lat, radius, width))} aria-label="Perbesar peta"><Icon name="plus" size={15} /></button>
        <button type="button" className="icon-btn" onClick={() => setZoomAdjust((z) => clampZoom(fitZoom(active.lat, radius, width) + z - 1) - fitZoom(active.lat, radius, width))} aria-label="Perkecil peta"><Icon name="minus" size={15} /></button>
        <button type="button" className="icon-btn" onClick={recenter} aria-label="Pusatkan ke titik aktif"><Icon name="target" size={15} /></button>
      </div>
      <span className="offline-map-credit">© OpenStreetMap</span>
    </div>
  );
}
