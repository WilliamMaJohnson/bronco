// POST /api/push-send: called by Upstash QStash at a reminder's time. Verifies QStash's signature.
import { Receiver } from '@upstash/qstash';
import type { ServerResponse } from 'node:http';
import { deliver, readRaw, send, validDevice, type Req } from './_push.js';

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
  const { device, id, sig } = JSON.parse(raw || '{}') as { device?: unknown; id?: string; sig?: string };
  if (!validDevice(device) || !id || !sig) return send(res, 400, { error: 'Bad request' });
  return send(res, 200, { result: await deliver(device, id, sig) });
}
