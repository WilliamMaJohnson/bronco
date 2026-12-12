// Push notifications, phone side.
//  - Turning them on subscribes this phone with the server (api/push.ts).
//  - Whenever her data changes, the full list of upcoming reminders is rebuilt here and sent to the
//    server, which delivers each one at its time even when the app is closed.
//  - "Added" notifications (a trip, chore, event, checklist item, grocery order) show right away.
import { liveQuery } from 'dexie';
import { db, type CalEvent } from './db';
import { addDays, eventsOn, parse, pretty, prettyTime, today } from './dates';
import { nextOrderDate, suggestedOrder, topUp } from './groceryOrder';
import { itemStore, storeList } from './stores';
import { cachedFlight, clock, prettyNumber, tripFlights } from './flights';
import { dueChecklists, eventLabel, tripEvents } from './trips';
import { describe, findClashes, isOk, slotsOn } from './conflicts';
import { getPasscode } from './assistant';

export interface Reminder {
  id: string;
  at: number;
  title: string;
  body: string;
  url?: string;
  // Flights leaving that day: the server looks each one up when it sends the reminder and puts
  // the current time, status and gate first. `text` is what to say if the lookup fails.
  flights?: { number: string; date: string; to?: string; text: string }[];
}

const ENABLED_KEY = 'pushEnabled';
const DEVICE_KEY = 'pushDevice';
const SENT_KEY = 'pushLastSchedule';

const ls = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string | null) => {
    try {
      if (v === null) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    } catch {
      /* storage unavailable */
    }
  },
};

function deviceId(): string {
  let d = ls.get(DEVICE_KEY);
  if (!d) {
    d = crypto.randomUUID();
    ls.set(DEVICE_KEY, d);
  }
  return d;
}

async function api<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch('/api/push', {
    method: 'POST',
    keepalive: true, // finishes even if she closes the app right after adding something
    headers: { 'Content-Type': 'application/json', 'x-app-passcode': getPasscode() },
    body: JSON.stringify({ device: deviceId(), ...body }),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (res.status === 401) throw new Error('Notifications need the app passcode. Add it in Settings.');
  if (res.status === 429) throw new Error('Too many wrong passcodes. Try again in an hour.');
  if (!res.ok) throw new Error(data.error ?? `Something went wrong (${res.status}).`);
  return data;
}

// ---------- state ----------

export type PushState = 'unsupported' | 'install-first' | 'blocked' | 'off' | 'on';

const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

export function pushState(): PushState {
  if (isIOS() && !standalone()) return 'install-first'; // iPhone only allows push for home-screen apps
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return ls.get(ENABLED_KEY) === '1' && Notification.permission === 'granted' ? 'on' : 'off';
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const reg = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, no) => setTimeout(() => no(new Error("The app's background worker isn't running. Open the installed app and try again.")), 8000)),
  ]);
  return reg;
}

/** Must be called from a tap (browsers only ask for permission in response to one). */
export async function enablePush(): Promise<void> {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error(perm === 'denied' ? 'Notifications are blocked. Allow them in your phone settings for this app.' : 'Notifications were not allowed.');
  const { publicKey, missing } = await api<{ publicKey: string | null; missing: string[] }>({ action: 'config' });
  if (!publicKey || missing.length) throw new Error(`Notifications aren't set up on the server yet (missing: ${missing.join(', ')}).`);
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  await api({ action: 'subscribe', subscription: sub.toJSON() });
  ls.set(ENABLED_KEY, '1');
  ls.set(SENT_KEY, null);
  await syncReminders();
}

export async function disablePush(): Promise<void> {
  ls.set(ENABLED_KEY, null);
  ls.set(SENT_KEY, null);
  try {
    const reg = await registration();
    await (await reg.pushManager.getSubscription())?.unsubscribe();
  } finally {
    await api({ action: 'unsubscribe' }).catch(() => {});
  }
}

export const sendTestPush = () => api({ action: 'test' });

