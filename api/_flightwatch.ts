// Watches her flights on the server and sends a push notification when something changes, even with
// the app closed.
//   - The phone sends its upcoming flights with its reminders (push.ts, action "schedule").
//   - About 3 hours before departure, QStash calls /api/flight-check. Each check looks the flight up,
//     compares it with the last check, notifies her of changes (delay, cancellation, gate, takeoff,
//     landing, baggage carousel), and schedules the next check in 30 minutes until it lands.
//   - The free flight-data plan has 100 lookups a month, so the server stops at 85 and leaves the
//     rest for the app.
import { callbackUrl, pushNow, qstash, redis, type Req } from './_push.js';
import { fetchFlight, flightConfigured } from './flight.js';
import type { FlightInfo } from '../src/flightTypes.js';

export interface WatchFlight {
  number: string; // "AA2748"
  date: string; // YYYY-MM-DD (departure day)
  startAt: number; // epoch ms of the first check (about 3h before departure)
  tripId?: number;
  to?: string; // where she's flying, to pick her leg of a multi-stop flight
}
interface Snapshot {
  status: FlightInfo['status'];
  delayMin?: number;
  depTime?: string; // expected departure, airport clock
  gate?: string;
  terminal?: string;
  baggage?: string;
  arrTime?: string;
  fromIata?: string; // which leg (for flights with a connection under the same number)
}
interface Watch extends WatchFlight {
  token: string; // id of the current chain of checks; a check with another token is stale
  msgId?: string;
  last?: Snapshot;
  done?: boolean;
}

const WINDOW_MS = 6.5 * 86_400_000;
const EVERY_MS = 30 * 60_000;
const MONTHLY_BUDGET = 85;
const key = (device: string) => `push:flights:${device}`;
const fieldOf = (f: { number: string; date: string }) => `${f.number}|${f.date}`;
const pretty = (n: string) => n.replace(/^([A-Z0-9]{2})(\d+)$/, '$1 $2');
const clock = (s?: string) => {
  if (!s) return '';
  const [h, m] = s.slice(11, 16).split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

async function load(device: string): Promise<Record<string, Watch>> {
  const h = (await redis().hgetall<Record<string, string | Watch>>(key(device))) ?? {};
  const out: Record<string, Watch> = {};
  for (const [k, v] of Object.entries(h)) out[k] = typeof v === 'string' ? (JSON.parse(v) as Watch) : v;
  return out;
}
const save = (device: string, w: Watch) => redis().hset(key(device), { [fieldOf(w)]: JSON.stringify(w) });

async function queue(device: string, w: Watch, at: number, req?: Req): Promise<Watch> {
  const { messageId } = await qstash().publishJSON({
    url: callbackUrl(req, '/api/flight-check'),
    body: { device, flight: fieldOf(w), token: w.token },
    notBefore: Math.max(Math.floor(at / 1000), Math.floor(Date.now() / 1000)),
    retries: 1,
  });
  return { ...w, msgId: messageId };
}

/** Replaces the phone's watched flights with `incoming`. */
export async function syncFlights(device: string, incoming: unknown, req?: Req) {
  if (!flightConfigured() || !Array.isArray(incoming)) return { flights: 0 };
  const wanted = new Map<string, WatchFlight>();
  for (const f of incoming.slice(0, 20) as WatchFlight[]) {
    if (!f || !/^[A-Z0-9]{2}\d{1,4}$/.test(String(f.number)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(f.date)) || !Number.isFinite(f.startAt)) continue;
    wanted.set(fieldOf(f), { number: f.number, date: f.date, startAt: f.startAt, tripId: Number.isFinite(f.tripId) ? f.tripId : undefined, to: typeof f.to === 'string' ? f.to.slice(0, 60) : undefined });
  }
  const existing = await load(device);
  const gone = Object.keys(existing).filter((k) => !wanted.has(k));
  for (const k of gone) if (existing[k].msgId) await qstash().messages.delete(existing[k].msgId!).catch(() => {});
  if (gone.length) await redis().hdel(key(device), ...gone);

  for (const [k, f] of wanted) {
    const old = existing[k];
    if (old?.done) continue;
    // Already watching (a check is queued or running): keep that chain going.
    if (old?.msgId && (old.last || old.startAt === f.startAt)) continue;
    let w: Watch = { ...old, ...f, token: old?.last ? old.token : crypto.randomUUID() };
    if (old?.msgId) await qstash().messages.delete(old.msgId).catch(() => {}); // start time changed before the first check
    w.msgId = undefined;
    if (f.startAt - Date.now() <= WINDOW_MS) w = await queue(device, w, f.startAt, req);
    await save(device, w);
  }
  return { flights: wanted.size };
}

/** Daily (push-cron): starts watching flights that have come within QStash's 7-day window. */
export async function sweepFlights(device: string, req?: Req) {
  for (const w of Object.values(await load(device))) {
    if (w.done || w.msgId) continue;
    if (w.date < new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10)) {
      await redis().hdel(key(device), fieldOf(w));
      continue;
    }
    if (w.startAt - Date.now() <= WINDOW_MS) await save(device, await queue(device, w, w.startAt, req));
  }
}

