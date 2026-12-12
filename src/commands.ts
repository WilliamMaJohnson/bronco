// Free command reader for the Home prompt: understands common phrasings and acts directly on the
// phone, with no AI and no API key. Returns null when it doesn't recognize the request.
//
//   add chicago trip 5/17 to 5/22 · trip to denver from june 3 to june 8
//   add milk, eggs and bananas · buy paper towels · create grocery order
//   dentist friday 3pm · lunch with mom tomorrow at noon · remind me to call mom sunday at 2pm (no am/pm: asks which)
//   remind me to change the air filter every 3 months · water plants every week
//   weather in denver saturday · pick an outfit for dinner tonight in nashville
import { db } from './db';
import { addDays, fmt, parse, pretty, prettyTime, today } from './dates';
import { getWeather, runAction, type Card, type Turn } from './assistant';
import { pushState } from './notify';
import { clashNote, clashesFor, describe } from './conflicts';
import { learnLead, leadFor, logMiss, meridiemHint, usualTime, type Lead } from './memory';
import { findTarget, placeFrom, refOf } from './anchors';
import { deleteEvent, saveEvent } from './caldav';
import type { CalEvent } from './db';
import { addSuggestedOrder } from './groceryOrder';
import { itemStore, storeName } from './stores';
import { suggestOutfit, OCCASIONS, type Weather } from './sections/Wardrobe';
import type { Clothing } from './db';

// ---------- dates and times ----------

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DAY_RE = '(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|nesday|rsday|urday)?';

interface Found {
  value: string;
  index: number;
  length: number;
  ambiguous?: boolean; // "at 2" with no am/pm
  date?: string; // set by "in 2 hours", which fixes the day too
}

const WORD_NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const NUM = '(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)';
const num = (x: string) => WORD_NUM[x] ?? +x;

/** A date with no year means the next time it comes around. */
function upcoming(m: number, d: number, y?: number): string | undefined {
  const t = parse(today());
  if (m < 0 || m > 11 || d < 1 || d > 31) return undefined;
  let year = y ?? t.getFullYear();
  if (year < 100) year += 2000;
  const date = new Date(year, m, d);
  if (date.getMonth() !== m) return undefined;
  if (y === undefined && date < t) date.setFullYear(year + 1);
  return fmt(date);
}

/** Every date mentioned, in order. */
function findDates(s: string): Found[] {
  const out: Found[] = [];
  const add = (m: RegExpMatchArray, value: string | undefined) => value && out.push({ value, index: m.index!, length: m[0].length });
  for (const m of s.matchAll(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/g)) add(m, upcoming(+m[1] - 1, +m[2], m[3] ? +m[3] : undefined));
  for (const m of s.matchAll(new RegExp(`\\b${MONTH_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`, 'g')))
    add(m, upcoming(MONTHS.indexOf(m[1].slice(0, 3)), +m[2], m[3] ? +m[3] : undefined));
  for (const m of s.matchAll(/\b(today|tonight|this (?:morning|afternoon|evening))\b/g)) add(m, today());
  for (const m of s.matchAll(/\b(tomorrow|tmrw)\b/g)) add(m, addDays(today(), 1));
  for (const m of s.matchAll(/\bin (\d+) (day|week)s?\b/g)) add(m, addDays(today(), +m[1] * (m[2] === 'week' ? 7 : 1)));
  for (const m of s.matchAll(new RegExp(`\\b(?:(next|this|on)\\s+)?${DAY_RE}\\b`, 'g'))) {
    const want = DAYS.findIndex((d) => d.startsWith(m[2].slice(0, 3)));
    const dow = parse(today()).getDay();
    // "next friday" = Friday of next week (weeks start Sunday); otherwise the coming one.
    const n = m[1] === 'next' ? 7 - dow + want : (want - dow + 7) % 7;
    add(m, addDays(today(), n));
  }
  return out.sort((a, b) => a.index - b.index).filter((f, i, all) => i === 0 || f.index >= all[i - 1].index + all[i - 1].length);
}

