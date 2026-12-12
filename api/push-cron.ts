// GET /api/push-cron: runs daily (vercel.json). Hands reminders more than a week out to QStash
// once they come within its 7-day limit. Vercel sends "Authorization: Bearer $CRON_SECRET".
import type { ServerResponse } from 'node:http';
import { missingConfig, redis, send, sweep, type Req } from './_push.js';
import { sweepFlights } from './_flightwatch.js';

export default async function handler(req: Req, res: ServerResponse) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) return send(res, 401, { error: 'unauthorized' });
  if (missingConfig().length) return send(res, 503, { error: 'not configured' });
  const out = await sweep(req);
  for (const device of (await redis().smembers('push:devices')) as string[]) await sweepFlights(device, req).catch(() => {});
  return send(res, 200, out);
}