function snapshot(f: FlightInfo): Snapshot {
  return {
    status: f.status,
    delayMin: f.delayMin,
    depTime: f.from.expected ?? f.from.scheduled,
    gate: f.from.gate,
    terminal: f.from.terminal,
    baggage: f.to.baggage,
    arrTime: f.to.expected ?? f.to.scheduled,
    fromIata: f.from.iata,
  };
}

/** What changed since the last check, as one notification (or null). Exported for tests. */
export function changes(f: FlightInfo, before: Snapshot | undefined): { title: string; body: string } | null {
  const now = snapshot(f);
  const n = pretty(f.number);
  const to = f.to.city ?? f.to.iata ?? '';
  const lines: string[] = [];
  let title = '';
  // Same number, next leg: her connection landed and the leg from the connecting airport is up.
  if (before?.fromIata && now.fromIata && now.fromIata !== before.fromIata) {
    const from = f.from.city ?? f.from.iata;
    const body = [now.depTime && `Leaves ${from} at ${clock(now.depTime)}`, now.gate && `gate ${now.gate}`].filter(Boolean).join(', ');
    return { title: `${n}: next leg to ${to}`, body: body ? `${body}.` : 'Tap for details.' };
  }
  const was = before?.status;
  if (now.status !== was) {
    if (now.status === 'canceled') title = `${n} was canceled`;
    else if (now.status === 'diverted') title = `${n} was diverted`;
    else if (now.status === 'delayed') title = `${n} is delayed${now.delayMin ? ` ${now.delayMin} min` : ''}`;
    else if (now.status === 'boarding') title = `${n} is boarding`;
    else if (now.status === 'departed' && before) title = `${n} took off${to ? ` for ${to}` : ''}`;
    else if (now.status === 'landed') title = `${n} landed${to ? ` in ${to}` : ''}`;
    else if (now.status === 'scheduled' && was === 'delayed') title = `${n} is back on time`;
  } else if (now.status === 'delayed' && (now.delayMin ?? 0) - (before?.delayMin ?? 0) >= 15) {
    title = `${n} is now delayed ${now.delayMin} min`;
  }
  if (title && now.depTime && ['delayed', 'scheduled'].includes(now.status)) lines.push(`Now leaving ${clock(now.depTime)}.`);
  if (title && now.status === 'departed' && now.arrTime) lines.push(`Arriving about ${clock(now.arrTime)}.`);
  if (before && now.gate && now.gate !== before.gate && !['departed', 'landed', 'canceled'].includes(now.status)) {
    if (!title) title = before.gate ? `${n}: gate changed to ${now.gate}` : `${n} departs from gate ${now.gate}`;
    else lines.push(`Gate ${now.gate}${now.terminal ? `, terminal ${now.terminal}` : ''}.`);
  }
  if (now.baggage && now.baggage !== before?.baggage && ['landed', 'departed'].includes(now.status)) {
    if (!title) title = `${n}: bags at carousel ${now.baggage}`;
    else lines.push(`Bags: carousel ${now.baggage}.`);
  }
  // The first check only speaks up if something is already wrong.
  if (!before && !['canceled', 'diverted', 'delayed'].includes(now.status)) return null;
  return title ? { title, body: lines.join(' ') || 'Tap for details.' } : null;
}

