import { useEffect, useState } from 'react';
import Icon from '../../components/Icon.jsx';
import { adminApi } from '../../lib/ts/adminApi.ts';

export default function DevicesPage({ canManage, notify, onChanged }) {
  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [ttl, setTtl] = useState('');
  const [savingTtl, setSavingTtl] = useState(false);

  async function load() {
    setLoading(true); setError('');
    try {
      const [d, s] = await Promise.all([adminApi.listDevices(), adminApi.settings()]);
      setDevices(d.devices || []);
      setTtl(String(s.configuredOfflineTtlHours ?? s.offlineTtlHours ?? 72));
    } catch (err) { setError(err.message); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []);

  async function approve(id) {
    try { await adminApi.approveDevice(id); notify('Perangkat disetujui.', 'success'); await load(); onChanged?.(); }
    catch (err) { notify(`Gagal approve: ${err.message}`, 'error'); }
  }
  async function revoke(id) {
    if (!window.confirm(`Revoke perangkat ${id}?`)) return;
    try { await adminApi.revokeDevice(id, 'revoked via dashboard'); notify('Perangkat dicabut.', 'success'); await load(); onChanged?.(); }
    catch (err) { notify(`Gagal revoke: ${err.message}`, 'error'); }
  }
  async function saveTtl(e) {
    e.preventDefault();
    setSavingTtl(true);
    try { await adminApi.updateSettings({ offlineTtlHours: Number(ttl) }); notify('Offline TTL disimpan.', 'success'); await load(); }
    catch (err) { notify(`Gagal menyimpan TTL: ${err.message}`, 'error'); }
    finally { setSavingTtl(false); }
  }

  return (
    <div className="card card-pad">
      <h3>Perangkat Terminal</h3>
      <p className="panel-sub">Registrasi perangkat dilakukan dari aplikasi Android; admin hanya menyetujui atau mencabut.</p>
      <form onSubmit={saveTtl} style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 12, flexWrap: 'wrap' }}>
        <div className="field-group"><label>Offline TTL (jam)</label><div className="input"><input type="number" min="1" max="720" value={ttl} onChange={(e) => setTtl(e.target.value)} disabled={!canManage} /></div></div>
        {canManage && <button className="btn primary" type="submit" disabled={savingTtl || !ttl}>{savingTtl ? 'Menyimpan...' : 'Simpan TTL'}</button>}
      </form>
      {error && <p className="form-error">{error}</p>}
      {loading ? <p>Memuat...</p> : devices.length === 0 ? <p className="panel-sub">Belum ada perangkat terdaftar.</p> : (
        <div className="table-wrap" style={{ marginTop: 14 }}>
          <table className="table">
            <thead><tr><th>Perangkat</th><th>Tipe</th><th>Status</th><th>Terakhir terlihat</th><th>Aksi</th></tr></thead>
            <tbody>{devices.map((d) => (
              <tr key={d.id}>
                <td><strong>{d.name}</strong><br /><span className="mono" style={{ fontSize: 11 }}>{d.id}</span></td>
                <td>{d.ownerType}{d.ownerLabel ? ` · ${d.ownerLabel}` : ''}</td>
                <td><span className={`badge ${d.status === 'approved' ? 'ok' : d.status === 'revoked' ? 'leave' : 'warn'}`}>{d.status}</span></td>
                <td>{d.lastSeenAt || '—'}</td>
                <td>
                  {canManage && d.status === 'pending_approval' && <button className="btn sm primary" type="button" onClick={() => approve(d.id)}><Icon name="check" size={12} /> Approve</button>}
                  {canManage && d.status === 'approved' && <button className="btn sm danger" type="button" onClick={() => revoke(d.id)}>Revoke</button>}
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}
