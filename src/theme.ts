// Light / dark appearance. "system" follows the phone; the choice is applied before first paint by index.html.
export type Theme = 'system' | 'light' | 'dark';

const BAR = { light: '#f5f8fc', dark: '#0f141c' };

export function getTheme(): Theme {
  try {
    const t = localStorage.getItem('theme');
    return t === 'light' || t === 'dark' ? t : 'system';
  } catch {
    return 'system';
  }
}

export function setTheme(t: Theme) {
  try {
    if (t === 'system') localStorage.removeItem('theme');
    else localStorage.setItem('theme', t);
  } catch {
    /* storage unavailable: still applies for this session */
  }
  const root = document.documentElement;
  if (t === 'system') delete root.dataset.theme;
  else root.dataset.theme = t;
  // Status bar / browser chrome color: the light and dark <meta> tags each keep their own color,
  // unless a theme is forced, in which case both use it.
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => {
    const mode = m.media.includes('dark') ? 'dark' : 'light';
    m.content = t === 'system' ? BAR[mode] : BAR[t];
  });
}

/** What's showing right now: the saved choice, or the phone's setting when on Automatic. */
export function shownTheme(): 'light' | 'dark' {
  const t = getTheme();
  if (t !== 'system') return t;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
