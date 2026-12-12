// POST /api/push: the phone's side of push notifications.
//   {action:"config"}                       -> public key and whether the server is set up
//   {action:"subscribe", device, subscription}
//   {action:"unsubscribe", device}
//   {action:"schedule", device, reminders:[{id, at, title, body, url}], flights:[{number, date, startAt, tripId}]}
//                                            (full list of upcoming reminders, and flights to watch)
//   {action:"test", device}                 -> sends one notification right away
// See api/_push.ts for how scheduling works.
import { missingConfig, pushNow, readRaw, removeDevice, saveSubscription, send, syncReminders, validDevice, type Reminder, type Req } from './_push.js';
import type { ServerResponse } from 'node:http';
import type { PushSubscription } from 'web-push';
import { syncFlights } from './_flightwatch.js';
import { guard } from './_guard.js';

export default async function handler(req: Req, res: ServerResponse) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  if (!(await guard(req, res))) return;
  let body: { action?: string; device?: unknown; subscription?: PushSubscription; reminders?: Reminder[]; flights?: unknown };
  try {
    body = JSON.parse((await readRaw(req)) || '{}');
  } catch {
    return send(res, 400, { error: 'Bad request' });
  }

  const missing = missingConfig();
  if (body.action === 'config') return send(res, 200, { publicKey: process.env.VAPID_PUBLIC_KEY ?? null, missing });
  if (missing.length) return send(res, 503, { error: `Notifications aren't set up on the server yet (missing: ${missing.join(', ')}).` });
  if (!validDevice(body.device)) return send(res, 400, { error: 'Bad device id' });
  const device = body.device;

  try {
    switch (body.action) {
      case 'subscribe':
        if (!body.subscription?.endpoint || !body.subscription.keys) return send(res, 400, { error: 'Bad subscription' });
        await saveSubscription(device, body.subscription);
        return send(res, 200, { ok: true });
      case 'unsubscribe':
        await removeDevice(device);
        return send(res, 200, { ok: true });
      case 'schedule':
        if (!Array.isArray(body.reminders)) return send(res, 400, { error: 'reminders must be a list' });
        return send(res, 200, { ...(await syncReminders(device, body.reminders, req)), ...(await syncFlights(device, body.flights ?? [], req)) });
      case 'test': {
        const ok = await pushNow(device, { title: 'Notifications are on', body: "You'll get reminders for trips, chores, groceries and events here.", url: '/' });
        return ok ? send(res, 200, { ok }) : send(res, 404, { error: 'This phone is no longer subscribed. Turn notifications off and on again.' });
      }
      default:
        return send(res, 400, { error: 'Unknown action' });
    }
  } catch (e) {
    return send(res, 502, { error: `Notification service error: ${(e as Error).message}` });
  }
}
