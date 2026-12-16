import { useState } from 'react';
import Icon from '../../components/Icon.jsx';
import { getOfficeSettings, saveOfficeSettings } from '../../lib/office.js';
import { getEndpoint, setEndpoint } from '../../lib/store.js';

function Toggle({ on, onChange, label, desc }) {
  return (
    <div className="switch-row">
      <div className="grow"><strong>{label}</strong><p>{desc}</p></div>
      <button type="button" role="switch" aria-checked={on} aria-label={label} className={`switch${on ? ' on' : ''}`} onClick={() => onChange(!on)}><i /></button>
    </div>
  );
}

export default function SettingsPage({ notify }) {
  const [settings, setSettings] = useState(getOfficeSettings);
  const [endpoint, setEndpointState] = useState(getEndpoint());

  function patch(next) {
    setSettings(saveOfficeSettings(next));
  }

  function saveEndpoint() {
    try {
      const normalized = endpoint.trim().replace(/\/+$/, '');
      const final = /\/api$/i.test(normalized) ? normalized : `${normalized}/api`;
      setEndpoint(final);
      setEndpointState(final);
      notify('Endpoint API disimpan untuk aplikasi ini.', 'success');
    } catch (err) {
      notify(`Gagal menyimpan endpoint: ${err.message}`, 'error');
    }
  }

  return (
    <div className="grid-2 equal">
      <div className="card card-pad panel">
        <h3>Server &amp; API</h3>
        <p className="panel-sub">Endpoint yang dipakai aplikasi mobile dan dashboard ini</p>
        <div className="field-group" style={{ marginTop: 12 }}>
          <label>Endpoint API</label>
          <div className="input"><Icon name="server" size={14} /><input value={endpoint} onChange={(e) => setEndpointState(e.target.value)} placeholder="http://192.168.1.123:8081/api" spellCheck="false" /></div>
        </div>
        <button type="button" className="btn primary" style={{ marginTop: 12 }} onClick={saveEndpoint}><Icon name="check" size={14} /> Simpan Endpoint</button>
        <div className="field-group" style={{ marginTop: 16 }}>
          <label>Jam masuk acuan &amp; toleransi</label>
          <div className="filter-grid">
            <div className="input" style={{ maxWidth: 160 }}><input type="time" value={settings.shiftStart} onChange={(e) => patch({ shiftStart: e.target.value })} /></div>
            <div className="input" style={{ maxWidth: 160 }}><input type="number" min={0} max={120} value={settings.toleranceMinutes} onChange={(e) => patch({ toleranceMinutes: Number(e.target.value) })} aria-label="Toleransi menit" /></div>
            <span className="panel-sub">menit toleransi</span>
          </div>
        </div>
      </div>

      <div className="card card-pad panel">
        <h3>Keamanan absensi</h3>
        <p className="panel-sub">Preferensi tersimpan di perangkat ini untuk diterapkan aplikasi</p>
        <div style={{ marginTop: 8 }}>
          <Toggle on={settings.deviceBinding} onChange={(v) => patch({ deviceBinding: v })} label="Device binding" desc="Akun hanya bisa absen dari perangkat yang ditautkan" />
          <Toggle on={settings.fakeGpsDetection} onChange={(v) => patch({ fakeGpsDetection: v })} label="Deteksi fake GPS" desc="Tolak absen bila lokasi terindikasi palsu" />
          <Toggle on={settings.livenessDetection} onChange={(v) => patch({ livenessDetection: v })} label="Liveness detection" desc="Pastikan wajah live saat pemindaian, bukan foto" />
          <Toggle on={settings.selfieProof} onChange={(v) => patch({ selfieProof: v })} label="Selfie bukti kehadiran" desc="Simpan foto selfie setiap absen masuk dan pulang" />
        </div>
      </div>
    </div>
  );
}
