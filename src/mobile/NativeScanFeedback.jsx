import Icon from '../components/Icon.jsx';

function initials(name = '') {
  return (
    name
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join('') || '?'
  );
}

/**
 * Overlay putih sederhana untuk alur scan native Android: menunggu,
 * verifikasi identitas, sukses (kartu mirip scan-id-card), atau error.
 */
export default function NativeScanFeedback({ state, onClose }) {
  if (!state) return null;
  const { phase, message, title, subtitle, user, kind } = state;
  const success = phase === 'success';
  const error = phase === 'error';
  const showClose = (success || error) && typeof onClose === 'function';
  const tone = error ? (kind === 'spoof' ? 'tone-warning' : 'tone-error') : success ? 'tone-success' : 'tone-scanning';

  return (
    <div className="scan-screen scan-simple">
      <div className="scan-simple-top">
        {showClose && (
          <button type="button" className="scan-simple-close" onClick={onClose} aria-label="Tutup">
            <Icon name="x" size={22} />
          </button>
        )}
      </div>

      <div className="scan-simple-body">
        {success && user ? (
          <>
            <div className="scan-id-card" role="status" aria-live="polite">
              <div className="scan-id-head">
                <span className="scan-id-avatar" aria-hidden="true">{initials(user.name)}</span>
                <div className="scan-id-who">
                  <span className="scan-id-label">Nama Lengkap</span>
                  <strong>{user.name || '-'}</strong>
                </div>
                <span className="scan-id-badge">Terverifikasi</span>
              </div>
              <div className="scan-id-divider" aria-hidden="true" />
              <div className="scan-id-grid">
                <div className="scan-id-box">
                  <span className="scan-id-box-label">NIP / ID</span>
                  <strong className="scan-id-box-value mono">{user.nip || '-'}</strong>
                </div>
                <div className="scan-id-box">
                  <span className="scan-id-box-label">Departemen</span>
                  <strong className="scan-id-box-value">{user.department || '-'}</strong>
                </div>
              </div>
            </div>
            <div className="scan-simple-caption">
              <p className={`scan-simple-status ${tone}`}>{message || 'Berhasil'}</p>
            </div>
          </>
        ) : (
          <>
            <div className="scan-circle-wrap relative flex items-center justify-center p-2.5">
              <div className={`scan-simple-circle${success ? ' is-success' : ''}`}>
                {error ? (
                  <div className="scan-simple-fatal">
                    <Icon name="alert" size={34} />
                  </div>
                ) : (
                  <div className="scan-simple-loading">
                    <span className="spinner" />
                  </div>
                )}
              </div>
            </div>

            <div className="scan-simple-caption">
              {error ? (
                <>
                  <p className={`scan-simple-status ${tone} animate-face-shake`}>
                    {title || message || 'Pemindaian gagal'}
                  </p>
                  {subtitle && <p className={`scan-simple-status ${tone}`}>{subtitle}</p>}
                </>
              ) : (
                <p className={`scan-simple-status ${tone}`}>
                  {message || 'Menyiapkan pemindai...'}
                </p>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
