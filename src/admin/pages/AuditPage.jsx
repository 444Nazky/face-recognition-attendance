import { useEffect, useState } from 'react';
import { adminApi } from '../../lib/ts/adminApi.ts';

export default function AuditPage() {
  const [logs, setLogs] = useState([]);
  const [error, setError] = useState('');
  useEffect(() => { adminApi.auditLogs(200).then((d) => setLogs(d.logs || [])).catch((e) => setError(e.message)); }, []);
  return (
    <div className="card card-pad">
      <h3>Audit Log</h3>
      <p className="panel-sub">Catatan aktivitas admin, perangkat, consent, enrollment, dan sinkronisasi.</p>
      {error && <p className="form-error">{error}</p>}
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Waktu</th><th>Aktor</th><th>Aksi</th><th>Target</th></tr></thead>
          <tbody>{logs.map((l) => <tr key={l.id}><td className="mono">{l.createdAt}</td><td>{l.actorType}:{l.actorId}</td><td>{l.action}</td><td>{l.targetType}:{l.targetId}</td></tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}
