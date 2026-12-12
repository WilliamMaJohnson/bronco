// Shared server code for push notifications (files starting with "_" are not routes on Vercel).
//
// How it works:
//  - The phone subscribes to Web Push and sends its subscription here (push-subscribe).
//  - Whenever her data changes, the phone sends the full list of upcoming reminders (push-schedule).
//    Each reminder is stored in Upstash Redis and handed to Upstash QStash, which calls push-send at
//    the reminder's time. QStash's free plan delays at most 7 days, so reminders further out wait in
//    Redis and a daily Vercel cron (push-cron) hands them over once they're within the window.
//  - push-send delivers the notification with web-push, then forgets the reminder.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Redis } from '@upstash/redis';
import { Client as QStash } from '@upstash/qstash';
import webpush, { type PushSubscription } from 'web-push';

export type Req = IncomingMessage & { body?: unknown };

export interface Reminder {
  id: string;
  at: number; // epoch ms
  title: string;
  body: string;
  url?: string;
  flights?: { number: string; date: string; to?: string; text: string }[];
}
interface Stored extends Reminder {
  sig: string; // content fingerprint; push-send ignores messages for an older version
  msgId?: string; // QStash message id once handed over
}

const WINDOW_MS = 6.5 * 86_400_000; // stay inside QStash's 7-day maximum delay
const MAX_REMINDERS = 200;

export function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export async function readRaw(req: Req): Promise<string> {
  if (req.body !== undefined) return typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 300_000) throw new Error('Request too large');
  }
  return raw;
}


/** What's missing on the server, in words for the Settings screen. Empty when ready. */
export function missingConfig(): string[] {
  const e = process.env;
  const out: string[] = [];
  if (!e.VAPID_PUBLIC_KEY || !e.VAPID_PRIVATE_KEY) out.push('VAPID keys');
  if (!e.VAPID_SUBJECT) out.push('VAPID_SUBJECT');
  if (!(e.UPSTASH_REDIS_REST_URL || e.KV_REST_API_URL)) out.push('Upstash Redis');
  if (!e.QSTASH_TOKEN) out.push('QStash');
  return out;
}

let _redis: Redis | undefined;
export function redis() {
  _redis ??= new Redis({
    url: (process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL)!,
    token: (process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN)!,
  });
  return _redis;
}
let _qstash: QStash | undefined;
// QSTASH_URL picks the region (the US region's keys need it); without it, the default EU region.
export const qstash = () => (_qstash ??= new QStash({ token: process.env.QSTASH_TOKEN!, ...(process.env.QSTASH_URL ? { baseUrl: process.env.QSTASH_URL } : {}) }));

let vapidSet = false;
function vapid() {
  if (vapidSet) return;
  webpush.setVapidDetails(process.env.VAPID_SUBJECT!, process.env.VAPID_PUBLIC_KEY!, process.env.VAPID_PRIVATE_KEY!);
  vapidSet = true;
}

const subKey = (device: string) => `push:sub:${device}`;
const remKey = (device: string) => `push:rem:${device}`;
const DEVICES = 'push:devices';

export const validDevice = (d: unknown): d is string => typeof d === 'string' && /^[a-zA-Z0-9-]{8,64}$/.test(d);

export async function saveSubscription(device: string, sub: PushSubscription) {
  await redis().set(subKey(device), JSON.stringify(sub));
  await redis().sadd(DEVICES, device);
}

export async function removeDevice(device: string) {
  const all = await loadReminders(device);
  await Promise.all(Object.values(all).map((r) => (r.msgId ? qstash().messages.delete(r.msgId).catch(() => {}) : null)));
  await redis().del(subKey(device), remKey(device), `push:flights:${device}`, `push:log:${device}`);
  await redis().srem(DEVICES, device);
}

/** Sends one notification now. Returns false if the phone's subscription is gone (and forgets it). */
export async function pushNow(device: string, r: Pick<Reminder, 'title' | 'body' | 'url'> & { tag?: string }): Promise<boolean> {
  vapid();
  const raw = await redis().get<string | PushSubscription>(subKey(device));
  if (!raw) return false;
  const sub = typeof raw === 'string' ? (JSON.parse(raw) as PushSubscription) : raw;
  try {
    await webpush.sendNotification(sub, JSON.stringify({ title: r.title, body: r.body, url: r.url ?? '/', tag: r.tag }), { TTL: 6 * 3600 });
    return true;
  } catch (e) {
    const code = (e as { statusCode?: number }).statusCode;
    if (code === 404 || code === 410) await removeDevice(device);
    else throw e;
    return false;
  }
}

async function loadReminders(device: string): Promise<Record<string, Stored>> {
  const h = (await redis().hgetall<Record<string, string | Stored>>(remKey(device))) ?? {};
  const out: Record<string, Stored> = {};
  for (const [k, v] of Object.entries(h)) out[k] = typeof v === 'string' ? (JSON.parse(v) as Stored) : v;
  return out;
}

const sigOf = (r: Reminder) => `${r.at}|${r.title}|${r.body}|${r.url ?? ''}|${r.flights ? JSON.stringify(r.flights) : ''}`;

export function callbackUrl(req?: Req, path = '/api/push-send'): string {
  const base =
    process.env.APP_URL ??
    (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : req?.headers.host ? `https://${req.headers.host}` : '');
  return `${base.replace(/\/$/, '')}${path}`;
}

