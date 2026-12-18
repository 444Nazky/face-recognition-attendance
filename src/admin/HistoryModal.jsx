import { useEffect, useState } from 'react';
import Icon from '../components/Icon.jsx';
import { adminApi } from '../lib/ts/adminApi.ts';

export default function HistoryModal({ employee, canRevoke, notify, onClose, onChanged }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    adminApi.employeeHistory(employee.id).then(setData).catch((err) => setError(err.message));
  }, [employee.id]);
  async function revoke(template) {
    if (!window.confirm(`Revoke template v${template.templateVersion}?`)) return;
    try {
      await adminApi.revokeTemplate(template.id, 'revoked via dashboard');
      notify('Template dicabut.', 'success');
      const next = await adminApi.employeeHistory(employee.id);
      setData(next);
      onChanged();
    } catch (err) { notify(`Gagal revoke template: ${err.message}`, 'error'); }
  }
  async function withdraw(consent) {
    if (!window.confirm('Tarik consent karyawan ini?')) return;
    try {
      await adminApi.withdrawConsent(consent.id);
      notify('Consent ditarik.', 'success');
      setData(await adminApi.employeeHistory(employee.id));
      onChanged();
    } catch (err) { notify(`Gagal menarik consent: ${err.message}`, 'error'); }
  }
  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true">
        <div className="modal-head"><div><h3>Riwayat · {employee.name}</h3><p>Consent, sesi enrollment, dan versi template.</p></div><button className="icon-btn" type="button" onClick={onClose} aria-label="Tutup"><Icon name="x" size={16} /></button></div>
        <div className="modal-body">
          {error && <p className="form-error">{error}</p>}
          {!data && !error && <p>Memuat...</p>}
          {data && <>
            <h4>Consent</h4>
            {data.consentRecords.length === 0 ? <p className="panel-sub">Belum ada consent.</p> : data.consentRecords.map((c) => (
              <div key={c.id} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
                <span className="mono">{c.consentVersion} · {c.status}</span>
                <span className="panel-sub">{c.grantedAt}</span>
                {c.status === 'granted' && <button className="btn sm ghost" type="button" onClick={() => withdraw(c)}>Tarik</button>}
              </div>
            ))}
            <h4 style={{ marginTop: 14 }}>Template</h4>
            {data.templates.length === 0 ? <p className="panel-sub">Belum ada template.</p> : data.templates.map((t) => (
              <div key={t.id} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
                <span className="mono">v{t.templateVersion} · {t.modelId} ({t.dimension}d) · {t.status}</span>
                {canRevoke && t.status === 'approved' && <button className="btn sm danger" type="button" onClick={() => revoke(t)}>Revoke</button>}
              </div>
            ))}
            <h4 style={{ marginTop: 14 }}>Sesi enrollment</h4>
            {data.enrollmentSessions.length === 0 ? <p className="panel-sub">Belum ada sesi.</p> : data.enrollmentSessions.map((s) => (
              <div key={s.id} className="mono" style={{ marginBottom: 4 }}>#{s.id} · {s.status} · {s.modelId}</div>
            ))}
          </>}
        </div>
      </div>
    </div>
  );
}
