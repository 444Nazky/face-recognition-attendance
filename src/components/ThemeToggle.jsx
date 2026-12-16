import Icon from './Icon.jsx';

export default function ThemeToggle({ theme, onToggle, compact = false }) {
  const isDark = theme === 'dark';
  const label = isDark ? 'Mode terang' : 'Mode gelap';
  return (
    <button
      type="button"
      className={`theme-toggle${compact ? ' compact' : ''}`}
      onClick={onToggle}
      aria-label={isDark ? 'Ganti ke mode terang' : 'Ganti ke mode gelap'}
      title={label}
    >
      <Icon name={isDark ? 'sun' : 'moon'} size={16} />
      {!compact && <span>{label}</span>}
    </button>
  );
}
