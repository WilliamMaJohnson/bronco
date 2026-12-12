// Testing only (shown while running `npm run dev`): a trip leaving today on a real flight, so the
// Home travel card, map, weather and live flight status can be seen. Removable in one tap.
import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import { addDays, today } from '../dates';
import { createTrip } from '../trips';

const MARK = 'Test trip (Settings → Testing). Delete any time.';
// A real American Airlines flight flying today: Dallas (DFW) 1:10 PM CT → Chicago O'Hare.
const FLIGHT = 'AA 2748';

export default function TestTripTools() {
  const tests = useLiveQuery(() => db.trips.filter((t) => t.notes === MARK).toArray(), []) ?? [];
  const [msg, setMsg] = useState('');
  return (
    <section className="card">
      <h2>Testing: trip with a flight today</h2>
      <p className="muted">
        Adds a Chicago trip leaving today on {FLIGHT} (Dallas → Chicago), with a hotel, so Home shows the travel map, weather and live flight status. Only shown in the development
        version.
      </p>
      <div className="actions start">
        <button
          className="btn primary"
          onClick={async () => {
            if (tests.length) return setMsg('The test trip is already added. Open Home or Travel.');
            await createTrip({
              destination: 'Chicago',
              start: today(),
              end: addDays(today(), 3),
              flight: `${FLIGHT} · 1:10 PM from DFW`,
              hotel: 'The Langham Chicago',
              hotelAddress: '330 N Wabash Ave, Chicago, IL 60611',
              notes: MARK,
            });
            setMsg('Added. Open Home to see the travel card with the flight status, or Travel → Chicago.');
          }}
        >
          Add test trip
        </button>
        {tests.length > 0 && (
          <button
            className="btn"
            onClick={async () => {
              for (const t of tests) {
                await db.tripItems.where('tripId').equals(t.id!).delete();
                await db.trips.delete(t.id!);
              }
              setMsg('Test trip removed.');
            }}
          >
            Remove test trip
          </button>
        )}
      </div>
      {msg && <p className="note">{msg}</p>}
    </section>
  );
}
