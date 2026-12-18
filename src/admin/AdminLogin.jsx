import { useState } from 'react';
import Icon from '../components/Icon.jsx';
import { adminApi } from '../lib/ts/adminApi.ts';
import karyamasLogo from '../../assets/karyamasv.svg';
import './AdminLogin.css';

export default function AdminLogin({ onLogin }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function submit(e) {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('Email dan password wajib diisi.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const session = await adminApi.login(email.trim(), password);
      onLogin(session);
    } catch (err) {
      setError(err.message || 'Login gagal.');
    } finally {
      setBusy(false);
    }
  }

  function showSupportNotice() {
    setError('');
    setNotice('Hubungi tim IT Karyamas untuk mereset password akun admin Anda.');
  }

  return (
    <div className="admin-login-page">
      <div className="admin-login-card">
        <div className="admin-login-dots" aria-hidden="true" />
        <svg
          className="admin-login-ribbons"
          viewBox="0 0 1040 620"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path d="M-40 560 C 220 470, 420 610, 700 520 S 980 430, 1090 470" fill="none" stroke="rgba(251,191,36,0.22)" strokeWidth="1.4" />
          <path d="M-40 585 C 240 500, 430 640, 720 548 S 990 460, 1090 500" fill="none" stroke="rgba(251,191,36,0.10)" strokeWidth="1" />
          <path d="M-40 530 C 200 445, 390 580, 660 495 S 960 405, 1090 445" fill="none" stroke="rgba(59,130,246,0.18)" strokeWidth="1.6" />
          <path d="M-40 610 C 260 535, 450 660, 740 570 S 1000 490, 1090 525" fill="none" stroke="rgba(59,130,246,0.08)" strokeWidth="1" />
        </svg>

        <section className="admin-login-brand">
          <div className="admin-login-logo-row">
            <span className="admin-login-logo">
              <img src={karyamasLogo} alt="Logo Karyamas" />
            </span>
            <div className="admin-login-logo-text">
              <strong>Absensi</strong>
              <span>KARYAMAS PLANTATION</span>
            </div>
          </div>

          <h1 className="admin-login-headline">
            Login ke platform
            <em>Dashboard Admin</em>
            <em>Absensi.</em>
          </h1>

          <p className="admin-login-desc">
            Pantau kehadiran karyawan, verifikasi wajah, dan laporan absensi secara real-time.
          </p>

          <footer className="admin-login-brand-foot">
            <p>Sistem Manajemen Absensi Wajah • KARYAMAS Plantation</p>
            <p>created by @nazky</p>
          </footer>
        </section>

        <section className="admin-login-form-col">
          <header className="admin-login-form-head">
            <h2>Sign in</h2>
            <p>Gunakan akun admin Absensi Anda.</p>
          </header>

          <form onSubmit={submit} noValidate>
            <div className="admin-login-field">
              <label htmlFor="admin-login-email">Email atau Username</label>
              <input
                id="admin-login-email"
                type="text"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="username"
                placeholder="nama@perusahaan.com"
              />
            </div>

            <div className="admin-login-field">
              <label htmlFor="admin-login-password">Password</label>
              <div className="admin-login-input-wrap">
                <input
                  id="admin-login-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  placeholder="Masukkan password"
                />
                <button
                  type="button"
                  className="admin-login-eye"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Sembunyikan password' : 'Tampilkan password'}
                >
                  <Icon name={showPassword ? 'eyeOff' : 'eye'} size={16} />
                </button>
              </div>
            </div>

            <div className="admin-login-options">
              <label className="admin-login-remember">
                <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                <span className="admin-login-check" aria-hidden="true"><Icon name="check" size={11} /></span>
                Remember me
              </label>
              <button type="button" className="admin-login-link" onClick={showSupportNotice}>
                Lupa password?
              </button>
            </div>

            {error && <div className="admin-login-alert" role="alert">{error}</div>}
            {notice && <div className="admin-login-notice" role="status">{notice}</div>}

            <button className="admin-login-submit" type="submit" disabled={busy}>
              {busy ? 'Memeriksa...' : 'Sign in'}
            </button>
          </form>

          <p className="admin-login-form-foot">
            Butuh akses administrator?{' '}
            <button type="button" className="admin-login-link" onClick={showSupportNotice}>
              Hubungi tim IT Karyamas
            </button>
          </p>
        </section>
      </div>
    </div>
  );
}
