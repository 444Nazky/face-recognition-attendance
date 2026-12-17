import { useEffect, useState } from 'react';
import Icon from '../../components/Icon.jsx';
import OfflineMapPreview from '../components/OfflineMapPreview.jsx';
import {
  fetchGeofenceEnabled,
  fetchLocationsFromServer,
  getLocations,
  saveGeofenceEnabled,
  isValidCoord,
  parseGmapsUrl,
  saveLocations,
  saveLocationsToServer,
  uid,
} from '../../lib/office.js';

const MIN_RADIUS = 20;
const MAX_RADIUS = 200;

function clampRadius(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 100;
  return Math.min(MAX_RADIUS, Math.max(MIN_RADIUS, Math.round(n)));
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
  const [modal, setModal] = useState(null); // {mode:'create'} | {mode:'edit', site}
  const [radiusDraft, setRadiusDraft] = useState(null);
  const [geofenceOn, setGeofenceOn] = useState(true);
  const [geofenceSaving, setGeofenceSaving] = useState(false);

  const active = locations.find((l) => l.active) || locations[0];
  const shownRadius = radiusDraft ?? active?.radius ?? 100;

  useEffect(() => {
    let alive = true;
    fetchLocationsFromServer()
      .then((list) => {
        if (!alive) return;
        if (list.length) {
          setLocations(list);
          saveLocations(list);
          return;
        }
        // Titik yang sudah didaftarkan di dashboard sebelum data server ada
        // dikirim sekali agar aplikasi mobile ikut menerimanya.
        const local = getLocations();
        if (!local.length) return;
        saveLocationsToServer(local)
          .then((saved) => {
            if (!alive) return;
            setLocations(saved);
            saveLocations(saved);
          })
          .catch(() => {
            // tetap memakai cache lokal bila server tidak bisa diakses
          });
      })
      .catch(() => {
        // tetap memakai cache lokal bila server tidak bisa diakses
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    fetchGeofenceEnabled()
      .then((enabled) => {
        if (alive) setGeofenceOn(enabled);
      })
      .catch(() => {
        // biarkan default aktif bila server tidak bisa diakses
      });
    return () => {
      alive = false;
    };
  }, []);

  async function toggleGeofence() {
    if (geofenceSaving) return;
    const next = !geofenceOn;
    setGeofenceOn(next);
    setGeofenceSaving(true);
    try {
      const saved = await saveGeofenceEnabled(next);
      setGeofenceOn(saved);
      notify(
        saved
          ? 'Geofencing aktif: absensi dibatasi radius kantor.'
          : 'Geofencing nonaktif: mode testing tanpa cek lokasi.',
        'success'
      );
    } catch (err) {
      setGeofenceOn(!next);
      notify(`Gagal mengubah geofencing: ${err.message}`, 'error');
    } finally {
      setGeofenceSaving(false);
    }
  }

  function persist(next) {
    setLocations(next);
    saveLocations(next);
    setRadiusDraft(null);
    saveLocationsToServer(next).catch((err) => notify(`Gagal menyimpan lokasi: ${err.message}`, 'error'));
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
      <div>
        <div className="card card-pad panel">
          <h3>Lokasi &amp; geofence</h3>
          <p className="panel-sub">{locations.length} titik operasional · {userCount} karyawan terdaftar</p>
          <div className="geofence-toggle-row">
            <div>
              <strong>Geofencing {geofenceOn ? 'aktif' : 'nonaktif'}</strong>
              <span>
                {geofenceOn
                  ? 'Absensi mobile dibatasi radius titik kantor.'
                  : 'Mode testing developer: absensi bisa dilakukan tanpa cek lokasi.'}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={geofenceOn}
              aria-label="Nyalakan atau matikan geofencing"
              className={`switch${geofenceOn ? ' on' : ''}`}
              onClick={toggleGeofence}
              disabled={geofenceSaving}
            >
              <span />
            </button>
          </div>
          <div className="sites-layout">
            <div className="sites-map-col">
              <OfflineMapPreview sites={locations} activeId={active?.id} radius={clampRadius(shownRadius)} />
              <p className="panel-sub" style={{ marginTop: 8 }}>Titik biru = titik aktif, lingkaran hijau = batas geofence {clampRadius(shownRadius)} m.</p>
            </div>
            <aside className="sites-side">
              {active && (
                <div className="sites-active-card">
                  <div className="sites-active-top">
                    <span className="dot ok" />
                    <span>Titik aktif</span>
                    <span className="radius-badge">{clampRadius(shownRadius)} m</span>
                  </div>
                  <div className="sites-active-name">
                    <strong>{active.name}</strong>
                    <span className="mono">{Number(active.lat).toFixed(6)}, {Number(active.lng).toFixed(6)}</span>
                  </div>
                  <div>
                    <label style={{ fontSize: 11, color: 'var(--mut)' }}>Radius geofence ({MIN_RADIUS}–{MAX_RADIUS} m)</label>
                    <input type="range" className="radius-slider" min={MIN_RADIUS} max={MAX_RADIUS} step={5} value={clampRadius(shownRadius)} onChange={(e) => setRadiusDraft(Number(e.target.value))} aria-label="Radius geofence" />
                    {radiusDraft != null && radiusDraft !== active.radius && (
                      <button type="button" className="btn primary sm" style={{ marginTop: 8 }} onClick={applyRadius}><Icon name="check" size={13} /> Terapkan radius {clampRadius(shownRadius)} m</button>
                    )}
                  </div>
                </div>
              )}
              <div className="sites-registered-head">
                <strong>Titik geofencing terdaftar</strong>
                <span className="radius-badge">{locations.length} titik</span>
              </div>
              <div className="site-list">
                {locations.map((l) => (
                  <div key={l.id} className={`site-item${l.id === active?.id ? ' active' : ''}`}>
                    <div className="grow">
                      <div className="sites-item-title">
                        <strong>{l.name}</strong>
                        {l.id === active?.id && <span className="geo-active-badge">Aktif</span>}
                      </div>
                      <span className="mono">{Number(l.lat).toFixed(4)}, {Number(l.lng).toFixed(4)}</span>
                    </div>
                    <span className="radius-badge">{l.radius} m</span>
                    <button type="button" className="btn sm ghost" onClick={() => { setActiveSite(l.id); setModal({ mode: 'edit', site: l }); }}><Icon name="target" size={13} /> Geofence</button>
                    <button type="button" className="btn sm danger" onClick={() => removeSite(l.id)} title="Hapus lokasi"><Icon name="trash" size={13} /></button>
                  </div>
                ))}
              </div>
              <button type="button" className="btn primary" onClick={() => setModal({ mode: 'create' })}><Icon name="plus" size={14} /> Tambah Lokasi</button>
            </aside>
          </div>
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
