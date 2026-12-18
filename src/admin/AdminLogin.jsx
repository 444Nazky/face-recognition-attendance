import { useState } from 'react';
import Icon from '../components/Icon.jsx';
import { adminApi } from '../lib/ts/adminApi.ts';
import karyamasLogo from '../../assets/karyamasv.svg';

export default function AdminLogin({ onLogin }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e) {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('Email dan password wajib diisi.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const session = await adminApi.login(email.trim(), password);
      onLogin(session);
    } catch (err) {
      setError(err.message || 'Login gagal.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="admin-app" style={{ display: 'grid', placeItems: 'center', minHeight: '100vh', padding: 24 }}>
      <form className="card card-pad" onSubmit={submit} style={{ width: '100%', maxWidth: 420 }}>
        <div className="brand" style={{ marginBottom: 16 }}>
          <img className="brand-logo" src={karyamasLogo} alt="Logo Karyamas" />
          <div><strong>Absensi</strong><span>Login Dashboard Admin</span></div>
        </div>
        <div className="field-group">
          <label>Email admin</label>
          <div className="input"><Icon name="user" size={14} /><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" /></div>
        </div>
        <div className="field-group" style={{ marginTop: 10 }}>
          <label>Password</label>
          <div className="input"><Icon name="lock" size={14} /><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></div>
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="btn primary" type="submit" disabled={busy} style={{ marginTop: 14, width: '100%' }}>
          <Icon name="check" size={14} /> {busy ? 'Memeriksa...' : 'Masuk'}
        </button>
      </form>
    </div>
  );
}
