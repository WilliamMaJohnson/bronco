// POST /api/grocery-link: turns a grocery list into one Instacart shopping-list link.
// Uses the Instacart Developer Platform (free to apply: https://www.instacart.com/company/business/developers).
// Set INSTACART_API_KEY in Vercel. Without it, the app falls back to per-item search links.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { guard } from './_guard.js';

const ENDPOINT = process.env.INSTACART_API_URL ?? 'https://connect.instacart.com/idp/v1/products/products_link';

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage & { body?: unknown }): Promise<unknown> {
  if (req.body !== undefined) return typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 100_000) throw new Error('Request too large');
  }
  return JSON.parse(raw || '{}');
}

export default async function handler(req: IncomingMessage & { body?: unknown }, res: ServerResponse) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  if (!(await guard(req, res))) return;
  const key = process.env.INSTACART_API_KEY;
  if (!key) return send(res, 200, { url: null, reason: 'not-configured' });

  let items: string[];
  try {
    const body = (await readBody(req)) as { items?: unknown };
    if (!Array.isArray(body.items) || !body.items.every((i) => typeof i === 'string')) throw new Error();
    items = (body.items as string[]).slice(0, 100);
  } catch {
    return send(res, 400, { error: 'Bad request' });
  }

  try {
    const r = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        title: 'Grocery list',
        link_type: 'shopping_list',
        line_items: items.map((name) => ({ name, display_text: name })),
      }),
    });
    if (!r.ok) return send(res, 200, { url: null, reason: `instacart-${r.status}` });
    const data = (await r.json()) as { products_link_url?: string };
    return send(res, 200, { url: data.products_link_url ?? null });
  } catch {
    return send(res, 200, { url: null, reason: 'instacart-unreachable' });
  }
}
