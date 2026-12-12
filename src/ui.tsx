import { useEffect, useState, type ReactNode } from 'react';

const ICONS: Record<string, ReactNode> = {
  today: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  calendar: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M3 10h18M8 3v4M16 3v4" />
    </>
  ),
  groceries: (
    <>
      <path d="M3 4h2l2.4 11.2a1 1 0 0 0 1 .8h9.2a1 1 0 0 0 1-.8L20 8H6.2" />
      <circle cx="9" cy="20" r="1.3" />
      <circle cx="17" cy="20" r="1.3" />
    </>
  ),
  travel: (
    <>
      <rect x="3" y="7" width="18" height="13" rx="2" />
      <path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M3 13h18" />
    </>
  ),
  wardrobe: <path d="M12 8a2 2 0 1 1 2-2c0 1-2 1.3-2 2.5l8.6 6.3a1 1 0 0 1-.6 1.8H4a1 1 0 0 1-.6-1.8L12 8.5" />,
  home: (
    <>
      <path d="M3 11l9-7 9 7M5 9.5V20h14V9.5" />
      <path d="M10 20v-5h4v5" />
    </>
  ),
  gear: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1" />
    </>
  ),
  grid: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="2" />
    </>
  ),
  check: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M8 12.5l2.8 2.8L16.5 9.5" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  moon: <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />,
  send: <path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" />,
  back: <path d="M15 5l-7 7 7 7" />,
  star: <path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  shuffle: <path d="M3 7h3.5c2 0 3 1 4.5 3.5S14 17 16.5 17H21M3 17h3.5c1.3 0 2.2-.5 3-1.4M14 8.4c.8-.9 1.7-1.4 3-1.4H21M18 4l3 3-3 3M18 14l3 3-3 3" />,
};

export function Icon({ name, size = 22, filled = false }: { name: string; size?: number; filled?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[name]}
    </svg>
  );
}

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Header({ title, sub, action }: { title: string; sub?: string; action?: ReactNode }) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p className="sub">{sub}</p>}
      </div>
      {action}
    </header>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

export function useBlobUrl(blob?: Blob) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob) return;
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url;
}

export function Check({ done, onToggle, label }: { done: boolean; onToggle: () => void; label: string }) {
  return (
    <button className={`check ${done ? 'on' : ''}`} onClick={onToggle} aria-label={label} aria-pressed={done}>
      {done && (
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="3">
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      )}
    </button>
  );
}

export function Badge({ sec, icon, size = 18 }: { sec: string; icon: string; size?: number }) {
  return (
    <span className={`badge sec-${sec}`}>
      <Icon name={icon} size={size} />
    </span>
  );
}

export function Ring({ value, total, size = 64 }: { value: number; total: number; size?: number }) {
  const r = size / 2 - 5;
  const c = 2 * Math.PI * r;
  const pct = total ? value / total : 0;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="ring" aria-hidden="true">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--accent-soft)" strokeWidth="6" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="var(--accent)"
        strokeWidth="6"
        strokeLinecap="round"
        strokeDasharray={`${c * pct} ${c}`}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  );
}

export function Illustration() {
  return (
    <svg viewBox="0 0 140 120" className="illo" aria-hidden="true">
      <circle cx="112" cy="26" r="14" fill="#ffd36e" />
      <circle cx="112" cy="26" r="20" fill="#ffd36e" opacity=".25" />
      <ellipse cx="70" cy="112" rx="68" ry="16" fill="#cfe8c4" />
      <ellipse cx="30" cy="110" rx="34" ry="12" fill="#b9dfae" />
      <rect x="40" y="58" width="56" height="44" rx="4" fill="#f3f6fb" stroke="#d5deeb" />
      <path d="M32 62 68 30l36 32z" fill="#2a5bd7" />
      <path d="M32 62 68 30l36 32" fill="none" stroke="#1f47b0" strokeWidth="3" strokeLinejoin="round" />
      <rect x="61" y="76" width="14" height="26" rx="3" fill="#c98a5b" />
      <rect x="46" y="68" width="11" height="11" rx="2" fill="#bfe1f5" stroke="#9ccbe6" />
      <rect x="79" y="68" width="11" height="11" rx="2" fill="#bfe1f5" stroke="#9ccbe6" />
      <rect x="84" y="36" width="8" height="16" fill="#c9755a" />
      <circle cx="116" cy="80" r="14" fill="#8fcf7e" />
      <circle cx="124" cy="90" r="10" fill="#7cc36a" />
      <rect x="117" y="92" width="4" height="14" fill="#a8774f" />
      <circle cx="20" cy="96" r="7" fill="#ffb3c1" />
      <circle cx="30" cy="100" r="5" fill="#ffd36e" />
    </svg>
  );
}
