// Home-screen trip checklists: "Before you leave" from 5 days before departure,
// "Before you come home" from 2 days before the return date.
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type Trip } from '../db';
import { daysBetween, relDays } from '../dates';
import { Check } from '../ui';

export default function TripTodos({ trip, kind, day, onOpen }: { trip: Trip; kind: 'todo' | 'return'; day: string; onOpen: () => void }) {
  const items = useLiveQuery(() => db.tripItems.where('tripId').equals(trip.id!).filter((i) => i.kind === kind).toArray(), [trip.id, kind]) ?? [];
  const done = items.filter((i) => i.done).length;
  const n = daysBetween(day, kind === 'todo' ? trip.start : trip.end);
  const title = kind === 'todo' ? `Before you leave for ${trip.destination}` : `Before you come home from ${trip.destination}`;
  const when = kind === 'todo' ? (n === 0 ? 'Leaving today' : `Leaving ${relDays(n)}`) : n === 0 ? 'Heading home today' : `Heading home ${relDays(n)}`;

  return (
    <section className="card trip-todos sec-travel">
      <div className="trip-now-head">
        <div className="grow">
          <small className="eyebrow">{when}</small>
          <h2>{title}</h2>
        </div>
        <button className="link small" onClick={onOpen}>
          Edit list
        </button>
      </div>
      {items.length === 0 ? (
        <p className="empty">
          No to-dos for this yet.{' '}
          <button className="link small" onClick={onOpen}>
            Add some
          </button>
        </p>
      ) : (
        <>
          <p className="muted small">{done === items.length ? 'All done' : `${done} of ${items.length} done`}</p>
          <div className="progress">
            <span style={{ width: `${(done / items.length) * 100}%` }} />
          </div>
          <ul className="list">
            {items.map((i) => (
              <li key={i.id} className={`row ${i.done ? 'done' : ''}`}>
                <Check done={i.done} onToggle={() => db.tripItems.update(i.id!, { done: !i.done })} label={`${i.done ? 'Undo' : 'Done'}: ${i.text}`} />
                <span className="grow">{i.text}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
