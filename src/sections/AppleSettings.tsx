import { useState } from 'react';
import { discoverCalendars, disconnectApple, saveApple, syncApple, type AppleCalendarInfo } from '../caldav';
import { useAppleStatus } from './Calendar';

export default function AppleSettings() {
  const { cfg, syncing } = useAppleStatus();
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [confirmOff, setConfirmOff] = useState(false);

  const connect = async () => {
    setBusy(true);
    setErr('');
    try {
      const pw = password.replace(/\s/g, '');
      const calendars = await discoverCalendars(user.trim(), pw);
      saveApple({ user: user.trim(), password: pw, calendars, defaultCal: calendars[0].url });
      setPassword('');
      await syncApple();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const update = (calendars: AppleCalendarInfo[], defaultCal = cfg?.defaultCal) => {
    if (!cfg) return;
    const enabledDefault = calendars.find((c) => c.url === defaultCal && c.enabled) ? defaultCal : calendars.find((c) => c.enabled)?.url;
    saveApple({ ...cfg, calendars, defaultCal: enabledDefault });
    syncApple().catch(() => {});
  };

  if (cfg) {
    return (
      <section className="card">
        <h2>Apple Calendar</h2>
        <p className="muted small">
          Connected as <b>{cfg.user}</b>. Events sync both ways: changes here show up on your iPhone, Mac and iCloud.com, and changes there show up
          here.
        </p>
        <h3 className="section-label">Show these calendars</h3>
        <ul className="list">
          {cfg.calendars.map((c, i) => (
            <li key={c.url} className="row">
              <span className="cal-swatch" style={{ background: c.color ?? 'var(--accent)' }} />
              <span className="grow">{c.name}</span>
              <input
                type="checkbox"
                className="toggle"
                checked={c.enabled}
                aria-label={`Show ${c.name}`}
                onChange={() => update(cfg.calendars.map((x, j) => (j === i ? { ...x, enabled: !x.enabled } : x)))}
              />
            </li>
          ))}
        </ul>
        <label className="form-label">
          New events go to
          <select value={cfg.defaultCal ?? ''} onChange={(e) => update(cfg.calendars, e.target.value)}>
            {cfg.calendars
              .filter((c) => c.enabled)
              .map((c) => (
                <option key={c.url} value={c.url}>
                  {c.name}
                </option>
              ))}
          </select>
        </label>
        {cfg.lastError && <p className="error">{cfg.lastError}</p>}
        <div className="actions start">
          <button className="btn" disabled={syncing} onClick={() => syncApple().catch(() => {})}>
            {syncing ? 'Syncing…' : 'Sync now'}
          </button>
          {confirmOff ? (
            <button
              className="btn danger"
              onClick={async () => {
                await disconnectApple();
                setConfirmOff(false);
              }}
            >
              Yes, disconnect
            </button>
          ) : (
            <button className="btn danger" onClick={() => setConfirmOff(true)}>
              Disconnect
            </button>
          )}
        </div>
        {confirmOff && <p className="muted small">Apple events will be removed from this app (they stay in Apple Calendar).</p>}
      </section>
    );
  }

  return (
    <section className="card">
      <h2>Connect Apple Calendar</h2>
      <p className="muted small">Your iPhone calendar events will appear here, and events added here will show up in Apple Calendar.</p>
      <ol className="steps">
        <li>
          On a computer or iPhone, go to{' '}
          <a href="https://account.apple.com/account/manage" target="_blank" rel="noopener noreferrer">
            <b>account.apple.com</b>
          </a>{' '}
          and sign in.
        </li>
        <li>
          Open <b>Sign-In and Security</b> → <b>App-Specific Passwords</b>. (Only shown when two-factor authentication is on: iPhone Settings → your name →
          Sign-In &amp; Security.)
        </li>
        <li>
          Create one named “Bronco” and paste it below. (Your normal Apple password won't work here, and this one can be revoked any time.)
        </li>
      </ol>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (user && password) connect();
        }}
      >
        <label>
          Apple ID email
          <input type="email" autoComplete="username" value={user} onChange={(e) => setUser(e.target.value)} placeholder="name@icloud.com" />
        </label>
        <label>
          App-specific password
          <input
            type="password"
            autoComplete="off"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="xxxx-xxxx-xxxx-xxxx"
          />
        </label>
        {err && <p className="error">{err}</p>}
        <button className="btn primary" disabled={busy || !user || !password}>
          {busy ? 'Connecting…' : 'Connect'}
        </button>
        <p className="muted small">
          The password is stored only on this phone and is sent only to Apple's calendar server, through this app's own sync service.
        </p>
      </form>
    </section>
  );
}
