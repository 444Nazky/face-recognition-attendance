import { useMemo, useState } from 'react';
import Icon from '../../components/Icon.jsx';
import {
  getLocations,
  getShifts,
  isValidCoord,
  parseGmapsUrl,
  saveLocations,
  saveShifts,
  uid,
} from '../../lib/office.js';

const MIN_RADIUS = 20;
const MAX_RADIUS = 200;

function clampRadius(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 100;
  return Math.min(MAX_RADIUS, Math.max(MIN_RADIUS, Math.round(n)));
}

// Peta skematis: titik operasional digambar pada grid, radius aktif
// diskalakan("1 m = 0,9 px") dan berubah mengikuti slider radius.
function GeoMap({ locations, activeId, radius }) {
  const W = 640;
  const H = 380;
  const pts = useMemo(() => {
    const lats = locations.map((l) => l.lat);
    const lngs = locations.map((l) => l.lng);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats, minLat + 0.0001);
    const minLng = Math.min(...lngs);
    const maxLng = Math.max(...lngs, minLng + 0.0001);
    const pad = 60;
    return locations.map((l) => ({
      ...l,
      x: pad + ((l.lng - minLng) / (maxLng - minLng)) * (W - pad * 2),
      y: pad + (1 - (l.lat - minLat) / (maxLat - minLat)) * (H - pad * 2),
    }));
  }, [locations]);
  const active = pts.find((p) => p.id === activeId) || pts[0];
  const pxPerMeter = 0.9;

  return (
    <svg className="geo-map" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Peta geofence operasional">
      {Array.from({ length: 7 }, (_, i) => (
        <line key={`v${i}`} x1={(W / 6) * i} y1="0" x2={(W / 6) * i} y2={H} stroke="var(--line)" strokeWidth="1" />
      ))}
      {Array.from({ length: 5 }, (_, i) => (
        <line key={`h${i}`} x1="0" y1={(H / 4) * i} x2={W} y2={(H / 4) * i} stroke="var(--line)" strokeWidth="1" />
      ))}
      {active && (
        <circle cx={active.x} cy={active.y} r={clampRadius(radius) * pxPerMeter} fill="rgba(37,99,235,0.10)" stroke="var(--primary)" strokeWidth="2" strokeDasharray="7 5" />
      )}
      {pts.map((p) => (
        <g key={p.id}>
          <circle cx={p.x} cy={p.y} r={p.id === active?.id ? 8 : 6} fill={p.id === active?.id ? 'var(--primary)' : 'var(--mut)'} />
          <text x={p.x} y={p.y - 14} textAnchor="middle" fontSize="11" fontWeight="600" fill="var(--ink)">{p.name}</text>
          <text x={p.x} y={p.y + 22} textAnchor="middle" fontSize="9" fill="var(--mut)" fontFamily="ui-monospace,monospace">{Number(p.lat).toFixed(4)}, {Number(p.lng).toFixed(4)}</text>
        </g>
      ))}
    </svg>
  );
}

