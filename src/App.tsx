import { useEffect, useState } from 'react';
import { Icon } from './ui';
import Today from './sections/Today';
import Calendar from './sections/Calendar';
import Groceries from './sections/Groceries';
import Travel from './sections/Travel';
import Wardrobe from './sections/Wardrobe';
import Household from './sections/Household';
import Settings from './sections/Settings';
import { loadApple, syncApple } from './caldav';
import { addSuggestedOrder } from './groceryOrder';

export type Tab = 'today' | 'calendar' | 'groceries' | 'travel' | 'wardrobe' | 'home';

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: 'today', label: 'Home', icon: 'grid' },
  { id: 'calendar', label: 'Calendar', icon: 'calendar' },
  { id: 'groceries', label: 'Groceries', icon: 'groceries' },
  { id: 'home', label: 'Task Manager', icon: 'home' },
  { id: 'travel', label: 'Travel', icon: 'travel' },
  { id: 'wardrobe', label: 'Closet', icon: 'wardrobe' },
];

function load(key: string, fallback: string) {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

export default function App() {
  const [tab, setTab] = useState<Tab>(() => (load('tab', 'today') as Tab) || 'today');
  const [settings, setSettings] = useState(false);
  const [name, setName] = useState(() => load('name', ''));

  useEffect(() => {
    try {
      localStorage.setItem('tab', tab);
      localStorage.setItem('name', name);
    } catch {
      /* storage unavailable */
    }
  }, [tab, name]);

  // Keep Apple Calendar fresh: on open, when the app comes back to the foreground, and every 15 minutes.
  useEffect(() => {
    const sync = () => {
      const cfg = loadApple();
      if (cfg && document.visibilityState === 'visible' && Date.now() - (cfg.lastSync ?? 0) > 60_000) syncApple().catch(() => {});
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    const timer = setInterval(sync, 15 * 60_000);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      clearInterval(timer);
    };
  }, []);

  const [openTrip, setOpenTrip] = useState<number | undefined>();

  // Links from notifications: /?tab=travel&trip=3, /?tab=groceries&suggest=1 ...
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const t = q.get('tab') as Tab | null;
    if (!t) return;
    history.replaceState(null, '', location.pathname);
    if (TABS.some((x) => x.id === t)) {
      setSettings(false);
      setOpenTrip(q.get('trip') ? Number(q.get('trip')) : undefined);
      try {
        if (q.get('day')) sessionStorage.setItem('calendarDay', q.get('day')!);
        window.dispatchEvent(new Event('calendar-day')); // in case the calendar is already open
      } catch {
        /* ignore */
      }
      setTab(t);
    }
    const suggest = q.get('suggest');
    if (suggest === '1' || suggest === 'topup')
      addSuggestedOrder(suggest === 'topup' ? 'topup' : 'order').then((names) => {
        try {
          if (q.get('order') === 'wf') sessionStorage.setItem('openWfOrder', '1');
          sessionStorage.setItem('suggestNote', names.length ? `Added from your order history: ${names.join(', ')}` : 'Those items are already on your list.');
        } catch {
          /* ignore */
        }
        window.dispatchEvent(new Event('suggest-note'));
      });
  }, []);
  const go = (t: Tab, tripId?: number) => {
    setSettings(false);
    setOpenTrip(tripId);
    setTab(t);
    window.scrollTo(0, 0);
  };

  return (
    <>
      <main className={`page sec-${settings ? "today" : tab}`}>
        {settings ? (
          <Settings name={name} setName={setName} onBack={() => setSettings(false)} />
        ) : (
          <>
            {tab === 'today' && <Today go={go} name={name} onSettings={() => setSettings(true)} />}
            {tab === 'calendar' && <Calendar onSettings={() => setSettings(true)} onOpenTrip={(id) => go('travel', id)} onOpenChores={() => go('home')} />}
            {tab === 'groceries' && <Groceries />}
            {tab === 'home' && <Household />}
            {tab === 'travel' && <Travel key={openTrip ?? 'list'} initialTrip={openTrip} />}
            {tab === 'wardrobe' && <Wardrobe />}
          </>
        )}
      </main>
      <nav className="tabbar">
        {TABS.map((t) => (
          <button key={t.id} className={`sec-${t.id} ${!settings && tab === t.id ? "on" : ""}`} onClick={() => go(t.id)} aria-label={t.label}>
            <Icon name={t.icon} />
            <span>{t.label}</span>
          </button>
        ))}
      </nav>
    </>
  );
}
