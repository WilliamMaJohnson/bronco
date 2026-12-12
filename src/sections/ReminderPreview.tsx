// Testing only (shown while running `npm run dev`): lists every reminder the app would schedule,
// and shows any of them as a real notification right now on this device. No server needed.
import { useEffect, useState } from 'react';
import { buildReminders, type Reminder } from '../notify';

const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

async function showNow(r: Reminder): Promise<string> {
  if (!('Notification' in window)) return "This browser can't show notifications. Use Chrome or Safari on the computer.";
  const perm = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
  if (perm !== 'granted') return 'Notifications are blocked for this site. Allow them in the browser’s site settings, then try again.';
  const tag = `preview-${r.id}-${Date.now()}`; // a new tag each time, so a repeat click alerts again
  const reg = await navigator.serviceWorker?.getRegistration();
  if (reg) {
    await reg.showNotification(r.title, { body: r.body, data: { url: r.url ?? '/' }, icon: '/pwa-192.png', tag });
    return 'Sent. If nothing appeared, notifications are turned off for this browser in your computer’s settings (Mac: System Settings → Notifications).';
  }
  // Dev server has no service worker; a page notification works on a computer.
  const n = new Notification(r.title, { body: r.body, icon: '/pwa-192.png', tag });
  n.onclick = () => {
    window.focus();
    location.href = r.url ?? '/';
  };
  return new Promise((done) => {
    const t = setTimeout(
      () => done('The browser accepted it, but it didn’t appear. Notifications are probably turned off for this browser in your computer’s settings (Mac: System Settings → Notifications → your browser → Allow notifications), or Focus/Do Not Disturb is on.'),
      2500,
    );
    n.onshow = () => {
      clearTimeout(t);
      done('Shown. Click it to open the screen it links to. (If you didn’t see it, check Focus/Do Not Disturb.)');
    };
    n.onerror = () => {
      clearTimeout(t);
      done('The browser couldn’t show it. Check that notifications are allowed for this site and for the browser in your computer’s settings.');
    };
  });
}

export default function ReminderPreview() {
  const [list, setList] = useState<Reminder[] | null>(null);
  const [msg, setMsg] = useState('');
  const load = () => buildReminders().then(setList);
  useEffect(() => {
    load();
  }, []);
  const grocery = list?.filter((r) => r.id.startsWith('grocery')) ?? [];
  const rest = list?.filter((r) => !r.id.startsWith('grocery')) ?? [];

  return (
    <section className="card">
      <h2>Testing: reminder preview</h2>
      <p className="muted">Everything the app would send, and when. “Show now” displays it on this device immediately. Only shown in the development version.</p>
      {list === null ? (
        <p className="muted">Loading…</p>
      ) : list.length === 0 ? (
        <p className="muted">Nothing scheduled. For grocery reminders, import order history in Groceries → Import orders.</p>
      ) : (
        <ul className="list">
          {[...grocery, ...rest].slice(0, 40).map((r) => (
            <li key={r.id} className="row">
              <span className="grow">
                <b className="block">{r.title}</b>
                <small className="muted block">{when(r.at)}</small>
                <small className="muted">{r.body}</small>
              </span>
              <button className="btn" onClick={() => showNow(r).then(setMsg)}>
                Show now
              </button>
            </li>
          ))}
        </ul>
      )}
      {list !== null && grocery.length === 0 && list.length > 0 && <p className="muted small">No grocery reminder yet: import her order history in Groceries → Import orders.</p>}
      <div className="actions start">
        <button className="btn" onClick={load}>
          Refresh
        </button>
      </div>
      {msg && <p className="note">{msg}</p>}
    </section>
  );
}
