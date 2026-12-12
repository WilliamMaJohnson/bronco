import { useEffect, useRef, useState } from 'react';
import { db, TABLES } from '../db';
import { today } from '../dates';
import { Header, Icon } from '../ui';
import AppleSettings from './AppleSettings';
import NotificationSettings from './NotificationSettings';
import SampleClosetTools from './SampleClosetTools';
import TestTripTools from './TestTripTools';
import ReminderPreview from './ReminderPreview';
import { getPasscode, setPasscode } from '../assistant';
import { getTheme, setTheme, type Theme } from '../theme';
import { clearMisses, forgetAll, misses, summary } from '../memory';

const blobToDataUrl = (b: Blob) =>
  new Promise<string>((res) => {
    const r = new FileReader();
    r.onload = () => res(r.result as string);
    r.readAsDataURL(b);
  });

async function exportAll() {
  const out: Record<string, unknown[]> = {};
  for (const t of TABLES) out[t] = await db.table(t).toArray();
  out.clothes = await Promise.all(
    (out.clothes as { photo: Blob }[]).map(async (c) => ({ ...c, photo: await blobToDataUrl(c.photo) })),
  );
  const blob = new Blob([JSON.stringify({ app: 'life-dashboard', version: 1, data: out })], { type: 'application/json' });
  const file = new File([blob], `bronco-backup-${today()}.json`, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file], title: 'Bronco backup' }).catch(() => {});
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importAll(file: File) {
  const parsed = JSON.parse(await file.text());
  if (parsed.app !== 'life-dashboard') throw new Error('Not a Bronco backup file');
  const data = parsed.data as Record<string, Record<string, unknown>[]>;
  data.clothes = await Promise.all(
    (data.clothes ?? []).map(async (c) => ({ ...c, photo: await (await fetch(c.photo as string)).blob() })),
  );
  await db.transaction('rw', TABLES.map((t) => db.table(t)), async () => {
    for (const t of TABLES) {
      await db.table(t).clear();
      await db.table(t).bulkAdd(data[t] ?? []);
    }
  });
}

export default function Settings({ name, setName, onBack }: { name: string; setName: (n: string) => void; onBack: () => void }) {
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [passcode, setPasscodeState] = useState(getPasscode);
  const [msg, setMsg] = useState('');
  const [theme, setThemeState] = useState<Theme>(getTheme);
  const fileRef = useRef<HTMLInputElement>(null);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone;

  useEffect(() => {
    navigator.storage?.persisted?.().then(setPersisted);
  }, []);

  return (
    <>
      <button className="link back" onClick={onBack}>
        <Icon name="back" size={18} /> Back
      </button>
      <Header title="Settings" />
      <section className="card form">
        <label>
          Your first name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="For the greeting" />
        </label>
        <div className="field">
          <span>Appearance</span>
          <div className="segmented" role="radiogroup" aria-label="Appearance">
            {(['system', 'light', 'dark'] as Theme[]).map((t) => (
              <button
                key={t}
                type="button"
                role="radio"
                aria-checked={theme === t}
                className={theme === t ? 'on' : ''}
                onClick={() => {
                  setTheme(t);
                  setThemeState(t);
                }}
              >
                {t === 'system' ? 'Automatic' : t === 'light' ? 'Light' : 'Dark'}
              </button>
            ))}
          </div>
          <small className="muted">Automatic matches your phone's setting. The sun/moon button on Home switches between light and dark.</small>
        </div>
        <label>
          Assistant passcode
          <input
            type="password"
            autoComplete="off"
            value={passcode}
            onChange={(e) => {
              setPasscodeState(e.target.value);
              setPasscode(e.target.value);
            }}
            placeholder="Only if you were given one"
          />
        </label>
      </section>

      <NotificationSettings />

      {import.meta.env.DEV && <ReminderPreview />}
      {import.meta.env.DEV && <SampleClosetTools />}
      {import.meta.env.DEV && <TestTripTools />}

      <AppleSettings />

      <LearnedCard />

      {!standalone && (
        <section className="card">
          <h2>Add to your home screen</h2>
          <p className="muted">
            <b>iPhone (Safari):</b> tap the Share button, then “Add to Home Screen”.
            <br />
            <b>Android (Chrome):</b> tap the ⋮ menu, then “Install app” or “Add to Home screen”.
          </p>
          <p className="muted">Installing keeps your data safe from automatic browser cleanup and opens it full-screen like a normal app.</p>
        </section>
      )}

      <section className="card">
        <h2>Your data</h2>
        <p className="muted">
          Everything is stored privately on this device. Calendar events leave it only to sync with Apple Calendar if you connect it. With notifications on, the text and time of upcoming reminders are stored on the notification server until they’re sent.
          {persisted === false && ' Storage is not yet marked permanent, so make sure to install the app and keep a backup.'}
        </p>
        <div className="actions start">
          <button className="btn" onClick={() => exportAll().then(() => setMsg('Backup created.'))}>
            Save backup
          </button>
          <button className="btn" onClick={() => fileRef.current?.click()}>
            Restore backup
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f || !confirm('Replace everything in the app with this backup?')) return;
            try {
              await importAll(f);
              setMsg('Backup restored.');
            } catch (err) {
              setMsg(`Couldn't restore: ${(err as Error).message}`);
            }
          }}
        />
        {msg && <p className="note">{msg}</p>}
      </section>

      <p className="muted small center">
        App icon horse:{' '}
        <a href="https://github.com/jdecked/twemoji" target="_blank" rel="noopener noreferrer">
          Twemoji
        </a>{' '}
        © Twitter, Inc. and contributors,{' '}
        <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">
          CC-BY 4.0
        </a>
        .
      </p>
    </>
  );
}

/** What Bronco has picked up from how she uses it, and what it didn't understand (to teach it). */
function LearnedCard() {
  const [, bump] = useState(0);
  const learned = summary();
  const missed = misses();
  return (
    <section className="card">
      <h2>What Bronco has learned</h2>
      <p className="muted">
        Bronco remembers your usual times and the extra steps you add around appointments, so it can suggest them next time. This stays on this phone.
      </p>
      {learned.length ? (
        <ul className="plain small">
          {learned.slice(0, 12).map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      ) : (
        <p className="muted small">Nothing yet. It learns as you add things.</p>
      )}
      {missed.length > 0 && (
        <>
          <h3 className="small">Things it didn’t understand</h3>
          <p className="muted small">Share these with whoever set up Bronco, so it can learn them.</p>
          <ul className="plain small">
            {missed.slice(0, 10).map((m) => (
              <li key={m.at}>“{m.text}”</li>
            ))}
          </ul>
        </>
      )}
      <div className="actions start">
        {missed.length > 0 && (
          <button
            className="btn"
            onClick={() => {
              clearMisses();
              bump((n) => n + 1);
            }}
          >
            Clear that list
          </button>
        )}
        {learned.length > 0 && (
          <button
            className="btn"
            onClick={() => {
              if (!confirm('Forget everything Bronco has learned?')) return;
              forgetAll();
              bump((n) => n + 1);
            }}
          >
            Forget what it learned
          </button>
        )}
      </div>
    </section>
  );
}
