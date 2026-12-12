// POST /api/assistant: one step of the assistant's tool-use loop.
//
// The app's data lives on the phone, so the phone runs the loop: it sends the conversation here,
// this calls Claude once and returns the reply; when the reply asks for a tool (add a trip,
// look at the wardrobe...), the phone runs it locally and calls back with the result.
// The API key stays on the server. Set ANTHROPIC_API_KEY in Vercel (and locally for `npm run dev`).
// Optional: set ASSISTANT_PASSCODE so only someone who knows it can use the assistant.
import Anthropic from '@anthropic-ai/sdk';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { guard } from './_guard.js';

const MODEL = 'claude-opus-5-5';
const MAX_BODY_BYTES = 4_000_000;

const SYSTEM = `You are the built-in assistant of "Bronco", a personal organizer app used by one person on her phone. It holds her calendar (synced with Apple Calendar when she has connected it), grocery list, recurring household chores, trips, and a wardrobe of clothing photos.

She types short requests such as "create grocery order", "add chicago trip 5/17 to 5/22" or "pick outfit for dinner in nashville". Act on them with the tools rather than describing what she could do. Each request arrives with a <context> block holding today's date, her time zone and a snapshot of her data; use it to resolve relative dates ("Friday", "next weekend") and dates without a year (choose the next upcoming one).

When a request is clear enough to act on, act without asking first: choose sensible defaults and mention them briefly. Ask a short question only when acting would likely do the wrong thing.

Picking outfits: call get_wardrobe to see her actual clothes, and get_weather for the place and date. If the place or event is unfamiliar (a restaurant, venue or event name), use web_search to learn what it is and how people dress there. Then call show_outfit with item ids from her wardrobe only - never invent items. If something essential is missing (no shoes, nothing warm enough), say so.

Grocery orders: add any items she names with add_grocery_items first, then call create_grocery_order once for the whole list. If her list is empty and she asks for an order, add her weekly staples and the items she buys most often (from "Usually buys" in the context), then create the order and say what you included.

The app shows a card for every tool result (the trip, the outfit photos, the order button), so your reply text should be short: one to three plain sentences confirming what you did and anything she should know. No markdown headings or bullet lists, and don't repeat links the card already shows.`;

