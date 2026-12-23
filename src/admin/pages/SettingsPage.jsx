import { useEffect, useState } from 'react';
import Icon from '../../components/Icon.jsx';
import { getEndpoint, setEndpoint } from '../../lib/store.js';
import { adminApi } from '../../lib/ts/adminApi.ts';

const DAY_LABELS = [
  [1, 'Sen'],
  [2, 'Sel'],
  [3, 'Rab'],
  [4, 'Kam'],
  [5, 'Jum'],
  [6, 'Sab'],
  [0, 'Min'],
];

export default function SettingsPage({ notify, session }) {
  const [endpoint, setEndpointState] = useState(getEndpoint());
  const [schedule, setSchedule] = useState(null);
  const [scheduleLoading, setScheduleLoading] = useState(true);
  const [savingSchedule, setSavingSchedule] = useState(false);

  useEffect(() => {
    let active = true;
    adminApi
      .attendanceSchedule()
      .then((res) => {
        if (active) setSchedule(res.attendanceSchedule);
      })
      .catch((err) => notify(`Gagal memuat jadwal absensi: ${err.message}`, 'error'))
      .finally(() => {
        if (active) setScheduleLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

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

  function toggleDay(day) {
    setSchedule((prev) => {
      const days = new Set(prev.workDays || []);
      if (days.has(day)) days.delete(day);
      else days.add(day);
      return { ...prev, workDays: [...days].sort((a, b) => a - b) };
    });
  }

  async function saveSchedule() {
    if (!schedule || savingSchedule) return;
    setSavingSchedule(true);
    try {
      const res = await adminApi.updateAttendanceSchedule(schedule);
      setSchedule(res.attendanceSchedule);
      notify('Jadwal absensi disimpan.', 'success');
    } catch (err) {
      notify(`Gagal menyimpan jadwal absensi: ${err.message}`, 'error');
    } finally {
      setSavingSchedule(false);
    }
  }

  return (
    <div>
      <div className="card card-pad panel">
        <h3>Sesi Admin</h3>
        <p className="panel-sub">Login sebagai {session?.admin?.email} ({session?.admin?.role}). Sesi berakhir: {session?.expiresAt || '—'}. Cookie sesi HttpOnly/SameSite=Strict; produksi wajib HTTPS.</p>
      </div>

      <div className="card card-pad panel" style={{ marginTop: 12 }}>
        <h3>Jadwal Absensi</h3>
        <p className="panel-sub">Validasi Attendance Schedule di server: hari kerja dan jendela waktu absen masuk/pulang (WIB).</p>
        {scheduleLoading || !schedule ? (
          <p className="panel-sub"><span className="spinner dark" /> Memuat jadwal...</p>
        ) : (
          <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                checked={Boolean(schedule.enabled)}
                onChange={(e) => setSchedule({ ...schedule, enabled: e.target.checked })}
              />
              Aktifkan validasi jadwal
            </label>
            <div>
              <div className="panel-sub" style={{ marginBottom: 6 }}>Hari kerja</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {DAY_LABELS.map(([day, label]) => (
                  <label key={day} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <input
                      type="checkbox"
                      checked={(schedule.workDays || []).includes(day)}
                      onChange={() => toggleDay(day)}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <label className="field-group">
                <span className="panel-sub">Masuk mulai</span>
                <input className="edit-input" type="time" value={schedule.checkInStart} onChange={(e) => setSchedule({ ...schedule, checkInStart: e.target.value })} />
              </label>
              <label className="field-group">
                <span className="panel-sub">Masuk selesai</span>
                <input className="edit-input" type="time" value={schedule.checkInEnd} onChange={(e) => setSchedule({ ...schedule, checkInEnd: e.target.value })} />
              </label>
              <label className="field-group">
                <span className="panel-sub">Pulang mulai</span>
                <input className="edit-input" type="time" value={schedule.checkOutStart} onChange={(e) => setSchedule({ ...schedule, checkOutStart: e.target.value })} />
              </label>
              <label className="field-group">
                <span className="panel-sub">Pulang selesai</span>
                <input className="edit-input" type="time" value={schedule.checkOutEnd} onChange={(e) => setSchedule({ ...schedule, checkOutEnd: e.target.value })} />
              </label>
            </div>
            <button type="button" className="btn primary" onClick={saveSchedule} disabled={savingSchedule}>
              {savingSchedule ? 'Menyimpan...' : 'Simpan Jadwal'}
            </button>
          </div>
        )}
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
