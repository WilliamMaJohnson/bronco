import { daysBetween, pretty } from './dates';
import { notifyAdded } from './notify';
import { db, DEFAULT_RETURN, type CalEvent, type HouseTask, type Trip } from './db';

export const TRAVEL_COLOR = '#0f8f84';
export const CHORE_COLOR = '#ee8a1a';

const DEFAULT_PACK = ['Phone charger', 'Toiletries', 'Toothbrush & toothpaste', 'Medications', 'ID / passport', 'Underwear & socks', 'Sleepwear', 'Headphones'];
const DEFAULT_TODO = ['Check in for flight (24h before)', 'Arrange ride to airport', 'Confirm hotel reservation', 'Hold mail / water plants', 'Download boarding pass'];

/** Saves a new trip with a starter packing list, pre-trip checklist and return checklist. Returns its id. */
export async function createTrip(t: Trip): Promise<number> {
  const end = t.end < t.start ? t.start : t.end;
  const id = (await db.trips.add({ ...t, id: undefined, destination: t.destination.trim(), end })) as number;
  await db.tripItems.bulkAdd([
    ...DEFAULT_TODO.map((text) => ({ tripId: id, kind: 'todo' as const, text, done: false })),
    ...DEFAULT_PACK.map((text) => ({ tripId: id, kind: 'pack' as const, text, done: false })),
    ...DEFAULT_RETURN.map((text) => ({ tripId: id, kind: 'return' as const, text, done: false })),
  ]);
  notifyAdded(`Trip added: ${t.destination.trim()}`, `${pretty(t.start)} – ${pretty(end)}. Packing list and checklists are ready.`, `/?tab=travel&trip=${id}`);
  return id;
}

/** Trips shown as all-day, multi-day calendar entries (derived, not stored as events). */
export function tripEvents(trips: Trip[]): CalEvent[] {
  return trips.map((t) => ({
    title: t.destination,
    date: t.start,
    endDate: t.end > t.start ? t.end : undefined,
    repeat: 'none',
    tripId: t.id,
    color: TRAVEL_COLOR,
    calName: 'Travel',
    notes: t.flight,
  }));
}

/** Repeating chores and appointments, shown on the calendar from their next due date on. */
export function choreEvents(tasks: HouseTask[]): CalEvent[] {
  return tasks.map((t) => ({
    title: t.title,
    date: t.nextDue,
    time: t.time,
    repeat: 'none',
    every: t.every,
    unit: t.unit,
    taskId: t.id,
    color: CHORE_COLOR,
    calName: 'Chores & repeating',
  }));
}

export const repeatLabel = (every: number, unit: string) => (every > 1 ? `every ${every} ${unit}s` : `every ${unit}`);

/** "Leave for Chicago" / "In Chicago" / "Back from Chicago" depending on the day. */
export function eventLabel(e: CalEvent, day: string): string {
  if (e.tripId === undefined) return e.title;
  if (!e.endDate) return `Trip to ${e.title}`;
  if (day === e.date) return `Leave for ${e.title}`;
  if (day === e.endDate) return `Back from ${e.title}`;
  return `In ${e.title}`;
}

/** Which trip checklists belong on the Home screen today: the pre-trip list from 5 days before
 *  leaving through departure day, and the return list from 2 days before coming home. */
export function dueChecklists(t: Trip, day: string): ('todo' | 'return')[] {
  const toStart = daysBetween(day, t.start);
  const toEnd = daysBetween(day, t.end);
  const out: ('todo' | 'return')[] = [];
  if (toStart >= 0 && toStart <= 5) out.push('todo');
  if (toEnd >= 0 && toEnd <= 2) out.push('return');
  return out;
}
