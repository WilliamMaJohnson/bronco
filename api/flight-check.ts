// POST /api/flight-check: called by Upstash QStash to check one of her flights (see api/_flightwatch.ts).
import { Receiver } from '@upstash/qstash';
import type { ServerResponse } from 'node:http';
import { readRaw, send, validDevice, type Req } from './_push.js';
import { checkFlight } from './_flightwatch.js';

export default async function handler(req: Req, res: ServerResponse) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  const raw = await readRaw(req);
  const receiver = new Receiver({
    currentSigningKey: process.env.QSTASH_CURRENT_SIGNING_KEY ?? '',
    nextSigningKey: process.env.QSTASH_NEXT_SIGNING_KEY ?? '',
  });
  const signature = req.headers['upstash-signature'];
  const valid = typeof signature === 'string' && (await receiver.verify({ signature, body: raw }).catch(() => false));
  if (!valid) return send(res, 401, { error: 'bad signature' });
  const { device, flight, token } = JSON.parse(raw || '{}') as { device?: unknown; flight?: string; token?: string };
  if (!validDevice(device) || !flight || !token) return send(res, 400, { error: 'Bad request' });
  return send(res, 200, { result: await checkFlight(device, flight, token, req) });
}
