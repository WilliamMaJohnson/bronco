import { useEffect, useState, useSyncExternalStore } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type CalEvent, type Repeat } from '../db';
import { eventsOn, fmt, occursOn, parse, pretty, prettyTime, today } from '../dates';
import { deleteEvent, isSyncing, loadApple, saveEvent, subscribe, syncApple } from '../caldav';
import { Empty, Header, Icon, Sheet } from '../ui';
import { choreEvents, eventLabel, repeatLabel, tripEvents } from '../trips';
import { clashesFor, describe, findClashes, isOk, markOk, slotsOn, type Clash } from '../conflicts';

/** A day to open, from a notification link (/?tab=calendar&day=2026-12-04). */
function openDay(): string | null {
  try {
    const d = sessionStorage.getItem('calendarDay');
    sessionStorage.removeItem('calendarDay');
    return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
  } catch {
    return null;
  }
}

const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

/** Re-renders when Apple sync state changes. */
export function useAppleStatus() {
  const snap = useSyncExternalStore(subscribe, () => `${isSyncing()}|${localStorage.getItem('appleCalendar') ?? ''}`);
  void snap;
  return { cfg: loadApple(), syncing: isSyncing() };
}

function ago(ts?: number) {
  if (!ts) return 'never';
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}

export default function Calendar({ onSettings, onOpenTrip, onOpenChores }: { onSettings?: () => void; onOpenTrip?: (id: number) => void; onOpenChores?: () => void }) {
  const stored = useLiveQuery(() => db.events.toArray(), []) ?? [];
  const trips = useLiveQuery(() => db.trips.toArray(), []) ?? [];
  const tasks = useLiveQuery(() => db.tasks.toArray(), []) ?? [];
  const events = [...stored, ...tripEvents(trips), ...choreEvents(tasks)];
  const { cfg, syncing } = useAppleStatus();
  const [selected, setSelected] = useState(() => openDay() ?? today());
  const [month, setMonth] = useState(() => {
    const d = parse(selected);
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [, bump] = useState(0);
  useEffect(() => {
    const on = () => bump((n) => n + 1);
    const jump = () => {
      const d = openDay();
      if (!d) return;
      setSelected(d);
      setMonth(new Date(parse(d).getFullYear(), parse(d).getMonth(), 1));
    };
    window.addEventListener('conflicts-changed', on);
    window.addEventListener('calendar-day', jump);
    return () => {
      window.removeEventListener('conflicts-changed', on);
      window.removeEventListener('calendar-day', jump);
    };
  }, []);
  const [editing, setEditing] = useState<CalEvent | null>(null);

  const first = month.getDay();
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells: (string | null)[] = Array(first).fill(null);
  for (let i = 1; i <= daysInMonth; i++) cells.push(fmt(new Date(month.getFullYear(), month.getMonth(), i)));

  const shift = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));
  const dayEvents = eventsOn(events, selected);
  const clashes = findClashes(slotsOn(stored, tasks, selected), selected).filter((c) => !isOk(c));

  return (
    <>
      <Header
        title="Calendar"
        sub={month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
        action={
          <button className="btn primary round" onClick={() => setEditing({ title: '', date: selected, repeat: 'none' })} aria-label="Add event">
            <Icon name="plus" />
          </button>
        }
      />

      {cfg ? (
        <div className={`sync-bar ${cfg.lastError ? 'err' : ''}`}>
          <span className="apple-dot" />
          <span className="grow small">
            {syncing ? 'Syncing with Apple Calendar…' : cfg.lastError ? cfg.lastError : `Apple Calendar · synced ${ago(cfg.lastSync)}`}
          </span>
          <button className="link small" disabled={syncing} onClick={() => syncApple().catch(() => {})}>
            Sync now
          </button>
        </div>
      ) : (
        onSettings && (
          <button className="sync-bar tap" onClick={onSettings}>
            <span className="apple-dot off" />
            <span className="grow small">Connect Apple Calendar to see all your events here</span>
            <span className="link small">Set up</span>
          </button>
        )
      )}

      <section className="card">
        <div className="month-nav">
          <button className="icon-btn" onClick={() => shift(-1)} aria-label="Previous month">
            <Icon name="back" />
          </button>
          <button
            className="link"
            onClick={() => {
              const d = new Date();
              setMonth(new Date(d.getFullYear(), d.getMonth(), 1));
              setSelected(today());
            }}
          >
            Today
          </button>
          <button className="icon-btn flip" onClick={() => shift(1)} aria-label="Next month">
            <Icon name="back" />
          </button>
        </div>
        <div className="grid7">
          {WEEKDAYS.map((w, i) => (
            <span key={i} className="wd">
              {w}
            </span>
          ))}
          {cells.map((c, i) => {
            if (!c) return <span key={i} />;
            const on = events.filter((e) => occursOn(e, c));
            const colors = [...new Set(on.map((e) => e.color ?? 'var(--accent)'))].slice(0, 3);
            return (
              <button key={i} className={`day ${c === selected ? 'sel' : ''} ${c === today() ? 'now' : ''}`} onClick={() => setSelected(c)}>
                {parse(c).getDate()}
                {colors.length > 0 && (
                  <span className="dots">
                    {colors.map((col) => (
                      <i key={col} style={{ background: col }} />
                    ))}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </section>

      <h3 className="section-label">{pretty(selected, { weekday: 'long', month: 'long', day: 'numeric' })}</h3>
      {clashes.map((c) => (
        <div key={c.key} className={`clash-box ${c.kind}`} role="status">
          <span className="grow">
            <b className="block">{c.kind === 'overlap' ? 'Schedule conflict' : 'Tight squeeze'}</b>
            <small>{describe(c)}.</small>
          </span>
          <button className="link small" onClick={() => markOk(c)}>
            It's fine
          </button>
        </div>
      ))}
      {dayEvents.length === 0 ? (
        <Empty>Nothing scheduled. Tap + to add an event or reminder.</Empty>
      ) : (
        <ul className="list card">
          {dayEvents.map((e) => (
            <li
              key={e.tripId !== undefined ? `trip${e.tripId}` : e.taskId !== undefined ? `task${e.taskId}` : e.id}
              className="row tap"
              onClick={() => (e.tripId !== undefined ? onOpenTrip?.(e.tripId) : e.taskId !== undefined ? onOpenChores?.() : setEditing(e))}
            >
              <span className="cal-bar" style={{ background: e.color ?? 'var(--accent)' }} />
              <span className="time">{e.time ? prettyTime(e.time) : 'All day'}</span>
              <span className="grow">
                {e.tripId !== undefined && <span className="trip-tag">✈︎ </span>}
                {eventLabel(e, selected)}
                {e.repeat !== 'none' && <small className="muted"> · repeats {e.repeat}</small>}
                {e.every && e.unit && <small className="muted"> · {repeatLabel(e.every, e.unit)}</small>}
                {e.calName && <small className="muted block">{e.calName}</small>}
                {e.notes && <small className="muted block ellipsis">{e.notes}</small>}
              </span>
            </li>
          ))}
        </ul>
      )}

      {editing && <EventForm initial={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

export function EventForm({ initial, onClose }: { initial: CalEvent; onClose: () => void }) {
  const apple = loadApple();
  const [ev, setEv] = useState<CalEvent>(initial);
  const [target, setTarget] = useState(initial.id ? '' : apple?.defaultCal ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [warn, setWarn] = useState<Clash[] | null>(null); // shown once; then "Save anyway"
  const allEvents = useLiveQuery(() => db.events.toArray(), []) ?? [];
  const allTasks = useLiveQuery(() => db.tasks.toArray(), []) ?? [];
  const set = (p: Partial<CalEvent>) => {
    setEv({ ...ev, ...p });
    setWarn(null); // changed the time: check again
  };
  const locked = !!ev.readOnly;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr('');
    try {
      await fn();
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title={locked ? 'Event' : initial.id ? 'Edit event' : 'New event'} onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ev.title.trim() || locked) return;
          if (!warn) {
            const found = clashesFor({ ...ev, time: ev.time || undefined, endTime: ev.time ? ev.endTime : undefined }, allEvents, allTasks);
            if (found.length) return setWarn(found);
          }
          run(() => saveEvent({ ...ev, title: ev.title.trim(), time: ev.time || undefined, endTime: ev.time ? ev.endTime : undefined }, target || undefined));
        }}
      >
        {locked && (
          <p className="note-box">
            This is part of a repeating event from Apple Calendar{ev.calName ? ` (${ev.calName})` : ''}. Open the Calendar app to change it.
          </p>
        )}
        <fieldset disabled={locked || busy}>
          <label>
            What
            <input autoFocus={!locked} value={ev.title} onChange={(e) => set({ title: e.target.value })} placeholder="Dentist, Mom's birthday…" />
          </label>
          <div className="two">
            <label>
              Date
              <input type="date" value={ev.date} onChange={(e) => set({ date: e.target.value })} />
            </label>
            <label>
              Time
              <input type="time" value={ev.time ?? ''} onChange={(e) => set({ time: e.target.value })} />
            </label>
          </div>
          {ev.time && (
            <div className="two">
              <span />
              <label>
                Ends
                <input type="time" value={ev.endTime ?? ''} onChange={(e) => set({ endTime: e.target.value || undefined })} />
              </label>
            </div>
          )}
          <label>
            Repeats
            <select value={ev.repeat} onChange={(e) => set({ repeat: e.target.value as Repeat })}>
              <option value="none">Does not repeat</option>
              <option value="daily">Every day</option>
              <option value="weekly">Every week</option>
              <option value="monthly">Every month</option>
              <option value="yearly">Every year</option>
            </select>
          </label>
          {apple && !initial.id && (
            <label>
              Calendar
              <select value={target} onChange={(e) => setTarget(e.target.value)}>
                {apple.calendars
                  .filter((c) => c.enabled)
                  .map((c) => (
                    <option key={c.url} value={c.url}>
                      {c.name} (Apple)
                    </option>
                  ))}
                <option value="">This phone only</option>
              </select>
            </label>
          )}
          {initial.id && ev.calName && <p className="muted small">In Apple Calendar · {ev.calName}</p>}
          <label>
            Notes
            <textarea rows={2} value={ev.notes ?? ''} onChange={(e) => set({ notes: e.target.value })} />
          </label>
        </fieldset>
        {warn && warn.length > 0 && (
          <div className="clash-box overlap" role="alert">
            <span className="grow">
              <b className="block">{warn.some((c) => c.kind === 'overlap') ? 'This conflicts with your schedule' : 'This is a tight squeeze'}</b>
              {warn.map((c) => (
                <small key={c.key} className="block">
                  {describe(c)}.
                </small>
              ))}
              <small className="muted block">Change the time, or tap Save anyway.</small>
            </span>
          </div>
        )}
        {err && <p className="error">{err}</p>}
        {!locked && (
          <div className="actions">
            {initial.id && (
              <button type="button" className="btn danger" disabled={busy} onClick={() => run(() => deleteEvent(initial))}>
                Delete
              </button>
            )}
            <button className="btn primary" type="submit" disabled={busy}>
              {busy ? 'Saving…' : warn?.length ? 'Save anyway' : 'Save'}
            </button>
          </div>
        )}
      </form>
    </Sheet>
  );
}