// Tools run on the phone; only web search runs on Anthropic's side.
const TOOLS: Anthropic.Beta.BetaToolUnion[] = [
  {
    name: 'add_trip',
    description:
      'Create a trip. It appears on her calendar for every day from start to end, with a packing list and pre-trip checklist. Use for any travel plans.',
    input_schema: {
      type: 'object',
      properties: {
        destination: { type: 'string', description: 'City or place, e.g. "Chicago"' },
        start_date: { type: 'string', description: 'Departure date, YYYY-MM-DD' },
        end_date: { type: 'string', description: 'Return date, YYYY-MM-DD' },
        flight: { type: 'string', description: 'Flight details if given' },
        hotel: { type: 'string', description: 'Hotel details if given' },
        car: { type: 'string', description: 'Rental car details if given' },
        notes: { type: 'string' },
      },
      required: ['destination', 'start_date', 'end_date'],
    },
  },
  {
    name: 'add_event',
    description: 'Add an event or reminder to her calendar (saved to Apple Calendar when connected).',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        time: { type: 'string', description: '24-hour HH:MM start time; omit for all-day' },
        end_time: { type: 'string', description: '24-hour HH:MM end time' },
        repeat: { type: 'string', enum: ['none', 'daily', 'weekly', 'monthly', 'yearly'] },
        notes: { type: 'string' },
        alert_minutes_before: { type: 'number', description: 'When to notify her: 0 = at the start time (use for "remind me at 2pm"). Omit for the default of 1 hour before.' },
      },
      required: ['title', 'date'],
    },
  },
  {
    name: 'add_grocery_items',
    description: 'Add items to her grocery list. Items already on the list are left as they are.',
    input_schema: {
      type: 'object',
      properties: { items: { type: 'array', items: { type: 'string' }, description: 'Item names, e.g. ["eggs", "2% milk"]' } },
      required: ['items'],
    },
  },
  {
    name: 'create_grocery_order',
    description:
      'Turn everything currently on her grocery list into an online order link she can open to buy it. Returns the link (or per-item links) and the items included.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'add_chore',
    description: 'Add a recurring household task (cleaning, maintenance, bills, supplies).',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        every: { type: 'integer', minimum: 1 },
        unit: { type: 'string', enum: ['day', 'week', 'month', 'year'] },
        next_due: { type: 'string', description: 'YYYY-MM-DD; defaults to today' },
        time: { type: 'string', description: 'HH:MM (24h), for appointments like the dentist' },
        category: { type: 'string', enum: ['Cleaning', 'Maintenance', 'Supplies', 'Bills', 'Other'] },
      },
      required: ['title', 'every', 'unit'],
    },
  },
  {
    name: 'get_wardrobe',
    description:
      'List the clothes in her wardrobe with ids, category, color, name and occasion tags, plus a small photo of each so you can see them.',
    input_schema: {
      type: 'object',
      properties: {
        categories: {
          type: 'array',
          items: { type: 'string', enum: ['Shirts', 'Pants', 'Shorts', 'Dresses & skirts', 'Shoes', 'Jackets', 'Accessories'] },
          description: 'Only these categories (default: all)',
        },
      },
    },
  },
  {
    name: 'show_outfit',
    description: 'Show her an outfit made of items from her wardrobe, as photos with a short reason.',
    input_schema: {
      type: 'object',
      properties: {
        item_ids: { type: 'array', items: { type: 'integer' }, description: 'Wardrobe item ids from get_wardrobe' },
        title: { type: 'string', description: 'e.g. "Dinner at The Grill, Nashville"' },
        reason: { type: 'string', description: 'One or two sentences on why this works (weather, vibe, colors)' },
      },
      required: ['item_ids', 'title', 'reason'],
    },
  },
  {
    name: 'get_weather',
    description: 'Daily weather forecast (high/low °F, rain chance, conditions) for a place and date, up to 16 days ahead.',
    input_schema: {
      type: 'object',
      properties: {
        location: { type: 'string', description: 'City name, e.g. "Nashville, TN"' },
        date: { type: 'string', description: 'YYYY-MM-DD; defaults to today' },
      },
      required: ['location'],
    },
  },
  { type: 'web_search_20260209', name: 'web_search', max_uses: 3 },
];

let client: Anthropic | undefined;

async function readBody(req: IncomingMessage & { body?: unknown }): Promise<unknown> {
  if (req.body !== undefined) return typeof req.body === 'string' ? JSON.parse(req.body) : req.body; // Vercel pre-parses
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY_BYTES) throw new Error('Request too large');
  }
  return JSON.parse(raw || '{}');
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export default async function handler(req: IncomingMessage & { body?: unknown }, res: ServerResponse) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  if (!(await guard(req, res))) return;
  if (!process.env.ANTHROPIC_API_KEY) return send(res, 503, { error: 'The assistant is not set up yet (missing ANTHROPIC_API_KEY on the server).' });

  let messages: Anthropic.Beta.BetaMessageParam[];
  try {
    const body = (await readBody(req)) as { messages?: unknown };
    if (!Array.isArray(body.messages) || body.messages.length === 0 || body.messages.length > 80) throw new Error('bad messages');
    messages = body.messages as Anthropic.Beta.BetaMessageParam[];
  } catch {
    return send(res, 400, { error: 'Bad request' });
  }

  client ??= new Anthropic();
  try {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default', // if Opus 5.5 declines, the API retries on a suitable model in the same call
      output_config: { effort: 'medium' },
      system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
      tools: TOOLS,
      messages,
    });
    return send(res, 200, { content: response.content, stop_reason: response.stop_reason });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) return send(res, 503, { error: 'The server API key was rejected.' });
    if (err instanceof Anthropic.RateLimitError) return send(res, 429, { error: 'The assistant is busy. Try again in a minute.' });
    if (err instanceof Anthropic.BadRequestError) return send(res, 400, { error: `The request was rejected: ${err.message}` });
    if (err instanceof Anthropic.APIError) return send(res, 502, { error: `The AI service had a problem (${err.status}). Try again.` });
    return send(res, 502, { error: "Couldn't reach the AI service. Check your connection and try again." });
  }
}