/** Hands a reminder to QStash if it's due within the window. Returns the updated record. */
async function handOver(device: string, r: Stored, req?: Req): Promise<Stored> {
  if (r.msgId || r.at - Date.now() > WINDOW_MS) return r;
  const { messageId } = await qstash().publishJSON({
    url: callbackUrl(req),
    body: { device, id: r.id, sig: r.sig },
    notBefore: Math.max(Math.floor(r.at / 1000), Math.floor(Date.now() / 1000)),
    retries: 2,
  });
  return { ...r, msgId: messageId };
}

/** Replaces the phone's upcoming reminders with `incoming`, rescheduling only what changed. */
export async function syncReminders(device: string, incoming: Reminder[], req?: Req) {
  const now = Date.now();
  const wanted = new Map(
    incoming
      .filter((r) => r && typeof r.id === 'string' && Number.isFinite(r.at) && r.at > now - 60_000 && typeof r.title === 'string')
      .slice(0, MAX_REMINDERS)
      .map((r) => [r.id.slice(0, 100), { id: r.id.slice(0, 100), at: r.at, title: r.title.slice(0, 120), body: String(r.body ?? '').slice(0, 300), url: r.url?.slice(0, 200), ...cleanFlights(r.flights) }]),
  );
  const existing = await loadReminders(device);
  const writes: Record<string, string> = {};
  const removed: string[] = [];

  for (const [id, old] of Object.entries(existing)) {
    const next = wanted.get(id);
    // The phone leaves out reminders due in the next 30 seconds. If it syncs right then, keep the
    // one already queued instead of cancelling it.
    if (!next && old.msgId && old.at < now + 120_000) continue;
    if (!next || sigOf(next) !== old.sig) {
      if (old.msgId) await qstash().messages.delete(old.msgId).catch(() => {});
      if (!next) removed.push(id);
    }
  }
  for (const [id, r] of wanted) {
    const sig = sigOf(r);
    const old = existing[id];
    const rec: Stored = old && old.sig === sig ? old : { ...r, sig };
    const handed = await handOver(device, rec, req);
    if (handed !== old) writes[id] = JSON.stringify(handed);
  }
  if (removed.length) await redis().hdel(remKey(device), ...removed);
  if (Object.keys(writes).length) await redis().hset(remKey(device), writes);
  return { scheduled: wanted.size, changed: Object.keys(writes).length, removed: removed.length };
}

function cleanFlights(f: unknown): Pick<Reminder, 'flights'> {
  if (!Array.isArray(f)) return {};
  const ok = f
    .filter((x) => x && typeof x.number === 'string' && /^[A-Z0-9]{2,3}\d{1,4}[A-Z]?$/i.test(x.number) && /^\d{4}-\d{2}-\d{2}$/.test(String(x.date)))
    .slice(0, 3)
    .map((x) => ({ number: String(x.number).toUpperCase(), date: String(x.date), to: typeof x.to === 'string' ? x.to.slice(0, 80) : undefined, text: String(x.text ?? '').slice(0, 120) }));
  return ok.length ? { flights: ok } : {};
}

/** The morning summary's flights, looked up now: current departure time, status and gate. */
async function withLiveFlights(r: Stored): Promise<string> {
  if (!r.flights?.length) return r.body;
  const { flightLine } = await import('./_flightwatch.js'); // loaded only when needed (it imports this file)
  let body = r.body;
  for (const f of r.flights) {
    const live = await flightLine(f.number, f.date, f.to).catch(() => null);
    if (live && f.text && body.includes(f.text)) body = body.replace(f.text, live);
    else if (live) body = `${live}. ${body}`;
  }
  return body.slice(0, 400);
}

/** Called by QStash at a reminder's time. */
export async function deliver(device: string, id: string, sig: string) {
  const all = await loadReminders(device);
  const r = all[id];
  if (!r || r.sig !== sig) return 'stale';
  const ok = await pushNow(device, { title: r.title, body: await withLiveFlights(r), url: r.url, tag: id });
  await redis().hdel(remKey(device), id);
  await logDelivery(device, { title: r.title, due: r.at, sent: Date.now(), result: ok ? 'sent' : 'phone unsubscribed' });
  return ok ? 'sent' : 'gone';
}

/** The last 30 deliveries per phone, kept 30 days, so a missed reminder can be traced. */
async function logDelivery(device: string, entry: Record<string, unknown>) {
  try {
    const key = `push:log:${device}`;
    await redis().lpush(key, JSON.stringify(entry));
    await redis().ltrim(key, 0, 29);
    await redis().expire(key, 30 * 86_400);
  } catch {
    /* logging is best-effort */
  }
}

/** Daily: hand over reminders that have come within QStash's window; drop ones long past. */
export async function sweep(req?: Req) {
  const devices = (await redis().smembers(DEVICES)) as string[];
  let handed = 0;
  for (const device of devices) {
    const all = await loadReminders(device);
    const writes: Record<string, string> = {};
    const drop: string[] = [];
    for (const r of Object.values(all)) {
      if (!r.msgId && r.at < Date.now() - 86_400_000) drop.push(r.id);
      else if (!r.msgId) {
        const h = await handOver(device, r, req);
        if (h.msgId) {
          writes[r.id] = JSON.stringify(h);
          handed++;
        }
      }
    }
    if (drop.length) await redis().hdel(remKey(device), ...drop);
    if (Object.keys(writes).length) await redis().hset(remKey(device), writes);
  }
  return { devices: devices.length, handed };
}
