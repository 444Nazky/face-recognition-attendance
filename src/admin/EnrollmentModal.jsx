import { useState } from 'react';
import { adminApi } from '../lib/ts/adminApi.ts';
import FaceEnrollCapture from './FaceEnrollCapture.jsx';
import './enroll.css';

// Pendaftaran wajah langsung: kamera dalam aplikasi terbuka tanpa halaman
// consent/sesi. Perekaman 150 sampel berjalan otomatis dan dijeda bila
// instruksi gerakan (depan, kanan, kiri) belum dilakukan.
export default function EnrollmentModal({ employee, notify, onClose, onDone }) {
  const [saving, setSaving] = useState(false);

  async function handleReady({ descriptors, avatar, qualityScore }) {
    setSaving(true);
    try {
      await adminApi.saveEmployeeFace(employee.id, { descriptors, avatar, qualityScore });
      notify(`Wajah ${employee.name} berhasil didaftarkan.`, 'success');
      onDone?.();
      onClose?.();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="face-fullpage">
      <FaceEnrollCapture
        profile={{ name: employee.name, username: employee.username }}
        onClose={saving ? undefined : onClose}
        onReady={handleReady}
      />
      {saving && <p className="face-fullpage-note">Menyimpan descriptor wajah ke server...</p>}
    </div>
  );
}