/** Shows a notification right away on this phone (used when something is added). */
export async function notifyAdded(title: string, body: string, url = '/') {
  if (pushState() !== 'on') return;
  try {
    const reg = await registration();
    await reg.showNotification(title, { body, icon: '/pwa-192.png', badge: '/pwa-192.png', data: { url }, tag: `added-${Date.now()}` });
  } catch {
    /* not critical */
  }
}

// ---------- building the reminder list ----------

const at = (day: string, h: number, m = 0) => {
  const d = parse(day);
  d.setHours(h, m, 0, 0);
  return d.getTime();
};
const ahead = (mins: number) =>
  mins % 1440 === 0 ? `${mins / 1440} day${mins === 1440 ? '' : 's'}` : mins % 60 === 0 ? `${mins / 60} hour${mins === 60 ? '' : 's'}` : `${mins} minutes`;
const list = (names: string[], max = 4) => (names.length <= max ? names.join(', ') : `${names.slice(0, max).join(', ')} and ${names.length - max} more`);

export async function buildReminders(): Promise<Reminder[]> {
  const t = today();
  const [trips, tripItems, tasks, grocery, events] = await Promise.all([db.trips.toArray(), db.tripItems.toArray(), db.tasks.toArray(), db.grocery.toArray(), db.events.toArray()]);
  const out: Reminder[] = [];

  // Trip checklists: 5 days before leaving, 2 days before coming home (same days they appear on Home).
  for (const trip of trips.filter((x) => x.end >= t)) {
    const open = (kind: string) => tripItems.filter((i) => i.tripId === trip.id && i.kind === kind && !i.done).length;
    const url = `/?tab=travel&trip=${trip.id}`;
    const leave = addDays(trip.start, -5);
    const todo = open('todo');
    out.push({
      id: `trip-${trip.id}-leave`,
      at: at(leave < t ? t : leave, 9),
      title: `Get ready for ${trip.destination}`,
      body: `You leave ${pretty(trip.start, { weekday: 'long', month: 'short', day: 'numeric' })}. ${todo ? `${todo} to-do${todo === 1 ? '' : 's'} on your "Before you leave" list.` : 'Your "Before you leave" list is on Home.'}`,
      url,
    });
    const back = addDays(trip.end, -2);
    const ret = open('return');
    out.push({
      id: `trip-${trip.id}-return`,
      at: at(back < t ? t : back, 9),
      title: `Heading home from ${trip.destination} soon`,
      body: `You're back ${pretty(trip.end, { weekday: 'long', month: 'short', day: 'numeric' })}. ${ret ? `${ret} thing${ret === 1 ? '' : 's'} on your "Before you come home" list.` : 'Your "Before you come home" list is on Home.'}`,
      url,
    });
  }

  // Chores with a time (appointments like the dentist): a reminder 1 hour before.
  for (const task of tasks) {
    if (!task.time || task.nextDue < t || task.nextDue > addDays(t, 30)) continue;
    const [h, m] = task.time.split(':').map(Number);
    out.push({ id: `task-${task.id}-${task.nextDue}`, at: at(task.nextDue, h, m) - 3_600_000, title: task.title, body: `In 1 hour, at ${prettyTime(task.time)}`, url: '/?tab=calendar' });
  }

  // Every morning at 7:30: the day's to-do list, matching Home (chores due or overdue, the day's
  // events, and trip checklists). Rebuilt whenever she checks something off.
  const allEvents = [...events, ...tripEvents(trips)];
  const first = (ls.get('name') ?? '').trim(); // her first name from Settings
  const hello = first ? `Good morning, ${first}` : 'Good morning';
  for (let n = 0; n < 14; n++) {
    const day = addDays(t, n);
    const chores = tasks.filter((x) => x.nextDue <= day).sort((a, b) => (a.time ?? '99').localeCompare(b.time ?? '99'));
    const overdue = chores.filter((x) => x.nextDue < day).length;
    const evs = (eventsOn(allEvents, day) as CalEvent[]).sort((a, b) => (a.time ?? '').localeCompare(b.time ?? ''));
    const lists = trips.flatMap((x) =>
      dueChecklists(x, day)
        .filter((kind) => tripItems.some((i) => i.tripId === x.id && i.kind === kind && !i.done))
        .map((kind) => (kind === 'todo' ? `pack for ${x.destination}` : `get ready to leave ${x.destination}`)),
    );
    const flights = trips
      .flatMap((x) => tripFlights(x))
      .filter((f) => f.date === day)
      .map((f) => {
        const dep = cachedFlight(f.number, f.date)?.from.scheduled;
        return { number: f.number, date: f.date, to: f.to, text: `✈️ ${prettyNumber(f.number)}${dep ? ` departs ${clock(dep)}` : ' today'}` };
      });
    const items = [
      ...flights.map((f) => f.text),
      ...evs.map((e) => (e.time ? `${eventLabel(e, day)} at ${prettyTime(e.time)}` : eventLabel(e, day))),
      ...chores.map((x) => (x.time ? `${x.title} at ${prettyTime(x.time)}` : x.title)),
      ...lists.map((x) => x[0].toUpperCase() + x.slice(1)),
    ];
    const count = items.length;
    out.push({
      id: `morning-${day}`,
      at: at(day, 7, 30),
      title: hello,
      body: count ? `${count} thing${count === 1 ? '' : 's'} today: ${list(items, 5)}${overdue ? ` (${overdue} overdue)` : ''}` : 'Nothing on your to-do list today.',
      url: '/?tab=home',
      ...(flights.length ? { flights } : {}),
    });
  }

  // Schedule conflicts and tight squeezes: 48 hours ahead, and again at 24 hours if she hasn't moved
  // anything or tapped "It's fine". Fixing it rebuilds this list, which drops the reminder.
  // One notification per day, covering all of that day's issues.
  for (let n = 0; n < 16; n++) {
    const day = addDays(t, n);
    const found = findClashes(slotsOn(events, tasks, day), day).filter((c) => !isOk(c));
    if (!found.length) continue;
    const first = Math.min(...found.map((c) => c.a.start));
    const start = at(day, Math.floor(first / 60), first % 60);
    const kind = found.length > 1 ? `${found.length} schedule issues` : found[0].kind === 'overlap' ? 'Schedule conflict' : 'Tight squeeze';
    const body = `${found.slice(0, 2).map(describe).join('. ')}${found.length > 2 ? `. And ${found.length - 2} more` : ''}. Tap to adjust, or mark it fine.`;
    const sig = found.map((c) => c.key).join('.').slice(0, 40);
    for (const ahead of [48, 24]) {
      const d = new Date(start - ahead * 3_600_000);
      if (d.getHours() < 7) d.setHours(7, 0, 0, 0); // not before 7am
      else if (d.getHours() >= 21) d.setHours(20, 0, 0, 0); // nor late at night
      out.push({
        id: `clash-${day}-${sig}-${ahead}`,
        at: d.getTime(),
        title: `${kind} ${ahead === 24 ? 'tomorrow' : `on ${pretty(day, { weekday: 'long' })}`}`,
        body,
        url: `/?tab=calendar&day=${day}`,
      });
    }
  }

  // Groceries, from her order history: her usual order day and rhythm, and what will have run out by then.
  const due = nextOrderDate(grocery);
  if (due) {
    const nowH = new Date().getHours();
    const day = due > t ? due : nowH < 9 ? t : addDays(t, 1); // overdue: nudge once a day
    const short = (n: string) => n.replace(/,.*/, '').replace(/^Organic /, '');
    const dueItems = suggestedOrder(grocery, day);
    const suggest = dueItems.map((i) => short(i.name));
    const from = (items: typeof grocery) => storeList(items.map((i) => itemStore(i, grocery)));
    if (suggest.length)
      out.push({
        id: 'grocery-order',
        at: at(day, 9),
        title: 'Time to order groceries',
        body: `Running low by now: ${list(suggest)}. Tap to order ${suggest.length === 1 ? 'it' : `these ${suggest.length}`} from ${from(dueItems)}.`,
        url: '/?tab=groceries&suggest=1&order=wf',
      });
    const top = topUp(grocery);
    if (top)
      out.push({
        id: 'grocery-topup',
        at: at(top.date, 9),
        title: 'Quick top-up?',
        body: `${list(top.items.map((i) => short(i.name)))} usually run out about now, a few days before your next big order. Tap to order them from ${from(top.items)}.`,
        url: '/?tab=groceries&suggest=topup&order=wf',
      });
  }

  // Calendar: 1 hour before timed events, 8am for all-day ones (next 2 weeks).
  for (let n = 0; n < 14; n++) {
    const day = addDays(t, n);
    for (const e of eventsOn(events, day) as CalEvent[]) {
      const key = `ev-${e.uid ?? e.id}-${day}`;
      if (e.time) {
        // Her chosen alert ("remind me at 2pm" = at 2pm), else 1 hour before. If 1 hour before has
        // already passed (she added it at the last minute), alert at the start instead of never.
        const [h, m] = e.time.split(':').map(Number);
        const start = at(day, h, m);
        let mins = e.alert ?? 60;
        if (e.alert === undefined && start - 3_600_000 <= Date.now() + 30_000) mins = 0;
        out.push({ id: key, at: start - mins * 60_000, title: e.title, body: mins === 0 ? `Now, at ${prettyTime(e.time)}` : `In ${ahead(mins)}, at ${prettyTime(e.time)}`, url: '/?tab=calendar' });
      } else {
        out.push({ id: key, at: at(day, 8), title: `Today: ${e.title}`, body: e.endDate && e.endDate > day ? `Through ${pretty(e.endDate)}` : 'All day', url: '/?tab=calendar' });
      }
    }
  }

  const now = Date.now() + 30_000;
  return out
    .filter((r) => r.at > now)
    .sort((a, b) => a.at - b.at)
    .slice(0, 150);
}

