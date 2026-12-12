// Client half of the assistant: builds context, runs the tool-use loop, and executes tools
// against the data stored on this phone. The model call itself happens in api/assistant.ts.
import type Anthropic from '@anthropic-ai/sdk';
import { db, type CalEvent, type Repeat, type Unit } from './db';
import { addDays, eventsOn, today } from './dates';
import { loadApple, saveEvent } from './caldav';
import { createTrip } from './trips';
import { addGrocery } from './sections/Groceries';
import { notifyAdded } from './notify';
import { todayShopped } from './groceryOrder';
import { clashNote } from './conflicts';

type MessageParam = Anthropic.Beta.BetaMessageParam;
type ContentBlock = Anthropic.Beta.BetaContentBlock;
type ToolUse = Anthropic.Beta.BetaToolUseBlock;
type ToolResult = Anthropic.Beta.BetaToolResultBlockParam;

export type Card =
  | { kind: 'trip'; tripId: number; destination: string; start: string; end: string }
  | { kind: 'event'; title: string; date: string; time?: string; apple: boolean }
  | { kind: 'grocery'; added: string[] }
  | { kind: 'order'; url: string | null; items: string[] }
  | { kind: 'chore'; title: string; every: number; unit: Unit; date?: string; time?: string }
  | { kind: 'outfit'; itemIds: number[]; title: string; reason: string }
  | { kind: 'weather'; place: string; date: string; summary: string };

export interface Turn {
  prompt: string;
  cards: Card[];
  reply: string;
  error?: string;
  options?: string[]; // quick answers to a question, sent as her next request when tapped
}

const PASS_KEY = 'assistantPasscode';
export const getPasscode = () => {
  try {
    return localStorage.getItem(PASS_KEY) ?? '';
  } catch {
    return '';
  }
};
export const setPasscode = (v: string) => {
  try {
    if (v) localStorage.setItem(PASS_KEY, v);
    else localStorage.removeItem(PASS_KEY);
  } catch {
    /* storage unavailable */
  }
};

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-app-passcode': getPasscode() },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (res.status === 401) throw new Error('The assistant needs its passcode. Add it in Settings.');
  if (res.status === 429) throw new Error('Too many wrong passcodes. Try again in an hour.');
  if (!res.ok) throw new Error(data.error ?? `Something went wrong (${res.status}).`);
  return data;
}

// ---------- context ----------

