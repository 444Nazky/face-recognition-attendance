import { useState } from 'react';
import Icon from '../components/Icon.jsx';
import { adminApi } from '../lib/ts/adminApi.ts';
import karyamasLogo from '../../assets/karyamasv.svg';
import './AdminLogin.css';

export default function AdminLogin({ onLogin }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [remember, setRemember] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [forgotHint, setForgotHint] = useState(false);

  async function submit(e) {
    e?.preventDefault();
    if (loading) return;
    const uname = email.trim();
    if (!uname || !password) {
      setError('Isi email dan password administrator.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const session = await adminApi.login(uname, password);
      onLogin(session);
    } catch (err) {
      setError(err.message || 'Login admin gagal. Coba lagi.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="admin-login-page">
      <div className="admin-login-bg" aria-hidden="true">
        <span className="admin-login-glow admin-login-glow-navy" />
        <span className="admin-login-glow admin-login-glow-amber" />
      </div>

      <div className="admin-login-card">
        <div className="admin-login-tint" aria-hidden="true" />
        <div className="admin-login-tint admin-login-tint-amber" aria-hidden="true" />
        <div className="admin-login-dots" aria-hidden="true" />

        <section className="admin-login-brand">
          <svg className="admin-login-ribbon" aria-hidden="true" viewBox="0 0 200 100" fill="none">
            <path d="M10 80C65 40 130 25 190 20" stroke="#FDB813" strokeWidth="6" strokeLinecap="round" />
            <path d="M25 95C80 65 140 52 195 48" stroke="#FFFFFF" strokeWidth="4" strokeLinecap="round" />
          </svg>

          <div className="admin-login-brand-inner">
            <div className="admin-login-logo-row">
              <span className="admin-login-logo">
                <img src={karyamasLogo} alt="Simbol Karyamas Plantation" />
              </span>
              <div className="admin-login-logo-text">
                <p>Absensi</p>
                <p>Karyamas Plantation</p>
              </div>
            </div>

            <h1 className="admin-login-headline">
              Login ke platform
              <br />
              <span>Dashboard Admin<br />Absensi.</span>
            </h1>

            <p className="admin-login-desc">
              Pantau kehadiran karyawan, verifikasi wajah, dan laporan absensi secara real-time.
            </p>

            <div className="admin-login-brand-foot">
              <p>Sistem Manajemen Absensi Wajah • Karyamas Plantation</p>
              <p>created by @nazky</p>
            </div>
          </div>
        </section>

        <section className="admin-login-form-col">
          <h2>Sign in</h2>
          <p className="admin-login-form-sub">Gunakan akun admin Absensi Anda.</p>

          <form onSubmit={submit} className="admin-login-form">
            <div>
              <label htmlFor="admin-login-email" className="admin-login-label">
                Email atau Username
              </label>
              <input
                id="admin-login-email"
                type="text"
                autoComplete="username"
                value={email}
                onChange={(e) => { setError(null); setEmail(e.target.value); }}
                placeholder="admin@karyamas.co.id"
                className="admin-login-input"
              />
            </div>

            <div>
              <label htmlFor="admin-login-password" className="admin-login-label">
                Password
              </label>
              <div className="admin-login-pw">
                <input
                  id="admin-login-password"
                  type={showPw ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => { setError(null); setPassword(e.target.value); }}
                  placeholder="Masukkan password"
                  className="admin-login-input"
                />
                <button
                  type="button"
                  onClick={() => setShowPw((v) => !v)}
                  aria-label={showPw ? 'Sembunyikan password' : 'Tampilkan password'}
                  className="admin-login-eye"
                >
                  <Icon name={showPw ? 'eyeOff' : 'eye'} size={16} />
                </button>
              </div>
            </div>

            <div className="admin-login-options">
              <label className="admin-login-remember">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                />
                Remember me
              </label>
              <button
                type="button"
                onClick={() => setForgotHint((v) => !v)}
                className="admin-login-forgot"
              >
                Lupa password?
              </button>
            </div>

            {forgotHint && (
              <p className="admin-login-hint">
                Hubungi IT Karyamas untuk reset password akun admin.
              </p>
            )}

            {error && (
              <p role="alert" className="admin-login-error">
                {error}
              </p>
            )}

            <button type="submit" disabled={loading} className="admin-login-submit">
              {loading ? 'Memeriksa…' : 'Sign in'}
            </button>
          </form>

          <p className="admin-login-form-foot">
            Butuh akses administrator? <span>Hubungi tim IT Karyamas</span>
          </p>
        </section>
      </div>
    </div>
  );
}
