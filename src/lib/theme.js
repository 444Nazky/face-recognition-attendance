const KEY = 'absensi.theme';

export function systemTheme() {
  try {
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'dark';
  }
}

export function getTheme() {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // localStorage diblokir
  }
  return systemTheme();
}

export function applyTheme(theme) {
  const next = theme === 'light' ? 'light' : 'dark';
  try {
    document.documentElement.dataset.theme = next;
  } catch {
    // ignore
  }
  return next;
}

export function saveTheme(theme) {
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // ignore
  }
  return applyTheme(theme);
}
