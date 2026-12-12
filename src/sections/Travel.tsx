import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type Trip, type TripItem } from '../db';
import { addDays, daysBetween, pretty, relDays, today } from '../dates';
import { Check, Empty, Header, Icon, Sheet } from '../ui';
import { createTrip } from '../trips';
import { notifyAdded } from '../notify';
import FlightStatus from './FlightStatus';
import { clock, destinationOf, flightNumbers, lookupFlight, prettyNumber } from '../flights';

export function tripStatus(t: Trip) {
  const n = daysBetween(today(), t.start);
  if (n > 0) return `Leaves ${relDays(n)}`;
  if (today() <= t.end) return 'Happening now';
  return 'Past trip';
}

export default function Travel({ initialTrip }: { initialTrip?: number }) {
  const trips = useLiveQuery(() => db.trips.orderBy('start').toArray(), []) ?? [];
  const [openId, setOpenId] = useState<number | null>(initialTrip ?? null);
  const [editing, setEditing] = useState<Trip | null>(null);
  const open = trips.find((t) => t.id === openId);

  if (open) return <TripDetail trip={open} onBack={() => setOpenId(null)} />;

  const upcoming = trips.filter((t) => t.end >= today());
  const past = trips.filter((t) => t.end < today()).reverse();

  return (
    <>
      <Header
        title="Travel"
        sub="Trips & packing"
        action={
          <button
            className="btn primary round"
            aria-label="New trip"
            onClick={() => setEditing({ destination: '', start: addDays(today(), 14), end: addDays(today(), 17) })}
          >
            <Icon name="plus" />
          </button>
        }
      />
      {trips.length === 0 && <Empty>No trips yet. Tap + to plan one. You'll get a packing list and pre-trip checklist to start from.</Empty>}
      {upcoming.map((t) => (
        <TripCard key={t.id} t={t} onOpen={() => setOpenId(t.id!)} />
      ))}
      {past.length > 0 && <h3 className="section-label">Past</h3>}
      {past.map((t) => (
        <TripCard key={t.id} t={t} onOpen={() => setOpenId(t.id!)} />
      ))}
      {editing && <TripForm initial={editing} onClose={() => setEditing(null)} onCreated={(id) => setOpenId(id)} />}
    </>
  );
}

function TripCard({ t, onOpen }: { t: Trip; onOpen: () => void }) {
  const n = daysBetween(today(), t.start);
  return (
    <button className="card trip-card" onClick={onOpen}>
      <div className="grow">
        <strong>{t.destination}</strong>
        <small className="muted block">
          {pretty(t.start)} – {pretty(t.end)}
        </small>
      </div>
      {n > 0 ? (
        <div className="countdown">
          <b>{n}</b>
          <small>day{n === 1 ? '' : 's'}</small>
        </div>
      ) : (
        <span className="pill">{tripStatus(t)}</span>
      )}
    </button>
  );
}

function TripDetail({ trip, onBack }: { trip: Trip; onBack: () => void }) {
  const items = useLiveQuery(() => db.tripItems.where('tripId').equals(trip.id!).toArray(), [trip.id]) ?? [];
  const [editing, setEditing] = useState(false);
  return (
    <>
      <button className="link back" onClick={onBack}>
        <Icon name="back" size={18} /> All trips
      </button>
      <Header title={trip.destination} sub={`${pretty(trip.start)} – ${pretty(trip.end)} · ${tripStatus(trip)}`} action={<button className="btn" onClick={() => setEditing(true)}>Edit</button>} />
      <section className="card details">
        <Detail label="Flight" value={trip.flight} />
        <FlightStatus trip={trip} />
        <Detail label="Hotel" value={[trip.hotel, trip.hotelAddress].filter(Boolean).join('\n')} />
        <Detail label="Car" value={trip.car} />
        <Detail label="Notes" value={trip.notes} />
        {!trip.flight && !trip.hotel && !trip.hotelAddress && !trip.car && !trip.notes && (
          <p className="muted">Tap Edit to add flight, hotel and reservation details.</p>
        )}
      </section>
      <Checklist title="Before you go" kind="todo" tripId={trip.id!} items={items} />
      <Checklist title="Packing list" kind="pack" tripId={trip.id!} items={items} />
      <Checklist title="Before you come home" kind="return" tripId={trip.id!} items={items} />
      {editing && <TripForm initial={trip} onClose={() => setEditing(false)} onDeleted={onBack} />}
    </>
  );
}

function Detail({ label, value }: { label: string; value?: string }) {
  if (!value) return null;
  return (
    <div className="detail">
      <small className="eyebrow">{label}</small>
      <p>{value}</p>
    </div>
  );
}

export function Checklist({ title, kind, tripId, items }: { title: string; kind: TripItem['kind']; tripId: number; items: TripItem[] }) {
  const [text, setText] = useState('');
  const list = items.filter((i) => i.kind === kind);
  const done = list.filter((i) => i.done).length;
  return (
    <>
      <h3 className="section-label">
        {title} <span className="muted">{list.length ? `${done}/${list.length}` : ''}</span>
      </h3>
      <ul className="list card">
        {list.map((i) => (
          <li key={i.id} className={`row ${i.done ? 'done' : ''}`}>
            <Check done={i.done} onToggle={() => db.tripItems.update(i.id!, { done: !i.done })} label={i.text} />
            <span className="grow">{i.text}</span>
            <button className="icon-btn faint" onClick={() => db.tripItems.delete(i.id!)} aria-label={`Remove ${i.text}`}>
              <Icon name="x" size={18} />
            </button>
          </li>
        ))}
        <li className="row">
          <form
            className="inline-add"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) {
                db.tripItems.add({ tripId, kind, text: text.trim(), done: false });
                notifyAdded(`Added to ${title}`, text.trim(), `/?tab=travel&trip=${tripId}`);
              }
              setText('');
            }}
          >
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Add item…" />
          </form>
        </li>
      </ul>
    </>
  );
}

