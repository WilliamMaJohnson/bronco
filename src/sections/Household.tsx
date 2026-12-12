import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type HouseTask, type Unit } from '../db';
import { addInterval, daysBetween, pretty, prettyTime, relDays, today } from '../dates';
import { Check, Empty, Header, Icon, Sheet } from '../ui';
import { notifyAdded } from '../notify';

export const HOUSE_CATEGORIES = ['Cleaning', 'Maintenance', 'Supplies', 'Bills', 'Other'];

const SUGGESTIONS: Omit<HouseTask, 'nextDue'>[] = [
  { title: 'Replace HVAC air filter', category: 'Maintenance', every: 3, unit: 'month' },
  { title: 'Test smoke detectors', category: 'Maintenance', every: 1, unit: 'month' },
  { title: 'Change smoke detector batteries', category: 'Maintenance', every: 1, unit: 'year' },
  { title: 'Change bed sheets', category: 'Cleaning', every: 1, unit: 'week' },
  { title: 'Clean bathrooms', category: 'Cleaning', every: 1, unit: 'week' },
  { title: 'Vacuum & mop', category: 'Cleaning', every: 1, unit: 'week' },
  { title: 'Clean out fridge', category: 'Cleaning', every: 2, unit: 'week' },
  { title: 'Replace water filter', category: 'Maintenance', every: 2, unit: 'month' },
  { title: 'Restock paper towels & toilet paper', category: 'Supplies', every: 1, unit: 'month' },
  { title: 'Pay rent / mortgage', category: 'Bills', every: 1, unit: 'month' },
];

export function dueLabel(t: HouseTask) {
  const n = daysBetween(today(), t.nextDue);
  if (n < 0) return { text: `Overdue ${-n}d`, cls: 'bad' };
  if (n === 0) return { text: 'Due today', cls: 'warn' };
  return { text: `Due ${relDays(n)}`, cls: n <= 3 ? 'warn' : '' };
}

export async function completeTask(t: HouseTask) {
  const done = today();
  await db.tasks.update(t.id!, { prevDue: t.nextDue, prevLastDone: t.lastDone, lastDone: done, nextDue: addInterval(done, t.every, t.unit) });
}

export async function undoTask(t: HouseTask) {
  if (!t.prevDue) return;
  await db.tasks.update(t.id!, { nextDue: t.prevDue, lastDone: t.prevLastDone, prevDue: undefined, prevLastDone: undefined });
}

export function TaskRow({ t, onEdit }: { t: HouseTask; onEdit?: () => void }) {
  const d = dueLabel(t);
  return (
    <li className={`row ${d.cls === "bad" ? "urgent" : ""}`}>
      <Check done={false} onToggle={() => completeTask(t)} label={`Mark ${t.title} done`} />
      <span className={`grow ${onEdit ? 'tap' : ''}`} onClick={onEdit}>
        {t.title}
        <small className="muted block">
          every {t.every > 1 ? `${t.every} ${t.unit}s` : t.unit} · {t.category}
        </small>
      </span>
      <span className={`pill ${d.cls}`}>{d.text}</span>
    </li>
  );
}