// ---------- flights the server watches for status changes ----------

export interface WatchFlight {
  number: string;
  date: string;
  startAt: number; // first check: 3 hours before departure, or 5am on the day if the time isn't known
  tripId?: number;
  to?: string; // trip destination, for multi-leg flights
}

export async function watchedFlights(): Promise<WatchFlight[]> {
  const t = today();
  const out: WatchFlight[] = [];
  for (const trip of await db.trips.filter((x) => x.end >= t).toArray())
    for (const f of tripFlights(trip)) {
      if (f.date < t) continue;
      const dep = cachedFlight(f.number, f.date)?.from.scheduled; // "YYYY-MM-DD HH:MM", airport clock (her home airport, usually)
      const [h, m] = dep && dep.slice(0, 10) === f.date ? dep.slice(11, 16).split(':').map(Number) : [8, 0];
      out.push({ number: f.number, date: f.date, startAt: at(f.date, h, m) - 3 * 3_600_000, tripId: trip.id, to: f.to });
    }
  return out;
}

// ---------- keeping the server in sync ----------

let timer: ReturnType<typeof setTimeout> | undefined;
let running = false;

export async function syncReminders(): Promise<void> {
  if (pushState() !== 'on' || running) return;
  running = true;
  try {
    const reminders = await buildReminders();
    const flights = await watchedFlights();
    const sig = JSON.stringify([reminders, flights]);
    if (sig === ls.get(SENT_KEY)) return;
    await api({ action: 'schedule', reminders, flights });
    ls.set(SENT_KEY, sig);
  } catch {
    /* try again on the next change or app open */
  } finally {
    running = false;
  }
}

const soon = () => {
  clearTimeout(timer);
  timer = setTimeout(syncReminders, 800);
};

/** Call once at startup: re-syncs when her data changes and whenever the app comes back to the foreground. */
export function startReminderSync() {
  liveQuery(() => Promise.all([db.trips.toArray(), db.tripItems.toArray(), db.tasks.toArray(), db.grocery.toArray(), db.events.toArray()])).subscribe({
    next: soon,
    error: () => {},
  });
  // Back in the app: rebuild (her phone may be in a new time zone, so times are recomputed).
  // Leaving the app: send any pending change right away.
  window.addEventListener('conflicts-changed', soon); // she marked a conflict as fine
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') soon();
    else if (timer !== undefined) {
      clearTimeout(timer);
      syncReminders();
    }
  });
}
