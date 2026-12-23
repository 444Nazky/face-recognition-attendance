import { useState } from 'react';
import Icon from '../components/Icon.jsx';
import { SECURITY_WARNINGS, closeGuardApp, openGuardSettings } from '../lib/securityGuard.js';

export default function SecurityWarningOverlay({ issue }) {
  const [opening, setOpening] = useState(false);
  const warning = SECURITY_WARNINGS[issue];
  if (!warning) return null;

  async function handleOpenSettings() {
    if (opening) return;
    setOpening(true);
    try {
      await openGuardSettings(issue);
    } finally {
      setOpening(false);
    }
  }

  return (
    <div
      className="security-lock"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="security-lock-title"
      aria-describedby="security-lock-message"
    >
      <div className="security-lock-content">
        <div className="security-lock-icon" aria-hidden="true">
          <Icon name="alert" size={44} />
        </div>
        <h1 id="security-lock-title">{warning.title}</h1>
        <p id="security-lock-message">{warning.message}</p>
      </div>

      <div className="security-lock-actions">
        <button type="button" className="security-lock-btn secondary" onClick={closeGuardApp}>
          Tutup Aplikasi
        </button>
        <button
          type="button"
          className="security-lock-btn primary"
          onClick={handleOpenSettings}
          disabled={opening}
        >
          Buka Pengaturan
        </button>
      </div>
    </div>
  );
}