function TripForm({ initial, onClose, onCreated, onDeleted }: { initial: Trip; onClose: () => void; onCreated?: (id: number) => void; onDeleted?: () => void }) {
  const [t, setT] = useState(initial);
  const set = (p: Partial<Trip>) => setT((cur) => ({ ...cur, ...p }));
  // Typing a flight number fills in the destination from the flight's route.
  const [route, setRoute] = useState('');
  const [autoDest, setAutoDest] = useState(''); // the destination we filled in, so we can update it
  const firstFlight = flightNumbers(t.flight)[0];
  useEffect(() => {
    setRoute('');
    if (!firstFlight || !t.start) return;
    const timer = setTimeout(async () => {
      try {
        const r = await lookupFlight(firstFlight, t.start, false, t.destination.trim() && t.destination !== autoDest ? t.destination.trim() : undefined);
        const f = r.flight;
        if (!f) return;
        const dest = destinationOf(f);
        setRoute(`${prettyNumber(firstFlight)}: ${f.from.city ?? f.from.iata ?? ''} (${f.from.iata ?? '?'}) → ${f.to.city ?? f.to.iata ?? ''} (${f.to.iata ?? '?'})${f.from.scheduled ? `, leaves ${clock(f.from.scheduled)}` : ''}`);
        if (!dest) return;
        setT((cur) => {
          if (cur.destination.trim() && cur.destination !== autoDest) return cur; // she typed her own
          setAutoDest(dest);
          return { ...cur, destination: dest };
        });
      } catch {
        /* offline: she can type the destination */
      }
    }, 700);
    return () => clearTimeout(timer);
  }, [firstFlight, t.start]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Sheet title={initial.id ? 'Edit trip' : 'New trip'} onClose={onClose}>
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!t.destination.trim()) return;
          if (initial.id) {
            const end = t.end < t.start ? t.start : t.end;
            await db.trips.put({ ...t, destination: t.destination.trim(), end });
          } else {
            onCreated?.(await createTrip(t));
          }
          onClose();
        }}
      >
        <label>
          Destination
          <input autoFocus value={t.destination} onChange={(e) => set({ destination: e.target.value })} placeholder="Chicago" />
        </label>
        <div className="two">
          <label>
            Leave
            <input type="date" value={t.start} onChange={(e) => set({ start: e.target.value })} />
          </label>
          <label>
            Return
            <input type="date" value={t.end} onChange={(e) => set({ end: e.target.value })} />
          </label>
        </div>
        <label>
          Flight
          <input value={t.flight ?? ''} onChange={(e) => set({ flight: e.target.value })} placeholder="AA 1234 out, AA 5678 back · conf ABC123" />
          {route && <small className="muted">{route}{autoDest && t.destination === autoDest ? ' · destination filled in' : ''}</small>}
        </label>
        <label>
          Hotel
          <input value={t.hotel ?? ''} onChange={(e) => set({ hotel: e.target.value })} placeholder="Name, confirmation #" />
        </label>
        <label>
          Hotel address
          <input value={t.hotelAddress ?? ''} onChange={(e) => set({ hotelAddress: e.target.value })} placeholder="Street and city, for the map" />
        </label>
        <label>
          Rental car
          <input value={t.car ?? ''} onChange={(e) => set({ car: e.target.value })} />
        </label>
        <label>
          Notes
          <textarea rows={3} value={t.notes ?? ''} onChange={(e) => set({ notes: e.target.value })} />
        </label>
        <div className="actions">
          {initial.id && (
            <button
              type="button"
              className="btn danger"
              onClick={async () => {
                if (!confirm(`Delete trip to ${initial.destination}?`)) return;
                await db.tripItems.where('tripId').equals(initial.id!).delete();
                await db.trips.delete(initial.id!);
                onClose();
                onDeleted?.();
              }}
            >
              Delete trip
            </button>
          )}
          <button className="btn primary" type="submit">
            Save
          </button>
        </div>
      </form>
    </Sheet>
  );
}
