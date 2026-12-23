import { useState } from 'react';
import Icon from '../components/Icon.jsx';
import { adminApi } from '../lib/ts/adminApi.ts';

export default function EmployeeModal({ employee, onClose, onSaved, notify }) {
  const editing = Boolean(employee);
  const [form, setForm] = useState({
    name: employee?.name || '',
    employeeId: employee?.employeeId || '',
    nip: employee?.nip || '',
    department: employee?.department || '',
    kemandoran: employee?.kemandoran || '',
    position: employee?.position || '',
    active: employee?.active !== false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function set(field, value) { setForm((p) => ({ ...p, [field]: value })); }

  async function save(e) {
    e.preventDefault();
    if (!form.name.trim()) { setError('Nama wajib diisi.'); return; }
    if (!form.employeeId.trim()) { setError('Employee ID wajib diisi.'); return; }
    setBusy(true); setError('');
    try {
      const saved = editing
        ? (await adminApi.updateEmployee(employee.id, { ...form, name: form.name.trim(), employeeId: form.employeeId.trim(), nip: form.nip.trim(), department: form.department.trim(), kemandoran: form.kemandoran.trim(), position: form.position.trim() })).employee
        : (await adminApi.createEmployee({ ...form, name: form.name.trim(), employeeId: form.employeeId.trim(), nip: form.nip.trim(), department: form.department.trim(), kemandoran: form.kemandoran.trim(), position: form.position.trim() })).employee;
      notify(editing ? 'Data karyawan diperbarui.' : 'Karyawan baru ditambahkan.', 'success');
      onSaved(saved, editing);
    } catch (err) {
      setError(err.message || 'Gagal menyimpan karyawan.');
    } finally { setBusy(false); }
  }

  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <form className="modal" role="dialog" aria-modal="true" onSubmit={save}>
        <div className="modal-head">
          <div><h3>{editing ? `Edit · ${employee.name}` : 'Tambah Karyawan Baru'}</h3><p>Data identitas dan status aktif karyawan.</p></div>
          <button className="icon-btn" type="button" onClick={onClose} disabled={busy} aria-label="Tutup"><Icon name="x" size={16} /></button>
        </div>
        <div className="modal-body"><div className="admin-form">
          <div className="form-grid">
            <div className="field-group"><label>Nama lengkap</label><div className="input"><Icon name="user" size={14} /><input value={form.name} onChange={(e) => set('name', e.target.value)} /></div></div>
            <div className="field-group"><label>Employee ID</label><div className="input"><Icon name="user" size={14} /><input value={form.employeeId} onChange={(e) => set('employeeId', e.target.value)} placeholder="Contoh: EMP-001" autoComplete="off" /></div></div>
            <div className="field-group"><label>NIP</label><div className="input"><Icon name="user" size={14} /><input value={form.nip} onChange={(e) => set('nip', e.target.value)} /></div></div>
            <div className="field-group"><label>Kebun/Divisi</label><div className="input"><Icon name="grid" size={14} /><input value={form.department} onChange={(e) => set('department', e.target.value)} placeholder="Contoh: Kebun Inti / Divisi 1" /></div></div>
            <div className="field-group"><label>Kemandoran</label><div className="input"><Icon name="pin" size={14} /><input value={form.kemandoran} onChange={(e) => set('kemandoran', e.target.value)} placeholder="Contoh: Mandoran A" /></div></div>
            <div className="field-group"><label>Jabatan</label><div className="input"><Icon name="user" size={14} /><input value={form.position} onChange={(e) => set('position', e.target.value)} placeholder="Contoh: Mandor Panen" /></div></div>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12 }}>
            <input type="checkbox" checked={form.active} onChange={(e) => set('active', e.target.checked)} /> Aktif
          </label>
          {error && <p className="form-error">{error}</p>}
          <div className="modal-actions">
            <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>Batal</button>
            <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Menyimpan...' : 'Simpan'}</button>
          </div>
        </div></div>
      </form>
    </div>
  );
}
