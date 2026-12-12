// Events timed relative to another one: "be at his school 30 minutes before his appointment with the
// doctor" becomes "Be at his school" at 2:30 for a 3:00 doctor appointment, linked to it. When the
// doctor appointment moves (in Bronco or in Apple Calendar), the linked event moves with it.
import { liveQuery } from 'dexie';
import { db, type CalEvent } from './db';
import { addDays, today } from './dates';
import { isSyncing, saveEvent } from './caldav';
import { words } from './memory';

/** A stable way to point at an event: Apple's uid survives syncs; local ids don't change. */
export const refOf = (e: Pick<CalEvent, 'uid' | 'id'>): string | undefined => (e.uid ? `uid:${e.uid}` : e.id !== undefined ? `id:${e.id}` : undefined);

export function byRef(ref: string, events: CalEvent[]): CalEvent | undefined {
  return events.find((e) => refOf(e) === ref);
}

const toMin = (t: string) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** Where the linked event goes: `offset` minutes from the anchor's start or end (can cross midnight). */
export function placeFrom(a: Pick<CalEvent, 'date' | 'time' | 'endTime'>, offset: number, edge: 'start' | 'end'): { date: string; time: string } | null {
  if (!a.time) return null;
  const base = edge === 'end' ? (a.endTime ? toMin(a.endTime) : null) : toMin(a.time);
  if (base === null) return null;
  const total = base + offset;
  const days = Math.floor(total / 1440);
  return { date: addDays(a.date, days), time: hhmm(total - days * 1440) };
}

/**
 * The event she means by "his appointment with the doctor": the upcoming timed event whose title
 * shares the most words with it (doctor = dr = doc...). Soonest first when it's a tie.
 */
export function findTarget(
  phrase: string,
  events: CalEvent[],
  onDay?: string,
  opts: { timed?: boolean; linked?: boolean } = {},
): { event?: CalEvent; tied: CalEvent[] } {
  const { timed = true, linked = false } = opts;
  const want = words(phrase);
  if (!want.length) return { tied: [] };
  const t = today();
  const scored = events
    .filter((e) => (!timed || e.time) && e.tripId === undefined && (onDay ? e.date === onDay : e.date >= t) && e.date <= addDays(t, 90) && (linked || !e.anchor))
    .map((e) => {
      const have = new Set(words(e.title));
      return { e, score: want.filter((w) => have.has(w)).length / want.length };
    })
    .filter((x) => x.score > 0)
    .sort((x, y) => y.score - x.score || x.e.date.localeCompare(y.e.date) || (x.e.time ?? '').localeCompare(y.e.time ?? ''));
  if (!scored.length) return { tied: [] };
  const best = scored[0].score;
  const tied = scored.filter((x) => x.score === best).map((x) => x.e);
  return { event: tied[0], tied };
}

// ---------- keep linked events in step ----------

let timer: ReturnType<typeof setTimeout> | undefined;

async function follow() {
  if (isSyncing()) return; // Apple sync is replacing events right now; check again after
  const events = await db.events.toArray();
  for (const e of events) {
    if (!e.anchor || e.readOnly) continue;
    const a = byRef(e.anchor.ref, events);
    if (!a) continue; // the other event was deleted: leave this one where it is
    const p = placeFrom(a, e.anchor.offset, e.anchor.edge);
    if (!p || (p.date === e.date && p.time === e.time)) continue;
    const shift = toMin(p.time) - toMin(e.time ?? p.time);
    const endTime = e.endTime ? hhmm((((toMin(e.endTime) + shift) % 1440) + 1440) % 1440) : undefined;
    await saveEvent({ ...e, date: p.date, time: p.time, endTime }).catch(() => {});
  }
}

/** Call once at startup. */
export function startAnchors() {
  liveQuery(() => db.events.toArray()).subscribe({
    next: () => {
      clearTimeout(timer);
      timer = setTimeout(follow, 1500);
    },
    error: () => {},
  });
}