export default function Household() {
  const tasks = useLiveQuery(() => db.tasks.orderBy('nextDue').toArray(), []) ?? [];
  const [editing, setEditing] = useState<HouseTask | null>(null);
  const existing = new Set(tasks.map((t) => t.title));
  const ideas = SUGGESTIONS.filter((s) => !existing.has(s.title));
  const soon = tasks.filter((t) => daysBetween(today(), t.nextDue) <= 7);
  const later = tasks.filter((t) => daysBetween(today(), t.nextDue) > 7);

  return (
    <>
      <Header
        title="Task Manager"
        sub="Set it once, it repeats"
        action={
          <button
            className="btn primary round"
            aria-label="Add task"
            onClick={() => setEditing({ title: '', category: 'Cleaning', every: 1, unit: 'week', nextDue: today() })}
          >
            <Icon name="plus" />
          </button>
        }
      />
      {tasks.length > 0 && (
        <div className="stats3">
          <div className="card sec-today">
            <b>{tasks.filter((x) => x.nextDue <= today()).length}</b>
            <small>Due now</small>
          </div>
          <div className="card sec-groceries">
            <b>{tasks.filter((x) => x.lastDone && daysBetween(x.lastDone, today()) < 7).length}</b>
            <small>Done this week</small>
          </div>
          <div className="card sec-home">
            <b>{tasks.filter((x) => x.nextDue > today() && daysBetween(today(), x.nextDue) <= 7).length}</b>
            <small>Coming up</small>
          </div>
        </div>
      )}
      {tasks.length === 0 && <Empty>No recurring tasks yet. Add your own, or tap a suggestion below.</Empty>}
      {soon.length > 0 && (
        <>
          <h3 className="section-label">This week</h3>
          <ul className="list card">
            {soon.map((t) => (
              <TaskRow key={t.id} t={t} onEdit={() => setEditing(t)} />
            ))}
          </ul>
        </>
      )}
      {later.length > 0 && (
        <>
          <h3 className="section-label">Later</h3>
          <ul className="list card">
            {later.map((t) => (
              <li key={t.id} className="row tap" onClick={() => setEditing(t)}>
                <span className="grow">
                  {t.title}
                  <small className="muted block">{t.category}</small>
                </span>
                <span className="muted">
                  {pretty(t.nextDue)}
                  {t.time && ` · ${prettyTime(t.time)}`}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {ideas.length > 0 && (
        <>
          <h3 className="section-label">Suggestions</h3>
          <div className="chips">
            {ideas.map((s) => (
              <button key={s.title} className="chip" onClick={() => setEditing({ ...s, nextDue: today() })}>
                + {s.title}
              </button>
            ))}
          </div>
        </>
      )}
      {editing && <TaskForm initial={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function TaskForm({ initial, onClose }: { initial: HouseTask; onClose: () => void }) {
  const [t, setT] = useState(initial);
  const set = (p: Partial<HouseTask>) => setT({ ...t, ...p });
  return (
    <Sheet title={initial.id ? 'Edit task' : 'New recurring task'} onClose={onClose}>
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!t.title.trim()) return;
          await db.tasks.put({ ...t, title: t.title.trim(), every: Math.max(1, t.every) });
          if (!initial.id) notifyAdded(`Chore added: ${t.title.trim()}`, `First due ${pretty(t.nextDue, { weekday: 'long', month: 'short', day: 'numeric' })}.`, '/?tab=home');
          onClose();
        }}
      >
        <label>
          Task
          <input autoFocus value={t.title} onChange={(e) => set({ title: e.target.value })} placeholder="Replace air filter" />
        </label>
        <div className="two">
          <label>
            Every
            <input type="number" min={1} inputMode="numeric" value={t.every} onChange={(e) => set({ every: Number(e.target.value) })} />
          </label>
          <label>
            &nbsp;
            <select value={t.unit} onChange={(e) => set({ unit: e.target.value as Unit })}>
              <option value="day">day(s)</option>
              <option value="week">week(s)</option>
              <option value="month">month(s)</option>
              <option value="year">year(s)</option>
            </select>
          </label>
        </div>
        <div className="two">
          <label>
            Next due
            <input type="date" value={t.nextDue} onChange={(e) => set({ nextDue: e.target.value })} />
          </label>
          <label>
            Time (optional)
            <input type="time" value={t.time ?? ''} onChange={(e) => set({ time: e.target.value || undefined })} />
          </label>
        </div>
        <div className="two">
          <label>
            Category
            <select value={t.category} onChange={(e) => set({ category: e.target.value })}>
              {HOUSE_CATEGORIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
        </div>
        {t.lastDone && <p className="muted">Last done {pretty(t.lastDone)}</p>}
        <div className="actions">
          {initial.id && (
            <button
              type="button"
              className="btn danger"
              onClick={async () => {
                await db.tasks.delete(initial.id!);
                onClose();
              }}
            >
              Delete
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