async function buildContext(): Promise<string> {
  const t = today();
  const now = new Date();
  const [events, trips, tasks, allGrocery, clothes] = await Promise.all([
    db.events.toArray(),
    db.trips.toArray(),
    db.tasks.toArray(),
    db.grocery.toArray(),
    db.clothes.toArray(),
  ]);
  const grocery = allGrocery.filter((g) => g.onList && !g.checked);
  const usual = allGrocery.filter((g) => g.timesBought > 0 || g.staple).sort((a, b) => b.timesBought - a.timesBought);
  const upcoming: string[] = [];
  for (let n = 0; n < 14; n++) {
    const d = addDays(t, n);
    for (const e of eventsOn(events, d)) upcoming.push(`${d}${e.time ? ' ' + e.time : ''} ${e.title}`);
  }
  const cats: Record<string, number> = {};
  for (const c of clothes) cats[c.category] = (cats[c.category] ?? 0) + 1;
  let name = '';
  try {
    name = localStorage.getItem('name') ?? '';
  } catch {
    /* ignore */
  }
  return [
    `Today: ${now.toLocaleDateString('en-US', { weekday: 'long' })}, ${t}, ${now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`,
    `Time zone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
    name && `Her name: ${name}`,
    `Apple Calendar: ${loadApple() ? 'connected' : 'not connected'}`,
    `Grocery list (${grocery.length}): ${grocery.map((g) => g.name).join(', ') || 'empty'}`,
    `Usually buys (times bought): ${
      usual
        .slice(0, 25)
        .map((g) => `${g.name} (${g.timesBought}${g.staple ? ', weekly staple' : ''})`)
        .join('; ') || 'no order history yet'
    }`,
    `Trips: ${trips.filter((x) => x.end >= t).map((x) => `${x.destination} ${x.start} to ${x.end}`).join('; ') || 'none planned'}`,
    `Calendar, next 14 days: ${upcoming.slice(0, 40).join('; ') || 'nothing'}`,
    `Chores due within a week: ${tasks.filter((x) => x.nextDue <= addDays(t, 7)).map((x) => `${x.title} (${x.nextDue})`).join('; ') || 'none'}`,
    `Wardrobe: ${clothes.length} items${clothes.length ? ` (${Object.entries(cats).map(([k, v]) => `${v} ${k}`).join(', ')})` : ''}`,
  ]
    .filter(Boolean)
    .join('\n');
}

// ---------- tools ----------

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const optStr = (v: unknown) => str(v) || undefined;

class ToolError extends Error {}

async function thumbnail(blob: Blob, max = 192): Promise<string> {
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c.toDataURL('image/jpeg', 0.7).split(',')[1];
}

export const WMO: Record<number, string> = {
  0: 'clear',
  1: 'mostly clear',
  2: 'partly cloudy',
  3: 'overcast',
  45: 'fog',
  48: 'fog',
  51: 'light drizzle',
  53: 'drizzle',
  55: 'heavy drizzle',
  61: 'light rain',
  63: 'rain',
  65: 'heavy rain',
  71: 'light snow',
  73: 'snow',
  75: 'heavy snow',
  80: 'rain showers',
  81: 'rain showers',
  82: 'heavy showers',
  95: 'thunderstorms',
  96: 'thunderstorms',
  99: 'thunderstorms',
};

export async function getWeather(location: string, date: string): Promise<{ place: string; summary: string }> {
  // Open-Meteo: free, no key, allows browser requests.
  const city = location.split(',')[0].trim();
  const geo = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=5&language=en`).then((r) => r.json());
  const results = (geo.results ?? []) as { name: string; admin1?: string; country_code: string; latitude: number; longitude: number }[];
  if (!results.length) throw new ToolError(`Couldn't find a place called "${location}".`);
  const hint = location.toLowerCase();
  const place = results.find((r) => r.admin1 && hint.includes(r.admin1.toLowerCase())) ?? results.find((r) => r.country_code === 'US') ?? results[0];
  const label = `${place.name}${place.admin1 ? ', ' + place.admin1 : ''}`;
  if (date > addDays(today(), 15)) return { place: label, summary: 'Too far ahead for a forecast. Use typical weather for this place and season.' };
  const f = await fetch(
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code&temperature_unit=fahrenheit&timezone=auto&start_date=${date}&end_date=${date}`,
  ).then((r) => r.json());
  const d = f.daily;
  if (!d?.time?.length) throw new ToolError('No forecast available for that date.');
  const summary = `${WMO[d.weather_code[0]] ?? 'mixed'}, high ${Math.round(d.temperature_2m_max[0])}°F, low ${Math.round(d.temperature_2m_min[0])}°F, ${d.precipitation_probability_max[0] ?? 0}% chance of rain`;
  return { place: label, summary };
}

async function runTool(tool: ToolUse, cards: Card[]): Promise<ToolResult['content']> {
  const input = (tool.input ?? {}) as Record<string, unknown>;
  switch (tool.name) {
    case 'add_trip': {
      const destination = str(input.destination);
      const start = str(input.start_date);
      let end = str(input.end_date);
      if (!destination || !DATE.test(start) || !DATE.test(end)) throw new ToolError('destination, start_date and end_date (YYYY-MM-DD) are required');
      if (end < start) end = start;
      const tripId = await createTrip({ destination, start, end, flight: optStr(input.flight), hotel: optStr(input.hotel), car: optStr(input.car), notes: optStr(input.notes) });
      cards.push({ kind: 'trip', tripId, destination, start, end });
      return `Trip to ${destination} saved (${start} to ${end}); it now shows on her calendar with a packing list.`;
    }
    case 'add_event': {
      const title = str(input.title);
      const date = str(input.date);
      if (!title || !DATE.test(date)) throw new ToolError('title and date (YYYY-MM-DD) are required');
      const time = TIME.test(str(input.time)) ? str(input.time) : undefined;
      const endTime = time && TIME.test(str(input.end_time)) ? str(input.end_time) : undefined;
      const repeat = (['none', 'daily', 'weekly', 'monthly', 'yearly'].includes(str(input.repeat)) ? str(input.repeat) : 'none') as Repeat;
      const a = Number(input.alert ?? input.alert_minutes_before);
      const alert = time && Number.isFinite(a) && a >= 0 && a <= 10080 ? Math.round(a) : undefined;
      const apple = loadApple();
      const heads = await clashNote({ title, date, time, endTime, repeat });
      const anchor = input.anchor && typeof input.anchor === 'object' ? (input.anchor as CalEvent['anchor']) : undefined; // set by the command reader only
      await saveEvent({ title, date, time, endTime, repeat, notes: optStr(input.notes), alert, anchor }, apple?.defaultCal);
      cards.push({ kind: 'event', title, date, time, apple: !!apple?.defaultCal });
      return `Event saved${apple?.defaultCal ? ' to Apple Calendar' : ''}.${heads ? ` Tell her: ${heads}` : ''}`;
    }
    case 'add_grocery_items': {
      const items = Array.isArray(input.items) ? input.items.map(str).filter(Boolean).slice(0, 50) : [];
      if (!items.length) throw new ToolError('items is required');
      const added: string[] = [];
      for (const i of items) {
        const n = await addGrocery(i);
        if (n) added.push(n);
      }
      cards.push({ kind: 'grocery', added });
      return `Added: ${added.join(', ')}`;
    }
    case 'create_grocery_order': {
      const items = (await db.grocery.filter((g) => g.onList && !g.checked).toArray()).map((g) => g.name);
      if (!items.length) return 'Her grocery list is empty, so there is nothing to order. Ask what she needs.';
      const { url } = await post<{ url: string | null }>('/api/grocery-link', { items });
      cards.push({ kind: 'order', url, items });
      todayShopped();
      notifyAdded('Grocery order ready', `${items.length} item${items.length === 1 ? '' : 's'}. ${url ? 'Tap to check out.' : 'Open Groceries to order.'}`, url ?? '/?tab=groceries');
      return url
        ? `Created an Instacart cart with ${items.length} items: ${items.join(', ')}. She picks a store and checks out from the link.`
        : `Instacart isn't connected, so the app shows her a link per item and a copy-list button for these ${items.length} items: ${items.join(', ')}.`;
    }
    case 'add_chore': {
      const title = str(input.title);
      const every = Math.max(1, Math.round(Number(input.every) || 1));
      const unit = (['day', 'week', 'month', 'year'].includes(str(input.unit)) ? str(input.unit) : 'week') as Unit;
      if (!title) throw new ToolError('title is required');
      const nextDue = DATE.test(str(input.next_due)) ? str(input.next_due) : today();
      const category = ['Cleaning', 'Maintenance', 'Supplies', 'Bills', 'Other'].includes(str(input.category)) ? str(input.category) : 'Other';
      const time = TIME.test(str(input.time)) ? str(input.time) : undefined;
      await db.tasks.add({ title, every, unit, nextDue, category, time });
      notifyAdded(`Added: ${title}`, `Every ${every > 1 ? every + ' ' + unit + 's' : unit}, first on ${nextDue}. It's on your calendar.`, '/?tab=calendar');
      cards.push({ kind: 'chore', title, every, unit, date: nextDue, time });
      return `Saved, first on ${nextDue}${time ? ' at ' + time : ''}. It shows on her calendar on every repeat.`;
    }
    case 'get_wardrobe': {
      const wanted = Array.isArray(input.categories) ? input.categories.map(str) : [];
      const items = (await db.clothes.toArray()).filter((c) => !wanted.length || wanted.includes(c.category)).slice(0, 40);
      if (!items.length) return 'Her wardrobe has no items yet (in those categories). She adds photos in the Closet tab.';
      const blocks: Exclude<ToolResult['content'], string | undefined> = [
        { type: 'text', text: JSON.stringify(items.map((c) => ({ id: c.id, category: c.category, color: c.color, name: c.name, occasions: c.occasions }))) },
      ];
      for (const c of items) {
        try {
          blocks.push({ type: 'text', text: `Photo of item ${c.id}:` }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await thumbnail(c.photo) } });
        } catch {
          /* skip unreadable photo */
        }
      }
      return blocks;
    }
    case 'show_outfit': {
      const ids = Array.isArray(input.item_ids) ? input.item_ids.map(Number).filter(Number.isInteger) : [];
      const existing = new Set((await db.clothes.bulkGet(ids)).filter((c) => !!c).map((c) => c!.id!));
      const itemIds = ids.filter((id) => existing.has(id));
      if (!itemIds.length) throw new ToolError('None of those ids are in her wardrobe. Call get_wardrobe for valid ids.');
      cards.push({ kind: 'outfit', itemIds, title: str(input.title) || 'Outfit idea', reason: str(input.reason) });
      return `Showing ${itemIds.length} items.`;
    }
    case 'get_weather': {
      const location = str(input.location);
      const date = DATE.test(str(input.date)) ? str(input.date) : today();
      if (!location) throw new ToolError('location is required');
      const w = await getWeather(location, date);
      cards.push({ kind: 'weather', place: w.place, date, summary: w.summary });
      return `${w.place} on ${date}: ${w.summary}`;
    }
    default:
      throw new ToolError(`Unknown tool ${tool.name}`);
  }
}

