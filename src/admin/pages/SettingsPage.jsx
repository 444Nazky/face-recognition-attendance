import { useState } from 'react';
import Icon from '../../components/Icon.jsx';
import { getEndpoint, setEndpoint } from '../../lib/store.js';

export default function SettingsPage({ notify, session }) {
  const [endpoint, setEndpointState] = useState(getEndpoint());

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
    <div>
      <div className="card card-pad panel">
        <h3>Sesi Admin</h3>
        <p className="panel-sub">Login sebagai {session?.admin?.email} ({session?.admin?.role}). Sesi berakhir: {session?.expiresAt || '—'}. Cookie sesi HttpOnly/SameSite=Strict; produksi wajib HTTPS.</p>
      </div>

      <div className="card card-pad panel" style={{ marginTop: 12 }}>
        <h3>Server &amp; API</h3>
        <p className="panel-sub">Endpoint yang dipakai aplikasi mobile dan dashboard ini</p>
        <div className="field-group" style={{ marginTop: 12 }}>
          <label>Endpoint API</label>
          <div className="input"><Icon name="server" size={14} /><input value={endpoint} onChange={(e) => setEndpointState(e.target.value)} placeholder="http://192.168.1.123:8081/api" spellCheck="false" /></div>
        </div>
        <button type="button" className="btn primary" style={{ marginTop: 12 }} onClick={saveEndpoint}><Icon name="check" size={14} /> Simpan Endpoint</button>
      </div>
    </div>
  );
}
