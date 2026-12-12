// POST /api/caldav: passes Apple Calendar (CalDAV) requests through to iCloud, which browsers can't
// call directly. Only iCloud hosts are allowed (see _caldav-proxy.js); requires the app passcode.
import type { IncomingMessage, ServerResponse } from 'node:http';
// @ts-expect-error plain JS module
import { caldavProxy } from './_caldav-proxy.js';
import { guard } from './_guard.js';

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export default async function handler(req: IncomingMessage & { body?: unknown }, res: ServerResponse) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  if (!(await guard(req, res))) return;
  try {
    let body = req.body;
    if (body === undefined) {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 2_000_000) throw new Error('Request too large');
      }
      body = raw ? JSON.parse(raw) : {};
    } else if (typeof body === 'string') body = JSON.parse(body);
    send(res, 200, await caldavProxy(body || {}));
  } catch (e) {
    send(res, 502, { status: 502, body: String(e instanceof Error ? e.message : e) });
  }
}
