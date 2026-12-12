import { useState } from 'react';
import { disablePush, enablePush, pushState, sendTestPush, syncReminders, type PushState } from '../notify';

const WHAT = [
  'Trip checklists: 5 days before you leave and 2 days before you head home',
  'Chores: the morning they’re due, and the next morning if still not done',
  'Groceries: when you usually order again, with a suggested order from your history',
  'Calendar: 1 hour before events (8am for all-day ones)',
  'Right away when a trip, chore, event, checklist item or grocery order is added',
];

export default function NotificationSettings() {
  const [state, setState] = useState<PushState>(pushState);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setMsg('');
    try {
      await fn();
      setMsg(done);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setState(pushState());
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <h2>Notifications</h2>
      {state === 'install-first' && (
        <p className="muted">On iPhone, notifications only work in the installed app. Add this app to your Home Screen (see below), open it from there, then turn them on here.</p>
      )}
      {state === 'unsupported' && <p className="muted">This browser can’t receive notifications. Try the installed app or Chrome.</p>}
      {state === 'blocked' && <p className="muted">Notifications are blocked for this app. Allow them in your phone’s Settings → Notifications, then come back here.</p>}
      {(state === 'off' || state === 'on') && (
        <>
          <p className="muted">{state === 'on' ? 'On. You’ll be reminded about:' : 'Get reminders on this phone, even when the app is closed:'}</p>
          <ul className="muted small" style={{ margin: '6px 0 10px', paddingLeft: 18 }}>
            {WHAT.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
          <div className="actions start">
            {state === 'off' ? (
              <button className="btn primary" disabled={busy} onClick={() => run(enablePush, 'Notifications are on.')}>
                Turn on notifications
              </button>
            ) : (
              <>
                <button className="btn" disabled={busy} onClick={() => run(sendTestPush, 'Test sent. It should arrive in a few seconds.')}>
                  Send a test
                </button>
                <button className="btn" disabled={busy} onClick={() => run(syncReminders, 'Reminders updated.')}>
                  Update reminders
                </button>
                <button className="btn danger" disabled={busy} onClick={() => run(disablePush, 'Notifications are off.')}>
                  Turn off
                </button>
              </>
            )}
          </div>
        </>
      )}
      {msg && <p className="note">{msg}</p>}
    </section>
  );
}