const time12 = (s?: string) => {
  if (!s) return '';
  const [h, m] = s.slice(11, 16).split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

/** One line for the morning summary, e.g. "✈️ UA 1234 ORD→IAH departs 4:30 PM (was 3:45 PM), delayed 45 min, gate B15".
 *  Null when the flight data service isn't set up, the monthly lookups are used up, or it isn't found. */
export async function flightLine(number: string, date: string, to?: string): Promise<string | null> {
  if (!flightConfigured() || !(await underBudget())) return null;
  const f = await fetchFlight(number, date, to);
  if (!f || f.status === 'unknown') return null;
  const n = number.replace(/^([A-Z0-9]{2})(\d)/, '$1 $2');
  const route = f.from.iata && f.to.iata ? ` ${f.from.iata}→${f.to.iata}` : '';
  if (f.status === 'canceled') return `✈️ ${n}${route} is CANCELED`;
  const s = f.from.scheduled;
  const e = f.from.expected;
  const moved = e && s && e !== s;
  const when = f.status === 'departed' || f.status === 'landed' ? '' : moved ? ` departs ${time12(e)} (was ${time12(s)})` : s ? ` departs ${time12(s)}` : '';
  const status =
    f.status === 'delayed' ? (f.delayMin ? `delayed ${f.delayMin >= 60 ? `${Math.floor(f.delayMin / 60)} h ${f.delayMin % 60} min` : `${f.delayMin} min`}` : 'delayed')
    : f.status === 'boarding' ? 'boarding'
    : f.status === 'departed' ? 'in the air'
    : f.status === 'landed' ? 'landed'
    : f.status === 'diverted' ? 'diverted'
    : 'on time';
  const gate = f.from.gate && !['departed', 'landed'].includes(f.status) ? `, gate ${f.from.gate}` : '';
  return `✈️ ${n}${route}${when}, ${status}${gate}`;
}

async function underBudget(): Promise<boolean> {
  const month = `flight:lookups:${new Date().toISOString().slice(0, 7)}`;
  const used = await redis().incr(month);
  if (used === 1) await redis().expire(month, 40 * 86_400);
  return used <= MONTHLY_BUDGET;
}

/** Called by QStash: one check of one flight. */
export async function checkFlight(device: string, field: string, token: string, req?: Req): Promise<string> {
  const w = (await load(device))[field];
  if (!w || w.token !== token || w.done) return 'stale';
  const finish = async (why: string) => {
    await save(device, { ...w, msgId: undefined, done: true });
    return why;
  };
  const tooLate = Date.parse(`${w.date}T00:00:00Z`) + 2 * 86_400_000 < Date.now();
  if (tooLate) return finish('past');
  if (!(await underBudget())) return finish('monthly lookup budget used');

  let f: FlightInfo | null = null;
  try {
    f = await fetchFlight(w.number, w.date, w.to);
  } catch {
    /* service hiccup: try again next time */
  }
  let next: Watch = { ...w, msgId: undefined };
  if (f && f.status !== 'unknown') {
    const msg = changes(f, w.last);
    if (msg) await pushNow(device, { ...msg, url: w.tripId ? `/?tab=travel&trip=${w.tripId}` : '/?tab=travel', tag: `flight-${field}-${Date.now()}` });
    next.last = snapshot(f);
    if (f.status === 'landed' || f.status === 'canceled') {
      // One more check after landing catches the baggage carousel, if it wasn't known yet.
      if (f.status === 'landed' && !f.to.baggage && !w.last?.baggage && w.last?.status !== 'landed') next = await queue(device, next, Date.now() + 20 * 60_000, req);
      else return finish(f.status);
      await save(device, next);
      return 'checked';
    }
  }
  next = await queue(device, next, Date.now() + EVERY_MS, req);
  await save(device, next);
  return 'checked';
}
