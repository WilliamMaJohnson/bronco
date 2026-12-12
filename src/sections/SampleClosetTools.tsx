// Testing only (shown while running `npm run dev`): add or remove 30 sample closet items.
import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { addSampleCloset, removeSampleCloset, sampleCount } from '../sampleCloset';

export default function SampleClosetTools() {
  const count = useLiveQuery(sampleCount, []) ?? 0;
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const run = async (fn: () => Promise<number>, done: (n: number) => string) => {
    setBusy(true);
    try {
      setMsg(done(await fn()));
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card">
      <h2>Testing: sample closet</h2>
      <p className="muted">
        Adds 30 drawn clothing items (shirts, pants, shorts, dresses, shoes, jackets, accessories) with colors and occasions, so outfit picking can be tried. Only shown in the
        development version. {count > 0 && `${count} sample items are in the closet now.`}
      </p>
      <div className="actions start">
        <button className="btn primary" disabled={busy} onClick={() => run(addSampleCloset, (n) => `Added ${n} sample items. Open Closet → Outfit, or ask "pick an outfit for dinner".`)}>
          Add 30 sample items
        </button>
        {count > 0 && (
          <button className="btn danger" disabled={busy} onClick={() => run(removeSampleCloset, (n) => `Removed ${n} sample items.`)}>
            Remove sample items
          </button>
        )}
      </div>
      {msg && <p className="note">{msg}</p>}
    </section>
  );
}