/** Runs one of the assistant's actions directly, without Claude (used by the free command reader in commands.ts). */
export async function runAction(name: string, input: Record<string, unknown>, cards: Card[]): Promise<string> {
  const out = await runTool({ type: 'tool_use', id: 'local', name, input } as ToolUse, cards);
  return typeof out === 'string' ? out : '';
}

// ---------- loop ----------

const textOf = (content: ContentBlock[]) =>
  content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim();

/**
 * Sends one request and runs tools until the model is done.
 * `history` is the conversation so far; returns the updated history and what to show.
 */
export async function ask(history: MessageParam[], prompt: string, onProgress: (cards: Card[]) => void): Promise<{ history: MessageParam[]; turn: Turn }> {
  const cards: Card[] = [];
  const messages: MessageParam[] = [...history, { role: 'user', content: `<context>\n${await buildContext()}\n</context>\n\n${prompt}` }];
  let reply = '';

  for (let step = 0; step < 12; step++) {
    const r = await post<{ content: ContentBlock[]; stop_reason: string | null }>('/api/assistant', { messages });
    // Append the assistant turn unchanged (thinking/search blocks must be sent back as-is).
    messages.push({ role: 'assistant', content: r.content });
    const text = textOf(r.content);
    if (text) reply = text;

    if (r.stop_reason === 'pause_turn') continue; // web search paused; resend to let it continue
    if (r.stop_reason === 'refusal') {
      reply = reply || "Sorry, I can't help with that one.";
      break;
    }
    const uses = r.content.filter((b): b is ToolUse => b.type === 'tool_use');
    if (!uses.length) break;
    if (r.stop_reason === 'max_tokens') throw new Error('That request was too long for me. Try splitting it up.');

    // Run in the order given: later calls can depend on earlier ones
    // (e.g. add_grocery_items, then create_grocery_order in the same step).
    const results: ToolResult[] = [];
    for (const u of uses) {
      try {
        results.push({ type: 'tool_result', tool_use_id: u.id, content: await runTool(u, cards) });
      } catch (e) {
        results.push({ type: 'tool_result', tool_use_id: u.id, is_error: true, content: (e as Error).message || 'Tool failed' });
      }
    }
    onProgress([...cards]);
    messages.push({ role: 'user', content: results }); // all results in one message
  }

  return { history: messages, turn: { prompt, cards, reply } };
}
