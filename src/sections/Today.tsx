import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type CalEvent } from '../db';
import { daysBetween, eventsOn, pretty, prettyTime, relDays, today } from '../dates';
import { Badge, Check, Icon, Illustration, Sheet } from '../ui';
import { completeTask, undoTask } from './Household';
import { EventForm } from './Calendar';
import { addGrocery } from './Groceries';
import { Thumb, suggestOutfit } from './Wardrobe';
import type { Tab } from '../App';
import { dueChecklists, eventLabel, tripEvents } from '../trips';
import Assistant from './Assistant';
import { setTheme, shownTheme } from '../theme';
import TripNow from './TripNow';
import TripTodos from './TripTodos';

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

type Important = { key: string; sec: string; icon: string; title: string; sub: string; tab: Tab };

export default function Today({ go, name, onSettings }: { go: (t: Tab, tripId?: number) => void; name: string; onSettings: () => void }) {
  const t = today();
  const events = useLiveQuery(() => db.events.toArray(), []) ?? [];
  const tasks = useLiveQuery(() => db.tasks.orderBy('nextDue').toArray(), []) ?? [];
  const groceries = useLiveQuery(() => db.grocery.filter((g) => g.onList && !g.checked).toArray(), []) ?? [];
  const allTrips = useLiveQuery(() => db.trips.toArray(), []) ?? [];
  const trip = useLiveQuery(() => db.trips.orderBy('start').filter((x) => x.end >= t).first(), [t]);
  const tripTodos = useLiveQuery(() => (trip ? db.tripItems.where('tripId').equals(trip.id!).toArray() : []), [trip?.id]) ?? [];
  const clothes = useLiveQuery(() => db.clothes.toArray(), []) ?? [];
  const [outfitSeed, setOutfitSeed] = useState(0);
  const [sheet, setSheet] = useState<'menu' | 'grocery' | CalEvent | null>(null);

  const todays = eventsOn([...events, ...tripEvents(allTrips)], t);
  const pending = tasks.filter((x) => x.nextDue <= t);
  const doneToday = tasks.filter((x) => x.lastDone === t && x.prevDue);
  const totalToday = pending.length + doneToday.length;
  const tripDays = trip ? daysBetween(t, trip.start) : 0;
  const tripLeft = tripTodos.filter((i) => !i.done).length;
  const outfit = useOutfitPreview(clothes, outfitSeed);

  // "Important now": overdue chores, imminent trips, upcoming events today
  const nowTime = new Date().toTimeString().slice(0, 5);
  const important: Important[] = [
    ...pending
      .filter((x) => x.nextDue < t)
      .map((x) => ({ key: `t${x.id}`, sec: 'today', icon: 'home', title: x.title, sub: `Overdue · was due ${relDays(daysBetween(t, x.nextDue))}`, tab: 'home' as Tab })),
    ...(trip && tripDays >= 0 && tripDays <= 3 && tripLeft > 0
      ? [{ key: 'trip', sec: 'travel', icon: 'travel', title: `Get ready for ${trip.destination}`, sub: `Leaves ${relDays(tripDays)} · ${tripLeft} things left`, tab: 'travel' as Tab }]
      : []),
    ...todays
      .filter((e) => e.tripId === undefined && (!e.time || e.time >= nowTime))
      .map((e) => ({ key: `e${e.id}`, sec: 'calendar', icon: 'calendar', title: e.title, sub: e.time ? `Today at ${prettyTime(e.time)}` : 'Today', tab: 'calendar' as Tab })),
  ];
  const top = important[0];

  const stats: { sec: string; icon: string; n: string | number; label: string; tab: Tab }[] = [
    { sec: 'today', icon: 'check', n: pending.length, label: pending.length === 1 ? 'task' : 'tasks', tab: 'home' },
    { sec: 'groceries', icon: 'groceries', n: groceries.length, label: groceries.length === 1 ? 'item to buy' : 'items to buy', tab: 'groceries' },
    { sec: 'calendar', icon: 'calendar', n: todays.length, label: todays.length === 1 ? 'event' : 'events', tab: 'calendar' },
    trip
      ? { sec: 'travel', icon: 'travel', n: tripDays <= 0 ? 'Now' : tripDays, label: tripDays <= 0 ? `in ${trip.destination}` : `days to ${trip.destination}`, tab: 'travel' }
      : { sec: 'travel', icon: 'travel', n: '—', label: 'no trips yet', tab: 'travel' },
  ];

  return (
    <>
      <header className="home-top">
        <button className="who" onClick={onSettings}>
          <span className="avatar">{(name || 'Me').slice(0, 1).toUpperCase()}</span>
          <span className="ellipsis">{name ? `${name}'s day` : 'My day'}</span>
        </button>
        <ThemeToggle />
        <button className="btn primary round" onClick={() => setSheet('menu')} aria-label="Quick add">
          <Icon name="plus" />
        </button>
        <button className="icon-btn soft" onClick={onSettings} aria-label="Settings">
          <Icon name="gear" size={20} />
        </button>
      </header>

      {/* Always first under "My day", so she never scrolls past trip cards to reach it. */}
      <Assistant go={go} />

      {trip && trip.start <= t && <TripNow trip={trip} onOpen={() => go('travel', trip.id)} />}

      {[...allTrips]
        .sort((a, b) => a.start.localeCompare(b.start))
        .flatMap((x) => dueChecklists(x, t).map((kind) => <TripTodos key={`${x.id}-${kind}`} trip={x} kind={kind} day={t} onOpen={() => go('travel', x.id)} />))}

      <section className="card hero">
        <div className="hero-text">
          <p className="sub">{pretty(t, { weekday: "long", month: "long", day: "numeric" })}</p>
          <h2>{greeting()}</h2>
          <ul className="stat-list">
            {stats.map((s) => (
              <li key={s.label}>
                <button onClick={() => go(s.tab)}>
                  <Badge sec={s.sec} icon={s.icon} size={16} />
                  <b className={`sec-${s.sec}`}>{s.n}</b>
                  <span>{s.label}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        <Illustration />
      </section>

      {top && (
        <>
          <h3 className="section-title">Important now</h3>
          <button className="card important" onClick={() => go(top.tab)}>
            <Badge sec={top.sec} icon={top.icon} />
            <span className="grow">
              <b className="block">{top.title}</b>
              <small className="muted">{top.sub}</small>
              {important.length > 1 && <span className="pill bad more">{important.length - 1} more important</span>}
            </span>
            <span className="chev">
              <Icon name="back" size={18} />
            </span>
          </button>
        </>
      )}

      <div className="section-title-row">
        <h3 className="section-title">Today's tasks</h3>
        <button className="link small" onClick={() => go('home')}>
          View all
        </button>
      </div>
      <section className="card">
        {totalToday === 0 ? (
          <p className="empty">Nothing due around the house today ✨</p>
        ) : (
          <>
            <p className="muted small">
              {doneToday.length} of {totalToday} completed
            </p>
            <div className="progress">
              <span style={{ width: `${(doneToday.length / totalToday) * 100}%` }} />
            </div>
            <ul className="list">
              {[...pending, ...doneToday].map((task) => {
                const done = task.lastDone === t && task.nextDue > t;
                return (
                  <li key={task.id} className={`row ${done ? 'done' : ''}`}>
                    <span className="grow">
                      <span className="block ellipsis">{task.title}</span>
                      <small className="muted">
                        {task.category} · {done ? 'Done today' : task.nextDue < t ? <span className="overdue">Overdue</span> : 'Today'}
                      </small>
                    </span>
                    <span className="sec-groceries">
                      <Check done={done} onToggle={() => (done ? undoTask(task) : completeTask(task))} label={`${done ? 'Undo' : 'Complete'} ${task.title}`} />
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>

      {todays.length > 0 && (
        <>
          <div className="section-title-row">
            <h3 className="section-title">Today's schedule</h3>
            <button className="link small" onClick={() => go('calendar')}>
              Calendar
            </button>
          </div>
          <ul className="list card">
            {todays.map((e) => (
              <li
                key={e.tripId !== undefined ? `trip${e.tripId}` : e.id}
                className={`row ${e.tripId !== undefined ? 'tap' : ''}`}
                onClick={() => e.tripId !== undefined && go('travel', e.tripId)}
              >
                <Badge sec={e.tripId !== undefined ? 'travel' : 'calendar'} icon={e.tripId !== undefined ? 'travel' : 'calendar'} size={16} />
                <span className="grow ellipsis">{eventLabel(e, t)}</span>
                <span className="muted small">{e.time ? prettyTime(e.time) : 'All day'}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      {outfit.length > 0 && (
        <>
          <div className="section-title-row">
            <h3 className="section-title">Outfit idea</h3>
            <button className="link small" onClick={() => setOutfitSeed(outfitSeed + 1)}>
              Shuffle
            </button>
          </div>
          <div className="card mini-outfit" onClick={() => go('wardrobe')}>
            {outfit.map((c) => (
              <Thumb key={c.id} c={c} />
            ))}
          </div>
        </>
      )}

      {sheet === 'menu' && (
        <Sheet title="Quick add" onClose={() => setSheet(null)}>
          <div className="quick-grid">
            <button className="card quick" onClick={() => setSheet({ title: '', date: t, repeat: 'none' })}>
              <Badge sec="calendar" icon="calendar" />
              <span>Event</span>
            </button>
            <button className="card quick" onClick={() => setSheet('grocery')}>
              <Badge sec="groceries" icon="groceries" />
              <span>Grocery</span>
            </button>
            <button className="card quick" onClick={() => go('home')}>
              <Badge sec="home" icon="home" />
              <span>Chore</span>
            </button>
            <button className="card quick" onClick={() => go('travel')}>
              <Badge sec="travel" icon="travel" />
              <span>Trip</span>
            </button>
          </div>
        </Sheet>
      )}
      {sheet === 'grocery' && <QuickGrocery onClose={() => setSheet(null)} />}
      {sheet && typeof sheet === 'object' && <EventForm initial={sheet} onClose={() => setSheet(null)} />}
    </>
  );
}

function useOutfitPreview(clothes: Parameters<typeof suggestOutfit>[0], seed: number) {
  const key = `${clothes.map((c) => c.id).join(',')}|${seed}`;
  const [state, setState] = useState({ key: '', ids: [] as number[] });
  let ids = state.ids;
  if (state.key !== key) {
    ids = clothes.length < 2 ? [] : suggestOutfit(clothes, 'Any', 'Mild').slice(0, 4).map((c) => c.id!);
    setState({ key, ids });
  }
  return ids.map((id) => clothes.find((c) => c.id === id)).filter((c) => !!c);
}

function QuickGrocery({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('');
  const [added, setAdded] = useState<string[]>([]);
  return (
    <Sheet title="Add to grocery list" onClose={onClose}>
      <form
        className="add-bar"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!text.trim()) return;
          await addGrocery(text);
          setAdded([...added, text.trim()]);
          setText('');
        }}
      >
        <input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Milk, eggs…" enterKeyHint="done" />
        <button className="btn primary round" aria-label="Add">
          <Icon name="plus" />
        </button>
      </form>
      {added.length > 0 && <p className="note">Added: {added.join(', ')}</p>}
    </Sheet>
  );
}

/** Switches between light and dark. Starts from whatever is showing (the phone's setting until she picks one). */
function ThemeToggle() {
  const [shown, setShown] = useState(shownTheme);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setShown(shownTheme());
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  const next = shown === 'dark' ? 'light' : 'dark';
  return (
    <button
      className="icon-btn soft"
      onClick={() => {
        setTheme(next);
        setShown(next);
      }}
      aria-label={`Switch to ${next} mode`}
      title={`Switch to ${next} mode`}
    >
      <Icon name={shown === 'dark' ? 'today' : 'moon'} size={20} />
    </button>
  );
}
