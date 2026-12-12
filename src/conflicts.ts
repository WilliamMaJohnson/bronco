// Schedule conflicts on her calendar (events plus chores that have a time):
//  - "overlap": two things at the same time, or one starting before the other ends.
//  - "tight":   30 minutes or less from one thing to the next (kid pickups, activities...).
// When an event has no end time, its length is unknown, so the gap is measured start to start:
// pickup at 3:00 and soccer at 3:20 is a 20-minute squeeze, not an overlap.
// She can mark one as fine ("It's fine"); it then stops showing and reminding.
import { db, type CalEvent, type HouseTask } from './db';
import { eventsOn, prettyTime } from './dates';
import { choreEvents } from './trips';

export const TIGHT_MIN = 30;

export interface Slot {
  title: string;
  start: number; // minutes after midnight
  end?: number;
  id?: number; // stored event id (to leave out the event being edited)
  taskId?: number;
  repeats?: boolean; // a repeating event or chore
  ref?: string; // how linked events point at this one
  anchorRef?: string; // set when this one is timed relative to another
}

export interface Clash {
  kind: 'overlap' | 'tight';
  day: string;
  a: Slot; // the earlier one
  b: Slot;
  gap: number; // minutes; negative when they overlap
  key: string;
}

const mins = (t: string) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export const at12 = (m: number) => prettyTime(hhmm(m));

function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** Timed, single-day things on her calendar that day. */
export function slotsOn(events: CalEvent[], tasks: HouseTask[], day: string): Slot[] {
  return eventsOn([...events, ...choreEvents(tasks)], day)
    .filter((e) => e.time && e.tripId === undefined && !(e.endDate && e.endDate !== e.date))
    .map((e) => {
      const start = mins(e.time!);
      const end = e.endTime && mins(e.endTime) > start ? mins(e.endTime) : undefined;
      return { title: e.title, start, end, id: e.id, taskId: e.taskId, repeats: e.repeat !== 'none' || !!e.every, ref: e.uid ? `uid:${e.uid}` : e.id !== undefined ? `id:${e.id}` : undefined, anchorRef: e.anchor?.ref };
    });
}

/** Every overlap that day, plus tight gaps between back-to-back things. */
export function findClashes(slots: Slot[], day: string): Clash[] {
  const s = [...slots].sort((x, y) => x.start - y.start || (x.end ?? x.start) - (y.end ?? y.start));
  const out: Clash[] = [];
  // Two repeating things that clash every week: one "It's fine" covers the whole series.
  const add = (kind: Clash['kind'], a: Slot, b: Slot, gap: number) =>
    out.push({ kind, day, a, b, gap, key: hash(`${a.repeats && b.repeats ? 'series' : day}|${a.title}|${a.start}|${b.title}|${b.start}`) });
  for (let i = 0; i < s.length; i++)
    for (let j = i + 1; j < s.length; j++) {
      const a = s[i];
      const b = s[j];
      // "Be at school 30 minutes before the doctor": tied together on purpose.
      if ((a.anchorRef && a.anchorRef === b.ref) || (b.anchorRef && b.anchorRef === a.ref)) continue;
      const fromEnd = a.end !== undefined ? b.start - a.end : undefined;
      if (b.start === a.start || (fromEnd !== undefined && fromEnd < 0)) add('overlap', a, b, fromEnd ?? 0);
      else if (j === i + 1) {
        const gap = fromEnd ?? b.start - a.start;
        if (gap <= TIGHT_MIN) add('tight', a, b, gap);
      }
    }
  return out;
}

/** What adding or changing `ev` would clash with (leaves out the event itself when editing). */
type NewEv = Pick<CalEvent, 'title' | 'date' | 'time' | 'repeat'> & Partial<Pick<CalEvent, 'id' | 'taskId' | 'endTime' | 'anchor'>>;

export function clashesFor(ev: NewEv, events: CalEvent[], tasks: HouseTask[]): Clash[] {
  if (!ev.time) return [];
  const others = slotsOn(
    events.filter((e) => e.id === undefined || e.id !== ev.id),
    tasks.filter((x) => ev.taskId === undefined || x.id !== ev.taskId),
    ev.date,
  );
  const start = mins(ev.time);
  const end = ev.endTime && mins(ev.endTime) > start ? mins(ev.endTime) : undefined;
  const mine: Slot = { title: ev.title || 'This event', start, end, id: -1, anchorRef: ev.anchor?.ref };
  return findClashes([...others, mine], ev.date).filter((c) => c.a.id === -1 || c.b.id === -1);
}

const when = (x: Slot) => at12(x.start);

/** One sentence, e.g. "Only 20 minutes between Pickup (3:00 PM) and Soccer (3:20 PM)". */
export function describe(c: Clash): string {
  const { a, b } = c;
  if (c.kind === 'overlap')
    return a.start === b.start ? `${a.title} and ${b.title} are both at ${when(a)}` : `${b.title} (${when(b)}) starts before ${a.title} ends (${at12(a.end!)})`;
  if (c.gap === 0) return `${b.title} (${when(b)}) starts right when ${a.title} ends`;
  return a.end !== undefined
    ? `Only ${c.gap} minutes between ${a.title} (ends ${at12(a.end)}) and ${b.title} (${when(b)})`
    : `Only ${c.gap} minutes between ${a.title} (${when(a)}) and ${b.title} (${when(b)})`;
}

/** For replies and the "added" notification: "Heads up: Soccer and Dentist are both at 3:00 PM." Empty if none. */
export async function clashNote(ev: NewEv, onlyTight = false): Promise<string> {
  if (!ev.time) return '';
  const [events, tasks] = await Promise.all([db.events.toArray(), db.tasks.toArray()]);
  const found = clashesFor(ev, events, tasks).filter((c) => !onlyTight || c.kind === 'tight');
  if (!found.length) return '';
  const lines = found.slice(0, 2).map(describe);
  return `Heads up: ${lines.join('. ')}${found.length > 2 ? ` (and ${found.length - 2} more)` : ''}.`;
}

// ---------- ones she said are fine ----------

const OK_KEY = 'conflictsOk';
function okSet(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(OK_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}
export const isOk = (c: Clash) => okSet().has(c.key);
export function markOk(c: Clash) {
  const s = okSet();
  s.add(c.key);
  try {
    localStorage.setItem(OK_KEY, JSON.stringify([...s].slice(-300)));
  } catch {
    /* storage unavailable */
  }
  window.dispatchEvent(new Event('conflicts-changed'));
}