function SiteModal({ initial, onClose, onSave }) {
  const [gmaps, setGmaps] = useState('');
  const [parseState, setParseState] = useState(null); // {ok, lat, lng} | {ok:false}
  const [name, setName] = useState(initial?.name || '');
  const [lat, setLat] = useState(initial?.lat ?? '');
  const [lng, setLng] = useState(initial?.lng ?? '');
  const [radius, setRadius] = useState(initial?.radius ?? 100);
  const [note, setNote] = useState(initial?.note || '');
  const [error, setError] = useState('');

  function handleGmaps(value) {
    setGmaps(value);
    if (!value.trim()) {
      setParseState(null);
      return;
    }
    const parsed = parseGmapsUrl(value);
    if (parsed && isValidCoord(parsed.lat, parsed.lng)) {
      setParseState({ ok: true, lat: parsed.lat, lng: parsed.lng });
      setLat(parsed.lat);
      setLng(parsed.lng);
    } else {
      setParseState({ ok: false });
    }
  }

  function handleSave() {
    const la = Number(lat);
    const ln = Number(lng);
    if (!name.trim()) {
      setError('Nama lokasi wajib diisi.');
      return;
    }
    if (!isValidCoord(la, ln)) {
      setError('Koordinat tidak valid. Tempel link Google Maps atau isi latitude/longitude manual.');
      return;
    }
    onSave({ name: name.trim(), lat: la, lng: ln, radius: clampRadius(radius), note: note.trim() });
  }

  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-narrow" role="dialog" aria-modal="true">
        <div className="modal-head">
          <div><h3>{initial ? 'Ubah titik geofence' : 'Tambah titik geofence'}</h3><p>Kelola lokasi operasional Karyamas Plantation</p></div>
          <button className="icon-btn" type="button" onClick={onClose} aria-label="Tutup"><Icon name="x" size={16} /></button>
        </div>
        <div className="modal-body">
          {initial && (
            <div className="geo-summary">
              <strong>{initial.name}</strong>
              <span className="mono">{Number(initial.lat).toFixed(6)}, {Number(initial.lng).toFixed(6)} · radius {initial.radius} m</span>
            </div>
          )}
          <div className="field-group">
            <label>Link Google Maps (otomatis isi koordinat)</label>
            <div className="input"><Icon name="pin" size={14} /><input value={gmaps} onChange={(e) => handleGmaps(e.target.value)} placeholder="Tempel link maps.../@lat,lng atau ?q=lat,lng" spellCheck="false" /></div>
            {parseState?.ok && <p className="hint-ok">Koordinat terdeteksi: {parseState.lat}, {parseState.lng}</p>}
            {parseState && !parseState.ok && <p className="hint-err">Link tidak mengandung koordinat yang valid.</p>}
          </div>
          <div className="form-grid" style={{ marginTop: 12 }}>
            <div className="field-group"><label>Nama lokasi</label><div className="input"><Icon name="pin" size={14} /><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Kantor Kebun Induk" /></div></div>
            <div className="field-group"><label>Radius (meter)</label><div className="input"><Icon name="target" size={14} /><input type="number" min={MIN_RADIUS} max={MAX_RADIUS} value={radius} onChange={(e) => setRadius(e.target.value)} /></div></div>
            <div className="field-group"><label>Latitude</label><div className="input"><input className="mono" value={lat} onChange={(e) => setLat(e.target.value)} placeholder="-2.9547" inputMode="decimal" /></div></div>
            <div className="field-group"><label>Longitude</label><div className="input"><input className="mono" value={lng} onChange={(e) => setLng(e.target.value)} placeholder="112.2214" inputMode="decimal" /></div></div>
          </div>
          <div className="field-group" style={{ marginTop: 12 }}><label>Keterangan (opsional)</label><div className="input"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Contoh: area apel pagi" /></div></div>
          {error && <p className="form-error">{error}</p>}
          <div className="modal-actions">
            <button type="button" className="btn ghost" onClick={onClose}>Batal</button>
            <button type="button" className="btn primary" onClick={handleSave}><Icon name="check" size={14} /> Simpan Lokasi</button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function SitesPage({ userCount, notify }) {
  const [locations, setLocations] = useState(getLocations);
  const [shifts, setShifts] = useState(getShifts);
  const [modal, setModal] = useState(null); // {mode:'create'} | {mode:'edit', site}
  const [radiusDraft, setRadiusDraft] = useState(null);

  const active = locations.find((l) => l.active) || locations[0];
  const shownRadius = radiusDraft ?? active?.radius ?? 100;

  function persist(next) {
    setLocations(next);
    saveLocations(next);
    setRadiusDraft(null);
  }

  function setActiveSite(id) {
    persist(locations.map((l) => ({ ...l, active: l.id === id })));
  }

  function applyRadius() {
    if (!active) return;
    persist(locations.map((l) => (l.id === active.id ? { ...l, radius: clampRadius(shownRadius) } : l)));
    notify(`Radius ${active.name} diubah menjadi ${clampRadius(shownRadius)} m.`, 'success');
  }

  function removeSite(id) {
    const target = locations.find((l) => l.id === id);
    if (!window.confirm(`Hapus lokasi "${target?.name}"?`)) return;
    const next = locations.filter((l) => l.id !== id);
    if (next.length && !next.some((l) => l.active)) next[0].active = true;
    persist(next);
  }

  function saveSite(values) {
    if (modal?.mode === 'edit') {
      persist(locations.map((l) => (l.id === modal.site.id ? { ...l, ...values } : l)));
      notify('Titik geofence diperbarui.', 'success');
    } else {
      const site = { id: uid('loc'), active: locations.length === 0, ...values };
      persist([...locations, site]);
      notify('Titik geofence ditambahkan.', 'success');
    }
    setModal(null);
  }

  return (
    <>
      <div className="geo-grid">
        <div className="card card-pad panel">
          <h3>Lokasi &amp; geofence</h3>
          <p className="panel-sub">{locations.length} titik operasional · {userCount} karyawan terdaftar</p>
          <div style={{ marginTop: 12 }}>
            <GeoMap locations={locations} activeId={active?.id} radius={shownRadius} />
          </div>
          {active && (
            <div style={{ marginTop: 12 }}>
              <div className="status-row"><span className="dot ok" /> Titik aktif <strong style={{ marginLeft: 4 }}>{active.name}</strong><span className="radius-badge">{clampRadius(shownRadius)} m</span></div>
              <div className="status-row"><span className="mono" style={{ fontSize: 11 }}>{Number(active.lat).toFixed(6)}, {Number(active.lng).toFixed(6)}</span></div>
              <div style={{ marginTop: 8 }}>
                <label style={{ fontSize: 11, color: 'var(--mut)' }}>Radius geofence ({MIN_RADIUS}–{MAX_RADIUS} m)</label>
                <input type="range" className="radius-slider" min={MIN_RADIUS} max={MAX_RADIUS} step={5} value={clampRadius(shownRadius)} onChange={(e) => setRadiusDraft(Number(e.target.value))} aria-label="Radius geofence" />
                {radiusDraft != null && radiusDraft !== active.radius && (
                  <button type="button" className="btn primary sm" style={{ marginTop: 8 }} onClick={applyRadius}><Icon name="check" size={13} /> Terapkan radius {clampRadius(shownRadius)} m</button>
                )}
              </div>
            </div>
          )}
          <div className="site-list">
            {locations.map((l) => (
              <div key={l.id} className={`site-item${l.id === active?.id ? ' active' : ''}`}>
                <div className="grow">
                  <strong>{l.name}</strong>
                  <span className="mono">{Number(l.lat).toFixed(4)}, {Number(l.lng).toFixed(4)}</span>
                </div>
                <span className="radius-badge">{l.radius} m</span>
                <button type="button" className="btn sm ghost" onClick={() => { setActiveSite(l.id); setModal({ mode: 'edit', site: l }); }}><Icon name="target" size={13} /> Geofence</button>
                <button type="button" className="btn sm danger" onClick={() => removeSite(l.id)} title="Hapus lokasi"><Icon name="trash" size={13} /></button>
              </div>
            ))}
          </div>
          <button type="button" className="btn primary" style={{ marginTop: 12 }} onClick={() => setModal({ mode: 'create' })}><Icon name="plus" size={14} /> Tambah Lokasi</button>
        </div>

        <div className="card card-pad panel">
          <h3>Shift kerja</h3>
          <p className="panel-sub">Jadwal dan toleransi keterlambatan</p>
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="table">
              <thead><tr><th>Shift</th><th>Masuk</th><th>Pulang</th><th>Toleransi</th></tr></thead>
              <tbody>
                {shifts.map((s) => (
                  <tr key={s.id}>
                    <td><strong>{s.name}</strong></td>
                    <td className="num">{s.start}</td>
                    <td className="num">{s.end}</td>
                    <td className="num">{s.tolerance} mnt</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="panel-sub" style={{ marginTop: 12 }}>Penetapan shift per karyawan menyusul setelah kolom shift tersedia di data karyawan.</p>
        </div>
      </div>

      {modal && (
        <SiteModal
          key={modal.mode + (modal.site?.id || 'new')}
          initial={modal.mode === 'edit' ? modal.site : null}
          onClose={() => setModal(null)}
          onSave={saveSite}
        />
      )}
    </>
  );
}