/** "3pm", "3:30 pm", "15:00", "noon", "at 2", "at two", "2 o'clock", "in 2 hours", "in 30 minutes". */
function findTime(s: string): Found | undefined {
  const hm = (h: number, mi: number | string = 0) => `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
  // "in 2 hours", "in an hour", "in half an hour", "in 45 minutes": counted from now.
  let m = s.match(new RegExp(`\\bin\\s+(?:(an?|half an|${NUM.slice(1, -1)}|\\d+)\\s+(hours?|hrs?|minutes?|mins?))\\b`));
  if (m) {
    const n = m[1] === 'half an' ? 0.5 : /^an?$/.test(m[1]) ? 1 : num(m[1]);
    const d = new Date(Date.now() + n * (m[2].startsWith('h') ? 60 : 1) * 60_000);
    return { value: hm(d.getHours(), d.getMinutes()), index: m.index!, length: m[0].length, date: fmt(d) };
  }
  m = s.match(/\b(noon|midnight)\b/);
  if (m) return { value: m[1] === 'noon' ? '12:00' : '00:00', index: m.index!, length: m[0].length };
  m = s.match(new RegExp(`\\b(?:at\\s+)?${NUM}(?:[:.]?(\\d{2}))?\\s*(am|pm|a\\.m\\.?|p\\.m\\.?)(?![a-z])`));
  if (m && num(m[1]) >= 1 && num(m[1]) <= 12 && (m[2] === undefined || +m[2] < 60)) {
    let h = num(m[1]) % 12;
    if (m[3].startsWith('p')) h += 12;
    return { value: hm(h, m[2] ?? '00'), index: m.index!, length: m[0].length };
  }
  m = s.match(/\b(?:at\s+)?(\d{1,2}):(\d{2})\b/) ?? s.match(/\bat\s+(\d{1,2})\.?(\d{2})\b(?![\/:%$])/);
  if (m && +m[1] < 24 && +m[2] < 60) {
    const amb = +m[1] >= 1 && +m[1] <= 12 && !m[1].startsWith('0'); // "0930" / "09:30" mean morning
    return { value: hm(amb && +m[1] <= 7 ? +m[1] + 12 : +m[1], m[2]), index: m.index!, length: m[0].length, ambiguous: amb };
  }
  m = s.match(new RegExp(`\\b(?:at\\s+${NUM}(?:\\s+o'?clock)?|${NUM}\\s+o'?clock)\\b(?!\\s*\\/)`));
  const h0 = m ? num(m[1] ?? m[2]) : 0;
  if (m && h0 >= 1 && h0 <= 12) {
    const h = h0 <= 7 ? h0 + 12 : h0; // with no day given, event() picks the next time this comes around
    return { value: hm(h), index: m.index!, length: m[0].length, ambiguous: true };
  }
  return undefined;
}

// ---------- "Is that 7:25 AM or PM?" ----------
// A time without am/pm ("at 725", "at 2") is never guessed: she's asked, with two buttons. Her answer
// ("pm", "7:25 PM", "evening") finishes the original request.

let awaiting: { text: string; time: Found; hint?: 'AM' | 'PM' } | null = null;

const PART_OF_DAY = /\b(?:this |in the |tomorrow )?(?:morning|afternoon|evening)\b|\bat night\b|\btonight\b/g;

const clockOf = (t: Found) => {
  const [h, mi] = t.value.split(':').map(Number);
  return `${h % 12 || 12}:${String(mi).padStart(2, '0')}`;
};

/** Words around the time can settle it: "tonight at 7", "tomorrow morning at 9". */
function settleMeridiem(s: string, time: Found): Found {
  if (!time.ambiguous) return time;
  const pm = /\b(tonight|evening|afternoon|at night)\b/.test(s);
  const am = /\bmorning\b/.test(s);
  if (pm === am) return time;
  const [h, mi] = time.value.split(':').map(Number);
  const hh = (h % 12) + (pm ? 12 : 0);
  return { ...time, value: `${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}`, ambiguous: false };
}

function askMeridiem(s: string, time: Found): Result {
  awaiting = { text: s, time };
  const c = clockOf(time);
  // Still asks, but offers what she has meant before for the same thing first.
  const hint = meridiemHint(s.slice(0, time.index) + s.slice(time.index + time.length), +time.value.slice(0, 2));
  awaiting.hint = hint;
  if (hint) return { cards: [], reply: `Is that ${c} ${hint}, like usual?`, options: [`${c} ${hint}`, `${c} ${hint === 'PM' ? 'AM' : 'PM'}`] };
  return { cards: [], reply: `Is that ${c} AM or PM?`, options: [`${c} AM`, `${c} PM`] };
}

/** Her answer to "AM or PM?", turned back into the full original request. Null if it isn't one. */
function answerMeridiem(s: string): string | null {
  const a = awaiting;
  awaiting = null;
  if (!a) return null;
  const yes = a.hint && /^(yes|yeah|yep|yup|sure|ok|okay|right|correct)\b/.test(s);
  const m = yes ? null : s.match(/^(?:at\s+)?(?:\d{1,2}(?::\d{2})?\s*)?(a\.?m\.?|p\.?m\.?|morning|in the morning|afternoon|in the afternoon|evening|in the evening|night|at night|tonight)$/);
  if (!yes && !m) return null;
  const pm = yes ? a.hint === 'PM' : !/^(a|morning|in the morning)/.test(m![1]);
  const t = a.time;
  return `${a.text.slice(0, t.index)} at ${clockOf(t)}${pm ? 'pm' : 'am'} ${a.text.slice(t.index + t.length)}`.replace(/\s+/g, ' ').trim();
}

/** With no day given: the next time the clock reads this. "At 8" at 7pm means 8pm; "at 2" at 2:30pm means tomorrow. */
function nextTime(time: Found): { date: string; value: string } {
  if (time.date) return { date: time.date, value: time.value };
  const now = new Date();
  const mins = now.getHours() * 60 + now.getMinutes();
  const [h, mi] = time.value.split(':').map(Number);
  const tries = time.ambiguous ? [h % 12, (h % 12) + 12] : [h];
  for (const x of tries) if (x * 60 + mi > mins) return { date: today(), value: `${String(x).padStart(2, '0')}:${String(mi).padStart(2, '0')}` };
  return { date: addDays(today(), 1), value: time.value };
}

function cut(s: string, parts: (Found | undefined)[]): string {
  let out = s;
  for (const p of parts.filter((x): x is Found => !!x).sort((a, b) => b.index - a.index)) out = out.slice(0, p.index) + ' ' + out.slice(p.index + p.length);
  return out;
}

const tidy = (s: string) =>
  s
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.-]+|[\s,.-]+$/g, '')
    .trim();
const title = (s: string) => s.replace(/(^|\s)(\S)/g, (_, a, b) => a + b.toUpperCase());
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// What she typed, before lowercasing, so names keep their capitals ("Pick up Ava from dance").
let original = '';
const titled = (lower: string) => {
  const i = original.toLowerCase().indexOf(lower);
  return sentence(i >= 0 ? original.slice(i, i + lower.length) : lower);
};

// ---------- "Which one?" ----------
// When what she says matches more than one event in the next two weeks ("the doctor" with two
// doctor appointments), ask which one before adding to it, moving it or deleting it.

const WHICH_DAYS = 14;
let choosing: { options: { label: string; ev: CalEvent }[]; then: (ev: CalEvent) => Promise<Result>; original: string } | null = null;

const evLabel = (e: CalEvent) => `${e.title}, ${pretty(e.date, { weekday: 'short', month: 'short', day: 'numeric' })}${e.time ? ` at ${prettyTime(e.time)}` : ''}`;

/** Finds the event she means, asking which one when several match in the next two weeks. */
async function pick(phrase: string, then: (ev: CalEvent) => Promise<Result>, opts: { timed?: boolean; linked?: boolean } = {}): Promise<Result> {
  const dates = findDates(phrase);
  const what = tidy(cut(phrase, dates)).replace(/^(the|my|his|her|their|our)\s+/, '');
  const { event, tied } = findTarget(what, await db.events.toArray(), dates[0]?.value, opts);
  if (!event) return { cards: [], reply: `I couldn't find "${what}" on your calendar${dates.length ? ' that day' : ' in the next few months'}.` };
  const soon = tied.filter((e) => e.date <= addDays(today(), WHICH_DAYS));
  if (soon.length < 2) return then(event);
  const shown = soon.slice(0, 4);
  choosing = { options: shown.map((ev) => ({ label: evLabel(ev), ev })), then, original };
  return {
    cards: [],
    reply: `You have ${soon.length} events that match "${what}" in the next two weeks. Which one?${soon.length > shown.length ? ' (Or tell me the day.)' : ''}`,
    options: choosing.options.map((o) => o.label),
  };
}

/** Her answer to "Which one?": the option she tapped, a day ("Friday"), a time ("the 3pm one"), or "the first one". */
async function answerWhich(s: string): Promise<Result | null> {
  const c = choosing;
  choosing = null;
  if (!c) return null;
  const clean = (x: string) => x.toLowerCase().replace(/[’]/g, "'").replace(/[?!.]+$/, '').trim();
  let hit = c.options.filter((o) => clean(o.label) === s);
  if (hit.length !== 1) {
    const dates = findDates(s);
    const time = findTime(s);
    const nth = s.match(/\b(first|1st|second|2nd|third|3rd|fourth|4th|last)\b/)?.[1];
    // "Thursday" means whichever option falls on a Thursday, not only this week's.
    const dayWord = s.match(new RegExp(`\\b${DAY_RE}\\b`));
    const dow = dayWord ? DAYS.findIndex((d) => d.startsWith(dayWord[1].slice(0, 3))) : -1;
    hit = c.options.filter((o) => (!dates.length || o.ev.date === dates[0].value || (dow >= 0 && parse(o.ev.date).getDay() === dow)) && (!time || o.ev.time === time.value || (time.ambiguous && o.ev.time?.slice(2) === time.value.slice(2) && +o.ev.time.slice(0, 2) % 12 === +time.value.slice(0, 2) % 12)));
    if (nth && !dates.length && !time) {
      const i = nth === 'last' ? c.options.length - 1 : ['first', '1st'].includes(nth) ? 0 : ['second', '2nd'].includes(nth) ? 1 : ['third', '3rd'].includes(nth) ? 2 : 3;
      hit = c.options[i] ? [c.options[i]] : [];
    } else if (!dates.length && !time) hit = [];
  }
  if (hit.length !== 1) {
    if (hit.length > 1) choosing = { ...c, options: hit }; // narrowed it down: ask again
    return hit.length > 1 ? { cards: [], reply: 'Which of these?', options: hit.map((o) => o.label) } : null;
  }
  original = c.original;
  return c.then(hit[0].ev);
}

// ---------- "That overlaps with... Add it anyway?" ----------
// A new event or timed chore that overlaps something already on her calendar is not saved until she
// confirms. She can also answer with a different time. (Tight squeezes are saved, with a heads-up.)

type NewEv = Parameters<typeof clashesFor>[0];

let confirming: {
  s: string;
  time?: Found;
  original: string;
  add: () => Promise<Result | null>;
  no?: () => Promise<Result | null>;
  retime?: (hhmm: string) => Promise<Result | null>; // "Add at a new time"
  ev?: NewEv;
} | null = null;

const toMin = (x: string) => +x.slice(0, 2) * 60 + +x.slice(3, 5);
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const spoken = (t: string) => `${+t.slice(0, 2) % 12 || 12}:${t.slice(3, 5)}${+t.slice(0, 2) < 12 ? 'am' : 'pm'}`; // "18:45" -> "6:45pm"

/** Runs a rebuilt request as if she typed it (keeps her capitals for the title). */
function rerun(req: string, keepOriginal?: string): Promise<Result | null> {
  original = keepOriginal ?? req;
  return runCommand(req.replace(/\s+/g, ' ').trim(), true);
}

/** Open times near `ev` that day, for "Add at a new time". Starting 6am–9pm, nothing already past. */
async function openTimes(ev: NewEv): Promise<string[]> {
  if (!ev.time) return [];
  const [events, tasks] = await Promise.all([db.events.toArray(), db.tasks.toArray()]);
  const start = toMin(ev.time);
  const len = ev.endTime ? toMin(ev.endTime) - start : 0;
  const now = new Date();
  const earliest = ev.date === today() ? now.getHours() * 60 + now.getMinutes() + 15 : 6 * 60;
  const tries = [15, 30, 45, 60, 90, 120, 180, -15, -30, -45, -60, -90, -120].map((d) => start + d).filter((m) => m >= Math.max(earliest, 360) && m <= 21 * 60 && m + len <= 22 * 60);
  const check = (m: number) => clashesFor({ ...ev, time: hhmm(m), endTime: len ? hhmm(m + len) : undefined }, events, tasks);
  let ok = tries.filter((m) => check(m).length === 0); // fully free
  if (ok.length < 2) ok = tries.filter((m) => !check(m).some((c) => c.kind === 'overlap')); // at least no overlap
  return ok
    .slice(0, 3)
    .sort((a, b) => a - b)
    .map((m) => prettyTime(hhmm(m)));
}

async function confirmOverlap(
  s: string,
  time: Found | undefined,
  ev: NewEv,
  add: () => Promise<Result | null>,
  retime?: (hhmm: string) => Promise<Result | null>,
): Promise<Result | null> {
  if (!ev.time) return null;
  const [events, tasks] = await Promise.all([db.events.toArray(), db.tasks.toArray()]);
  const overlaps = clashesFor(ev, events, tasks).filter((c) => c.kind === 'overlap');
  if (!overlaps.length) return null;
  // By default a new time is put into her own sentence in place of the old one.
  const keep = original;
  const re = retime ?? (time ? (t: string) => rerun(`${s.slice(0, time.index)} at ${spoken(t)} ${s.slice(time.index + time.length)}`, keep) : undefined);
  confirming = { s, time, original, add, retime: re, ev };
  const moving = ev.id !== undefined; // an existing event being moved
  return {
    cards: [],
    reply: moving
      ? `Before I move it: ${overlaps.slice(0, 2).map(describe).join('. ')}. Move it anyway, or pick a new time?`
      : `Before I add it: ${overlaps.slice(0, 2).map(describe).join('. ')}. Add it anyway, or add it at a new time?`,
    options: moving
      ? ['Move it anyway', "Don't move it", 'Move to a new time']
      : re
        ? ['Add it anyway', "Don't add it", 'Add at a new time']
        : ['Add it anyway', "Don't add it"],
  };
}

/** Her answer to "Add it anyway?". Null if she moved on to something else. */
async function answerConfirm(s: string): Promise<Result | null> {
  const c = confirming;
  confirming = null;
  if (!c) return null;
  // "Add at a new time": ask when, suggesting open times nearby. The question stays open.
  if (c.retime && /^((add|move) (it )?(at|to) an? |at an? |an? |pick an? |choose an? )?(new|different|another|other) time\b|^(new|different) time\b|^reschedule\b/.test(s)) {
    confirming = c;
    const open = c.ev ? await openTimes(c.ev) : [];
    return { cards: [], reply: open.length ? `What time? These are open: ${open.join(', ')}.` : 'What time?', options: open };
  }
  if (/^(yes|yeah|yep|yup|sure|ok|okay|add it|add both|move it|do it|keep (it|both)|that's fine|it's fine|fine|please)\b/.test(s)) {
    original = c.original;
    return c.add();
  }
  if (/^(no|nope|don't|do not|cancel|never ?mind|skip|forget it)\b/.test(s)) {
    original = c.original;
    return c.no ? c.no() : { cards: [], reply: "Okay, I didn't add it." };
  }
  // A time ("6:45 PM", "make it 7:30pm", "at 7"): add it then instead.
  const bare = /^\d{1,2}(?:[:.]?\d{2})?$/.test(s) ? findTime(`at ${s}`) : undefined;
  const t = bare ?? findTime(s);
  if (t && c.retime && !findDates(s).length) {
    if (t.ambiguous) {
      confirming = c; // still waiting for the time
      const cl = clockOf(t);
      return { cards: [], reply: `Is that ${cl} AM or PM?`, options: [`${cl} AM`, `${cl} PM`] };
    }
    original = c.original;
    return c.retime(t.value);
  }
  return null;
}

// ---------- commands ----------

type Result = Omit<Turn, 'prompt'> & { navigate?: 'groceries' };

async function groceryOrder(): Promise<Result> {
  const cards: Card[] = [];
  const onList = await db.grocery.filter((g) => g.onList && !g.checked).count();
  let added: string[] = [];
  if (!onList) added = await addSuggestedOrder();
  const msg = await runAction('create_grocery_order', {}, cards);
  if (!cards.length) return { cards, reply: "Your grocery list is empty and there's no order history yet. Add items first, like \"add milk, eggs and bread\"." };
  return { cards, reply: added.length ? `Your list was empty, so I used your usual items: ${added.join(', ')}.` : msg.startsWith('Created') ? 'Your order is ready.' : 'Here are your items. Tap a store to order each one, or copy the list.' };
}

async function trip(s: string): Promise<Result | null> {
  const dates = findDates(s);
  if (dates.length < 1) return null;
  const start = dates[0].value;
  const end = dates[1]?.value ?? start;
  const dest = tidy(
    cut(s, dates)
      .replace(/\b(add|plan|create|new|make|a|an|my|the|trip|vacation|travel(?:ing|ling)?|going|go|fly(?:ing)?|from|until|till|through|thru|returning|back|and|on|to|-|–)\b/g, ' ')
      .replace(/[-–]/g, ' '),
  );
  if (!dest) return null;
  const cards: Card[] = [];
  await runAction('add_trip', { destination: title(dest), start_date: start, end_date: end }, cards);
  return { cards, reply: dates.length < 2 ? "I didn't see a return date, so it's a one-day trip. Tap it to change the dates." : '' };
}

async function weather(s: string): Promise<Result> {
  const dates = findDates(s);
  const date = dates[0]?.value ?? today();
  let place = tidy(cut(s, dates).replace(/\b(what'?s|what is|how'?s|the|weather|forecast|like|going to be|will it be|for|in|at|on|be|is|it)\b/g, ' '));
  if (!place) {
    const t = today();
    place = (await db.trips.filter((x) => x.end >= t).sortBy('start'))[0]?.destination ?? '';
  }
  if (!place) return { cards: [], reply: 'Which city? Try "weather in Chicago tomorrow".' };
  const cards: Card[] = [];
  try {
    await runAction('get_weather', { location: place, date }, cards);
    return { cards, reply: '' };
  } catch (e) {
    return { cards, reply: '', error: (e as Error).message };
  }
}

// ---------- outfits ----------

type Slot = 'top' | 'bottom' | 'dress' | 'shoes' | 'jacket' | 'acc';
const slotOf = (c: Clothing): Slot =>
  c.category === 'Shirts' ? 'top'
  : c.category === 'Pants' || c.category === 'Shorts' ? 'bottom'
  : c.category === 'Dresses & skirts' ? (/skirt/i.test(c.name ?? '') ? 'bottom' : 'dress')
  : c.category === 'Shoes' ? 'shoes'
  : c.category === 'Jackets' ? 'jacket'
  : 'acc';
const clash = (a: Slot, b: Slot) => a === b || (a === 'dress' && (b === 'top' || b === 'bottom')) || (b === 'dress' && (a === 'top' || a === 'bottom'));
const SINGULAR: Record<string, string> = { Shirts: 'top', Pants: 'pants', Shorts: 'shorts', 'Dresses & skirts': 'dress', Shoes: 'shoes', Jackets: 'jacket', Accessories: 'accessory' };
const label = (c: Clothing) => (c.name?.trim() || `${c.color ?? ''} ${SINGULAR[c.category] ?? c.category}`).replace(/^Sample:\s*/, '').trim();

// Garment words she might use, the closet categories they live in, and (for specific words) the name to look for.
const GARMENTS: { re: RegExp; cats: string[]; name?: RegExp }[] = [
  { re: /jeans?/, cats: ['Pants'], name: /jean|denim/i },
  { re: /pants|trousers|slacks|chinos|joggers|leggings/, cats: ['Pants'] },
  { re: /shorts/, cats: ['Shorts'] },
  { re: /skirt/, cats: ['Dresses & skirts'], name: /skirt/i },
  { re: /dress/, cats: ['Dresses & skirts'], name: /dress/i },
  { re: /hood(?:ie|y)s?|hoodies|sweatshirts?|pullovers?|crewnecks?|fleeces?|jumpers?|quarter[- ]zip/, cats: ['Shirts', 'Jackets'], name: /hood|sweat|pullover|crew|fleece|jumper|zip/i },
  { re: /blouse|tee|t-shirt|sweater|tank|polo|button-down|cardigan/, cats: ['Shirts'] },
  { re: /shirt|top/, cats: ['Shirts'] },
  { re: /blazer|coat|jacket/, cats: ['Jackets'] },
  { re: /heels|sneakers|sandals|loafers|boots|flats|shoes/, cats: ['Shoes'] },
  { re: /necklace|belt|bag|purse|scarf|earrings|bracelet|hat|cap|beanie/, cats: ['Accessories'] },
];
const GARMENT_WORD = new RegExp(`\\b(?:${GARMENTS.map((g) => g.re.source).join('|')})\\b`, 'i');
const COLOR_WORDS: Record<string, string> = {
  black: 'black', white: 'white', gray: 'gray', grey: 'gray', navy: 'navy', beige: 'beige', tan: 'beige', khaki: 'beige', cream: 'white', ivory: 'white',
  brown: 'brown', camel: 'brown', denim: 'denim', blue: 'blue', green: 'green', olive: 'green', red: 'red', pink: 'pink', yellow: 'yellow', gold: 'yellow',
  purple: 'purple', orange: 'orange', striped: 'pattern', floral: 'pattern', patterned: 'pattern',
};
const colorsOf = (c: Clothing) => {
  const out = new Set<string>();
  if (c.color) out.add(c.color.toLowerCase());
  for (const w of (c.name ?? '').toLowerCase().split(/[^a-z]+/)) if (COLOR_WORDS[w]) out.add(COLOR_WORDS[w]);
  return out;
};
const colorFits = (c: Clothing, want: string) => colorsOf(c).has(want) || (want === 'blue' && colorsOf(c).has('denim'));

interface Ask {
  phrase: string; // "black jeans"
  color?: string;
  garment: (typeof GARMENTS)[number];
  word: string;
}

/** "black jeans and white sneakers" → the specific pieces she asked for. */
function requestedPieces(s: string): Ask[] {
  const out: Ask[] = [];
  const colorRe = Object.keys(COLOR_WORDS).join('|');
  for (const g of GARMENTS) {
    const re = new RegExp(`\\b(?:(${colorRe})\\s+)?(${g.re.source})\\b`, 'g');
    for (const m of s.matchAll(re)) {
      if (out.some((o) => o.phrase.includes(m[2]))) continue; // "dress" inside "dress shoes" etc.
      out.push({ phrase: m[0].trim(), color: m[1] ? COLOR_WORDS[m[1]] : undefined, garment: g, word: m[2] });
    }
  }
  return out;
}

/** Fills in whatever the locked pieces leave open, from items that suit the occasion. */
function completeOutfit(clothes: Clothing[], occasion: string, feel: Weather, fixed: Clothing[], hasOuterLayer = false): Clothing[] {
  const base = suggestOutfit(clothes, occasion, feel);
  // A hoodie she asked for is her outer layer, so don't add a jacket on top of it.
  let out = [...fixed, ...base.filter((b) => !fixed.some((f) => f.id === b.id || clash(slotOf(b), slotOf(f))) && !(hasOuterLayer && slotOf(b) === 'jacket'))];
  const fits = (c: Clothing) => occasion === 'Any' || !c.occasions.length || c.occasions.includes(occasion);
  const fill = (slot: Slot) => {
    if (out.some((c) => slotOf(c) === slot)) return;
    const pool = clothes.filter((c) => slotOf(c) === slot && !out.some((o) => clash(slotOf(o), slot)));
    const pick = pool.filter(fits)[0] ?? pool[0];
    if (pick) out = [...out, pick];
  };
  if (!out.some((c) => slotOf(c) === 'dress')) {
    fill('top');
    fill('bottom');
  }
  fill('shoes');
  return out;
}

const OCCASION_WORD: Record<string, string> = { Work: 'work', Casual: 'casual', 'Date night': 'date night', Gym: 'gym', Formal: 'formal' };

async function outfit(s: string): Promise<Result> {
  const clothes = await db.clothes.toArray();
  if (clothes.length < 2) return { cards: [], reply: 'Add a few clothing photos in the Closet tab first, then I can put outfits together.' };
  const occasion =
    /\b(wedding|gala|formal|funeral|black tie|interview)\b/.test(s) ? 'Formal'
    : /\b(date|dinner|anniversary|night out|drinks)\b/.test(s) ? 'Date night'
    : /\b(work|office|meeting|conference)\b/.test(s) ? 'Work'
    : /\b(gym|workout|run|yoga|hike|exercise)\b/.test(s) ? 'Gym'
    : /\b(casual|errands|brunch|lunch|park|weekend)\b/.test(s) ? 'Casual'
    : 'Any';
  const dates = findDates(s);
  const date = dates[0]?.value ?? today();
  const where = s.match(/\b(?:in|at)\s+([a-z .'-]+?)(?:\s+(?:on|for|with|this|next|today|tonight|tomorrow)\b|$)/)?.[1]?.trim();
  // Follow-up questions repeat the occasion and place, so her answer is a complete request.
  const context = [occasion !== 'Any' ? OCCASION_WORD[occasion] : '', 'outfit', where ? `in ${where}` : ''].filter(Boolean).join(' ');

  // Pieces she named exactly ("the dark jeans"), then pieces she described ("black jeans").
  const named = clothes.filter((c) => label(c).length > 3 && s.includes(label(c).toLowerCase()));
  const asks = requestedPieces(named.reduce((t, c) => t.replace(label(c).toLowerCase(), ' '), s));
  const fixed: Clothing[] = [...named];
  const guessed: string[] = [];
  for (const a of asks) {
    const inCats = clothes.filter((c) => a.garment.cats.includes(c.category));
    const namedAs = inCats.filter((c) => !a.garment.name || a.garment.name.test(c.name ?? ''));
    // Items saved without a name ("green top") could be what she means, as long as the color fits.
    const unnamed = inCats.filter((c) => !namedAs.includes(c) && !GARMENT_WORD.test(c.name ?? ''));
    const sameGarment = [...namedAs, ...unnamed];
    const byColor = (list: Clothing[]) => (a.color ? list.filter((c) => colorFits(c, a.color!)) : list);
    const exact = byColor(namedAs).length ? byColor(namedAs) : byColor(unnamed);
    if (exact.length) {
      const pick = exact[Math.floor(Math.random() * exact.length)];
      fixed.push(pick);
      if (!namedAs.includes(pick) && a.garment.name) guessed.push(`I used your ${label(pick).toLowerCase()} for the ${a.word}. Give it a name in the Closet (like “${sentence(a.phrase)}”) so I find it for sure.`);
      continue;
    }
    // Not in her closet: ask instead of quietly swapping in something else.
    const sameColor = a.color ? clothes.filter((c) => a.garment.cats.includes(c.category) && colorFits(c, a.color!)) : [];
    const alts = [...sameGarment, ...sameColor].filter((c, i, all) => all.indexOf(c) === i).slice(0, 3);
    const options = [...alts.map((c) => `${context} with ${label(c).toLowerCase()}`), `${context}, you pick`];
    const what = /s$/.test(a.word) ? a.phrase : `a ${a.phrase}`; // "black jeans", "a green blazer"
    return {
      cards: [],
      reply: alts.length
        ? `I don’t see ${what} in your closet. Want to use one of these instead?`
        : `I don’t see ${what} in your closet. Add a photo in the Closet tab, or I can pick something else.`,
      options,
    };
  }

  // Nothing specific and no occasion: ask what it's for.
  if (!fixed.length && occasion === 'Any' && !/\b(you pick|anything|surprise)\b/.test(s))
    return {
      cards: [],
      reply: 'What’s it for?',
      options: Object.values(OCCASION_WORD).map((o) => [o, 'outfit', where ? `in ${where}` : ''].filter(Boolean).join(' ')),
    };

  const cards: Card[] = [];
  let feel: Weather = 'Mild';
  let note = '';
  if (where) {
    try {
      const w = await getWeather(where, date);
      const hi = Number(w.summary.match(/high (-?\d+)/)?.[1]);
      if (Number.isFinite(hi)) feel = hi >= 75 ? 'Warm' : hi < 55 ? 'Cold' : 'Mild';
      cards.push({ kind: 'weather', place: w.place, date, summary: w.summary });
    } catch {
      note = ' I couldn’t get the weather, so I planned for mild temperatures.';
    }
  }
  const occ = OCCASIONS.includes(occasion) ? occasion : 'Any';
  const hoodie = asks.some((a) => /hood|sweatshirt|pullover|crewneck|fleece|jumper|zip/.test(a.word));
  const picks = completeOutfit(clothes, occ, feel, fixed, hoodie);
  if (!picks.length) return { cards, reply: 'I couldn’t put an outfit together from your closet yet. Add shirts, pants or dresses, and shoes.' };
  const around = fixed.length ? `Built around your ${fixed.map(label).join(' and ').toLowerCase()}. ` : '';
  cards.push({ kind: 'outfit', itemIds: picks.map((c) => c.id!), title: occasion === 'Any' ? 'Outfit idea' : `${occasion} outfit`, reason: `${around}Picked for ${feel.toLowerCase()} weather.` });
  return { cards, reply: [...guessed, note.trim()].filter(Boolean).join(' '), options: [`another ${context}${fixed.length ? ` with ${fixed.map(label).join(' and ').toLowerCase()}` : ''}`] };
}

async function chore(s: string, confirmed = false): Promise<Result | null> {
  const m = s.match(/\bevery\s+(?:(\d+|other|two|three|four|six)\s+)?(day|week|month|year)s?\b/);
  if (!m) return null;
  const words: Record<string, number> = { other: 2, two: 2, three: 3, four: 4, six: 6 };
  const every = m[1] ? (words[m[1]] ?? Number(m[1])) : 1;
  const unit = m[2];
  const dates = findDates(s);
  const found = findTime(s);
  const time = found && settleMeridiem(s, found);
  if (time?.ambiguous) return askMeridiem(s, time);
  const name = tidy(
    cut(s, [{ value: '', index: m.index!, length: m[0].length }, ...dates, time])
      .replace(found && found.ambiguous && !time?.ambiguous ? PART_OF_DAY : /$^/, ' ')
      .replace(/\b(?:(?:and\s+)?(?:please\s+)?(?:add|put)(?:\s+it)?\s+)?(?:to|on|in)\s+(?:my\s+|the\s+)?calendar\b/g, ' ')
      .replace(/\b(starting|beginning|from|on|at)\b(?=\s*(?:,|$|\s(?:starting|beginning|from|on|at)\b))/g, ' ')
      .replace(/^(please\s+)?(remind me to|remind me|i need to|i have to|i've got to|i should|add (a |an )?(chore|task|appointment|event)?( to)?|new (chore|task)|chore|task|add|schedule)\b/, '')
      .replace(/\b(starting|beginning|from|on|at)\s*$/, ''),
  );
  if (!name) return null;
  // "...every 6 months starting" with no date: ask when the first one is instead of guessing today.
  if (!dates.length && /\b(starting|beginning|from)\b/.test(s))
    return {
      cards: [],
      reply: `When is the first one? For example “${sentence(name)} ${m[0]} starting Jan 15 at 9am”.`,
    };
  const cards: Card[] = [];
  const title = titled(name);
  const first = dates[0]?.value ?? today();
  if (!confirmed && time) {
    const ask = await confirmOverlap(s, found, { title, date: first, time: time.value, repeat: 'none' }, () => chore(s, true));
    if (ask) return ask;
  }
  await runAction('add_chore', { title, every, unit, next_due: dates[0]?.value, time: time?.value }, cards);
  const task = time ? await db.tasks.filter((x) => x.title === title && x.nextDue === first).last() : undefined;
  const heads = time ? await clashNote({ taskId: task?.id, title, date: first, time: time.value, repeat: 'none' }, confirmed) : '';
  return { cards, reply: `Added to your calendar ${m[0]}, starting ${first === today() ? 'today' : pretty(first, { weekday: 'long', month: 'short', day: 'numeric' })}.${heads ? ` ⚠️ ${heads}` : ''}` };
}

/** "4pm to 5:30pm" / "4-5:30pm" / "9 to 11am": the end time right after the start, and how much text it took. */
function findEnd(s: string, start: Found): { end: Found; length: number } | undefined {
  const r = s.slice(start.index + start.length).match(/^\s*(?:to|-|–|until|till|through)\s*(\d{1,2}(?:[:.]?\d{2})?\s*(?:am|pm|a\.m\.?|p\.m\.?)?)(?!\d)/);
  const end = r && findTime(`at ${r[1].trim()}`);
  return end ? { end, length: start.length + r![0].length } : undefined;
}

/** Puts a time without am/pm in the same half of the day as `like` ("9 to 11am": 9 is AM). */
function sameHalf(t: Found, like: string, after?: string): Found {
  if (!t.ambiguous) return t;
  const [h, m] = t.value.split(':').map(Number);
  let hh = (h % 12) + (+like.slice(0, 2) >= 12 ? 12 : 0);
  if (after && hh * 60 + m <= +after.slice(0, 2) * 60 + +after.slice(3, 5) && hh < 12) hh += 12;
  return { ...t, value: `${String(hh).padStart(2, '0')}:${String(m).padStart(2, '0')}`, ambiguous: false };
}

/** "9 to 11am", "from 4 - 5:30pm": a range whose start has no am/pm (findTime would only see the end). */
function findRangeStart(s: string): Found | undefined {
  const m = s.match(/(?<![\d/:])(?:at\s+)?(\d{1,2}(?:[:.]?\d{2})?)\s*(?:to|-|–|until|till)\s*\d{1,2}(?:[:.]?\d{2})?\s*(?:am|pm|a\.m\.?|p\.m\.?)(?![a-z])/);
  if (!m) return undefined;
  const t = findTime(`at ${m[1]}`);
  return t && { ...t, index: m.index!, length: m[0].indexOf(m[1]) + m[1].length };
}

async function event(s: string, confirmed = false, allDay = false): Promise<Result | null> {
  const dates = findDates(s);
  let found = findRangeStart(s) ?? findTime(s);
  const range = found && findEnd(s, found);
  if (found && range && found.ambiguous && !range.end.ambiguous) {
    // "4 to 5:30pm": the start is PM too (unless that would put it after the end: "11 to 1pm" is 11 AM).
    const pmStart = sameHalf(found, range.end.value);
    found = pmStart.value <= range.end.value ? pmStart : { ...pmStart, value: `${String(+pmStart.value.slice(0, 2) - 12).padStart(2, '0')}${pmStart.value.slice(2)}` };
  }
  const time = found && settleMeridiem(s, found);
  if (!dates.length && !time) return null;
  if (time?.ambiguous) return askMeridiem(s, time);
  const when = !dates.length && time ? nextTime(time) : { date: dates[0]?.value ?? today(), value: time?.value };
  const date = when.date;
  // "remind me / notify me / alert me at 2pm": she wants the alert at 2pm, not an hour before.
  const remind = !!time && /\b(remind|notify|alert|ping|nudge|text)\b\s+(me|her)\b|\breminder\b/.test(s);
  const endTime = range && time && !time.ambiguous ? sameHalf(range.end, time.value, time.value).value : undefined;
  const name = tidy(
    cut(s, [...dates, time && range ? { ...time, length: range.length } : time])
      .replace(found && found.ambiguous && !time?.ambiguous ? PART_OF_DAY : /$^/, ' ')
      .replace(/^\s*(please\s+)?((remind|notify|alert|ping|nudge|text) (me|her)( to| about| that| of)?|set (a |an )?(reminder|alert)( to| for)?|add (an? )?(event|appointment|reminder)?|schedule|put|create|new event)\b/, '')
      .replace(/^\s*(i|we) (need to|have to|'ve got to|got to|gotta|should|must|will|'ll)\s+|^\s*(need to|have to|gotta)\s+/, '')
      .replace(/^(a |an )?(reminder|alert)( to| for| about)?\b/, '')
      .trim()
      .replace(/^(to|that|about)\b\s*/, '')
      .replace(/\b(on|at|for|from)\s*$/, '')
      .replace(/\bon my calendar\b|\bto (my )?calendar\b/, ''),
  );
  if (!name) return null;
  const askTime = 'What time? Try "at 7:25pm" or "at 7:25".';
  if (!when.value && /\b(remind|notify|alert|ping|nudge)\b\s+(me|her)\b|\breminder\b/.test(s)) return { cards: [], reply: askTime };
  if (!when.value && /\b(at|@)\s*\d/.test(name)) return { cards: [], reply: `I couldn't read the time. ${askTime}` };
  const title = titled(name);
  // No time given, but she always does this at the same time: ask instead of making it all-day.
  const usual = !when.value && !allDay ? usualTime(title) : undefined;
  if (usual) {
    confirming = { s, original, add: () => runCommand(`${s} at ${usual}`, true), no: () => event(s, false, true) };
    return { cards: [], reply: `At ${prettyTime(usual)}, like usual?`, options: [`Yes, ${prettyTime(usual)}`, 'No, all day'] };
  }
  if (!confirmed) {
    const ask = await confirmOverlap(s, found, { title, date, time: when.value, endTime, repeat: 'none' }, () => event(s, true));
    if (ask) return ask;
  }
  const cards: Card[] = [];
  await runAction('add_event', { title, date, time: when.value, ...(endTime ? { end_time: endTime } : {}), ...(remind ? { alert: 0 } : {}) }, cards);
  if (!when.value) return { cards, reply: '' };
  // Say plainly when the notification comes, and if this phone won't get it.
  const day = date === today() ? 'today' : date === addDays(today(), 1) ? 'tomorrow' : pretty(date, { weekday: 'long', month: 'short', day: 'numeric' });
  const alertAt = remind ? prettyTime(when.value) : null;
  const n = new Date();
  const past = date === today() && when.value <= `${String(n.getHours()).padStart(2, '0')}:${String(n.getMinutes()).padStart(2, '0')}`;
  if (past) return { cards, reply: `Added, but ${prettyTime(when.value)} today has already passed, so there won't be a notification.` };
  // Compare with everything else that day, leaving out the event just saved.
  const saved = await db.events.filter((e) => e.title === title && e.date === date && e.time === when.value).last();
  const heads = await clashNote({ id: saved?.id, title, date, time: when.value, repeat: 'none' }, confirmed);
  const off = pushState() !== 'on' ? ' Notifications are off on this phone, so turn them on in Settings to get it.' : '';
  // Last time she tied something to this ("be at school 30 minutes before the doctor"): offer it again.
  const lead = saved && leadFor(title);
  let offer: Pick<Result, 'options'> & { text: string } = { text: '' };
  if (lead && saved) {
    const anchorEv = saved;
    const p = placeFrom(anchorEv, lead.offset, lead.edge);
    if (p) {
      confirming = { s, original, add: () => addLinked(anchorEv, lead), no: async () => ({ cards: [], reply: 'Okay, just the one.' }) };
      offer = { text: ` Last time you also added "${lead.title}" ${gapWords(lead)}. Add that again, at ${prettyTime(p.time)}?`, options: ['Yes, add it', 'No thanks'] };
    }
  }
  return { cards, ...(offer.options ? { options: offer.options } : {}), reply: `${alertAt ? `I'll remind you ${day} at ${alertAt}.` : `Added for ${day} at ${prettyTime(when.value)}${endTime ? ` to ${prettyTime(endTime)}` : ''}. ${new Date(`${date}T${when.value}`).getTime() - 3_600_000 > Date.now() ? "I'll remind you an hour before." : `I'll remind you at ${prettyTime(when.value)}.`}`}${off}${heads ? ` ⚠️ ${heads}` : ''}${offer.text}` };
}

// ---------- "be at his school 30 minutes before his appointment with the doctor" ----------

const gapWords = (l: Pick<Lead, 'offset' | 'edge'>) => {
  const n = Math.abs(l.offset);
  const amount = n % 60 === 0 ? `${n / 60} hour${n === 60 ? '' : 's'}` : n > 60 ? `${Math.floor(n / 60)} h ${n % 60} min` : `${n} minutes`;
  return `${amount} ${l.offset < 0 ? 'before' : 'after'}${l.edge === 'end' ? ' it ends' : ''}`;
};

/** Adds `lead` tied to `anchorEv`, and remembers it for next time. */
async function addLinked(anchorEv: CalEvent, lead: Lead, confirmed = false, s = ''): Promise<Result> {
  const p = placeFrom(anchorEv, lead.offset, lead.edge)!;
  const ref = anchorEv.repeat === 'none' ? refOf(anchorEv) : undefined; // a repeating event: place it once, without a link
  const anchor = ref ? { ref, offset: lead.offset, edge: lead.edge, title: anchorEv.title } : undefined;
  if (!confirmed) {
    const ask = await confirmOverlap(s, undefined, { title: lead.title, date: p.date, time: p.time, repeat: 'none', anchor }, () => addLinked(anchorEv, lead, true, s), (t) =>
      rerun(`${lead.title} ${+p.date.slice(5, 7)}/${+p.date.slice(8, 10)} at ${spoken(t)}`),
    );
    if (ask) return ask;
  }
  const cards: Card[] = [];
  await runAction('add_event', { title: lead.title, date: p.date, time: p.time, ...(anchor ? { anchor } : {}) }, cards);
  learnLead(anchorEv.title, lead);
  const day = p.date === today() ? 'today' : p.date === addDays(today(), 1) ? 'tomorrow' : pretty(p.date, { weekday: 'long', month: 'short', day: 'numeric' });
  const saved = await db.events.filter((e) => e.title === lead.title && e.date === p.date && e.time === p.time).last();
  const heads = await clashNote({ id: saved?.id, title: lead.title, date: p.date, time: p.time, repeat: 'none', anchor }, true);
  return {
    cards,
    reply: `Added "${lead.title}" ${day} at ${prettyTime(p.time)}, ${gapWords({ ...lead, edge: 'start' })} ${anchorEv.title}${lead.edge === 'end' ? ` ends (${prettyTime(anchorEv.endTime!)})` : ` (${prettyTime(anchorEv.time!)})`}.${anchor ? ' If that moves, this moves with it.' : ''}${heads ? ` ⚠️ ${heads}` : ''}`,
  };
}

const NUM_WORDS = NUM.slice(1, -1);
const RELATIVE = new RegExp(
  `^(?:please\\s+)?(?:(?:i|we)\\s+(?:need|have|want|got)\\s+to\\s+|(?:i|we)(?:'ve|\\s+have)\\s+got\\s+to\\s+|(?:i|we)\\s+(?:should|must|gotta|will|'ll)\\s+|(?:i|we)'ll\\s+|remind me to\\s+|need to\\s+|add\\s+)?` +
    `(.+?)\\s+(an?|half an|${NUM_WORDS}|\\d+)\\s*(minutes?|mins?|hours?|hrs?)\\s+(before|after|ahead of|prior to|early for|earlier than|later than)\\s+(.+)$`,
);

async function relative(s: string): Promise<Result | null> {
  const m = s.match(RELATIVE);
  if (!m) return null;
  const n = m[2] === 'half an' ? 0.5 : /^an?$/.test(m[2]) ? 1 : num(m[2]);
  const minutes = Math.round(n * (m[3].startsWith('h') ? 60 : 1));
  const sign = /^(after|later)/.test(m[4]) ? 1 : -1;
  let target = m[5];
  const edge: Lead['edge'] = /\b(ends?|is over|finishes|gets out|lets out)\b|^the end of\b/.test(target) ? 'end' : 'start';
  target = target.replace(/\b(ends?|is over|finishes|gets out|lets out|starts?|begins?)\b|^the (end|start) of\b/g, ' ');
  const dates = findDates(target);
  const what = tidy(cut(target, dates));
  const title = titled(tidy(m[1]));
  if (!title || !what) return null;
  if (!findTarget(what, await db.events.toArray(), dates[0]?.value).event)
    return { cards: [], reply: `I couldn't find "${what}" on your calendar. Add it first, with a time, and then tell me again.` };
  return pick(target, async (a) => {
    if (edge === 'end' && !a.endTime) return { cards: [], reply: `${a.title} doesn't have an end time. Add one on the Calendar, or tell me how long before it starts.` };
    return addLinked(a, { title, offset: sign * minutes, edge }, false, s);
  });
}

// ---------- "move the dentist to 4pm" / "cancel soccer practice on friday" ----------

const linkedTo = async (ev: CalEvent) => {
  const ref = refOf(ev);
  return ref ? db.events.filter((e) => e.anchor?.ref === ref).toArray() : [];
};

async function move(s: string, confirmed = false): Promise<Result | null> {
  const m = s.match(/^(?:please\s+)?(?:move|change|reschedule|push|shift|switch)\s+(.+?)\s+(?:to|until|till)\s+(.+)$/);
  if (!m) return null;
  const whenText = m[2];
  const dates = findDates(whenText);
  // "to 7" / "to 6:30": a bare time
  const bare = /^\d{1,2}(?:[:.]?\d{2})?$/.test(whenText.trim()) ? findTime(`at ${whenText.trim()}`) : undefined;
  const found = bare ? { ...bare, index: 0, length: whenText.length } : findTime(whenText);
  if (!dates.length && !found) return null;
  const time = found && settleMeridiem(whenText, found);
  if (time?.ambiguous) {
    // Ask AM/PM about the new time; her answer re-runs this request with it filled in.
    return askMeridiem(s, { ...time, index: time.index + s.length - whenText.length });
  }
  return pick(
    m[1],
    async (ev) => {
      if (ev.repeat !== 'none' || ev.readOnly) return { cards: [], reply: `${ev.title} repeats, so change it on the Calendar (or in Apple Calendar) to pick which ones.` };
      const date = dates[0]?.value ?? ev.date;
      return moveTo(ev, date, time?.value ?? ev.time, confirmed, s);
    },
    { timed: false, linked: true },
  );
}

/** Moves `ev` to `date` at `newTime`, keeping its length; asks first if that overlaps something. */
async function moveTo(ev: CalEvent, date: string, newTime: string | undefined, confirmed: boolean, s: string): Promise<Result> {
      const shift = newTime && ev.time ? toMin(newTime) - toMin(ev.time) : 0;
      const endTime = ev.endTime && newTime ? (() => { const e = toMin(ev.endTime) + shift; return e > 0 && e < 1440 ? hhmm(e) : undefined; })() : undefined;
      const next = { ...ev, date, time: newTime, endTime };
      if (!confirmed) {
        const ask = await confirmOverlap(s, undefined, next, () => moveTo(ev, date, newTime, true, s), (t) => moveTo(ev, date, t, false, s));
        if (ask) return ask;
      }
      await saveEvent(next);
      const linked = await linkedTo(ev);
      const heads = await clashNote(next, true);
      return {
        cards: [],
        reply: `Moved ${ev.title} to ${evLabel(next).slice(ev.title.length + 2)}.${linked.length ? ` ${linked.map((l) => `"${l.title}"`).join(' and ')} moves with it.` : ''}${heads ? ` ⚠️ ${heads}` : ''}`,
      };
}

async function cancel(s: string): Promise<Result | null> {
  const m = s.match(/^(?:please\s+)?(?:cancel|delete|remove|clear|take off)\s+(.+?)(?:\s+(?:from|off)\s+(?:my\s+|the\s+)?calendar)?$/);
  if (!m || /\b(list|cart|order|grocer(y|ies))\b/.test(s)) return null;
  return pick(
    m[1],
    async (ev) => {
      if (ev.readOnly) return { cards: [], reply: `${ev.title} is part of a repeating Apple Calendar event. Delete it in the Calendar app.` };
      const linked = await linkedTo(ev);
      confirming = {
        s,
        original,
        add: async () => {
          await deleteEvent(ev);
          for (const l of linked) await deleteEvent(l).catch(() => {});
          return { cards: [], reply: `Deleted ${ev.title}${linked.length ? ` and ${linked.map((l) => `"${l.title}"`).join(' and ')}` : ''}.` };
        },
        no: async () => ({ cards: [], reply: `Okay, I kept ${ev.title}.` }),
      };
      return {
        cards: [],
        reply: `Delete ${evLabel(ev)}${ev.repeat !== 'none' ? ' (every time it repeats)' : ''}?${linked.length ? ` That also deletes ${linked.map((l) => `"${l.title}"`).join(' and ')}, which is tied to it.` : ''}`,
        options: ['Yes, delete it', 'No, keep it'],
      };
    },
    { timed: false, linked: true },
  );
}

async function groceries(s: string): Promise<Result | null> {
  const m = s.match(
    /^(?:please\s+)?(?:add|put|buy|get|need|we need|i need|pick up|grab)\s+(.+?)(?:\s+(?:to|on|in|into)\s+(?:the\s+|my\s+|our\s+)?(?:(?:grocery|groceries|shopping|whole foods)\s*)?(?:list|order|cart)?)?$/,
  );
  const m2 = s.match(/^(?:groceries|grocery list|shopping list)\s*:?\s+(.+)$/);
  const list = m?.[1] ?? m2?.[1];
  if (!list) return null;
  const items = list
    .split(/,|\band\b|&|\+/)
    .map((x) => tidy(x.replace(/^(some|a|an|more)\s+/, '')))
    .filter(Boolean)
    .map(sentence);
  if (!items.length) return null;
  const cards: Card[] = [];
  await runAction('add_grocery_items', { items }, cards);
  // "add eggs to my order / cart": tick them for the next order and go to Groceries.
  if (/\b(?:to|on|in|into)\s+(?:the\s+|my\s+|our\s+)?(?:(?:grocery|groceries|whole foods)\s+)?(?:order|cart)$/.test(s)) {
    const added = new Set(cards.flatMap((c) => (c.kind === 'grocery' ? c.added : [])));
    await db.grocery.filter((g) => added.has(g.name)).modify({ checked: true });
    const all = await db.grocery.toArray();
    const ticked = all.filter((g) => g.onList && g.checked);
    const stores = [...new Set(ticked.map((g) => itemStore(g, all)))]; // what the Groceries button will say
    const from = stores.length === 1 ? storeName(stores[0]) : `${stores.length} stores`;
    return { cards, reply: `Ticked for your next order. Tap “Order ${ticked.length} ticked from ${from}” on the Groceries tab.`, navigate: 'groceries' };
  }
  return { cards, reply: '' };
}

/** Tries to handle the request without AI. Returns null if it isn't a phrasing this understands. */
export async function runCommand(prompt: string, resumed = false): Promise<Result | null> {
  const s = prompt
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/[?!]+$/, '')
    .replace(/^(hey|hi|ok|okay|can you|could you|please|i want to|i'd like to)\s+/g, '')
    .trim();
  if (!s) return null;
  if (!resumed) {
    // Answering "Which one?", "Add it anyway?" or "AM or PM?": finish the request she started.
    const which = await answerWhich(s);
    if (which) return which;
    const answered = await answerConfirm(s);
    if (answered) return answered;
    const again = answerMeridiem(s);
    if (again) return runCommand(again, true);
    original = prompt.replace(/[’]/g, "'");
  }

  if (/^(?:please\s+)?(?:move|change|reschedule|push|shift|switch)\b/.test(s)) {
    const r = await move(s);
    if (r) return r;
  }
  if (/^(?:please\s+)?(?:cancel|delete|remove|clear|take off)\b/.test(s)) {
    const r = await cancel(s);
    if (r) return r;
  }
  if (/\b(minutes?|mins?|hours?|hrs?)\s+(before|after|ahead of|prior to|early for|earlier than|later than)\b/.test(s)) {
    const r = await relative(s);
    if (r) return r;
  }

  // "add eggs to my grocery order" adds eggs; "create grocery order" / "order groceries" builds the order.
  if (/^(?:please\s+)?(?:add|put)\s+.+\s+(?:to|on|in|into)\s+(?:the\s+|my\s+|our\s+)?(?:grocery|groceries|shopping|whole foods)\b/.test(s)) {
    const r = await groceries(s);
    if (r) return r;
  }
  if (/\b(grocery|groceries)\s+order\b|\border\s+(my\s+)?groceries\b/.test(s)) return groceryOrder();
  if (/\bweather\b|\bforecast\b/.test(s)) return weather(s);
  if (/\boutfit\b|\bwhat (should i|to) wear\b/.test(s)) return outfit(s);
  if (/\b(trip|vacation)\b|\b(fly|flying|traveling|travelling|going) to\b/.test(s)) {
    const r = await trip(s);
    if (r) return r;
    return { cards: [], reply: 'Where and when? Try "add Chicago trip 5/17 to 5/22".' };
  }
  if (/\bevery\b/.test(s)) {
    const r = await chore(s);
    if (r) return r;
  }
  const hasWhen = findDates(s).length > 0 || !!findTime(s);
  if (hasWhen) return event(s);
  // Sounds like an event or chore but has no date: ask instead of putting it on the grocery list.
  if (/\b(appointment|appt|meeting|event|reminder|remind|notify|alert|call|party|dinner with|lunch with|chore|task|schedule)\b/.test(s))
    return { cards: [], reply: 'When is it? Add a day or time, like "dentist Friday 3pm", or "every 2 weeks" for a repeating chore.' };
  const g = await groceries(s);
  if (!g && !/^(yes|yeah|yep|no|nope|ok|okay|sure|thanks|thank you|am|pm)\b/.test(s)) logMiss(prompt.trim()); // listed in Settings, so it can be taught
  return g;
}

export const COMMAND_EXAMPLES = [
  'Add Chicago trip 5/17 to 5/22',
  'Add milk, eggs and bananas',
  'Create grocery order',
  'Dentist Friday 3pm',
  'Remind me to change the air filter every 3 months',
  'Weather in Denver Saturday',
  'Pick an outfit for dinner tonight',
];

export const helpReply = () =>
  `I didn't catch that. Try one of these: ${COMMAND_EXAMPLES.map((e) => `"${e}"`).join(', ')}. Dates like 5/17, "May 17", "Friday" or "tomorrow" all work.`;

