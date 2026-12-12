// What Bronco learns from how she uses it. Kept only on this phone (localStorage), never sent anywhere.
//  - Usual times: "Soccer practice" added at 6pm three times -> next time with no time given,
//    "At 6:00 PM, like usual?"; and when she says "at 6", the AM/PM question offers PM first.
//  - Prep buffers: "be at his school 30 minutes before the doctor" -> the next time she adds a
//    doctor appointment, offer to add the same thing again.
//  - Phrases it didn't understand, listed in Settings so they can be taught.

import { prettyTime } from './dates';

const KEY = 'broncoMemory';
const MAX_HABITS = 200;

export interface Lead {
  title: string; // "Be at his school"
  offset: number; // minutes from the edge (negative = before)
  edge: 'start' | 'end';
}
interface Habit {
  times: Record<string, number>; // "18:00" -> how often
  lead?: Lead;
  seen: number; // last used (ms), to forget old ones first
}
interface Memory {
  habits: Record<string, Habit>;
  misses: { text: string; at: number }[];
}

const STOP = new Set(['the', 'a', 'an', 'my', 'his', 'her', 'their', 'our', 'with', 'at', 'to', 'for', 'of', 'on', 'appointment', 'appt']);
const SYN: Record<string, string> = { dr: 'doctor', 'dr.': 'doctor', doc: 'doctor', "doctor's": 'doctor', doctors: 'doctor', pediatrician: 'doctor', dentists: 'dentist', "dentist's": 'dentist', mtg: 'meeting', practise: 'practice' };

/** Meaningful words of a title: "his appointment with the Doctor" -> ["doctor"]. */
export function words(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[’]/g, "'")
    .split(/[^a-z0-9'.]+/)
    .map((w) => w.replace(/^'+|'+$|\.$/g, ''))
    .map((w) => SYN[w] ?? w.replace(/'s$/, ''))
    .filter((w) => w && !STOP.has(w));
}
const keyOf = (title: string) => words(title).join(' ');

function load(): Memory {
  try {
    const m = JSON.parse(localStorage.getItem(KEY) ?? '') as Memory;
    return { habits: m.habits ?? {}, misses: m.misses ?? [] };
  } catch {
    return { habits: {}, misses: [] };
  }
}
function save(m: Memory) {
  const keys = Object.keys(m.habits);
  if (keys.length > MAX_HABITS) for (const k of keys.sort((a, b) => m.habits[a].seen - m.habits[b].seen).slice(0, keys.length - MAX_HABITS)) delete m.habits[k];
  try {
    localStorage.setItem(KEY, JSON.stringify(m));
  } catch {
    /* storage unavailable */
  }
}
function habit(m: Memory, title: string): Habit | undefined {
  const k = keyOf(title);
  if (!k) return undefined;
  return (m.habits[k] ??= { times: {}, seen: Date.now() });
}

/** She added something at a time: remember it. */
export function learnTime(title: string, time?: string) {
  if (!time) return;
  const m = load();
  const h = habit(m, title);
  if (!h) return;
  h.times[time] = (h.times[time] ?? 0) + 1;
  h.seen = Date.now();
  save(m);
}

/** Her usual time for this, once it's clear: at least twice, and most of the time. */
export function usualTime(title: string): string | undefined {
  const h = load().habits[keyOf(title)];
  if (!h) return undefined;
  const all = Object.entries(h.times);
  const total = all.reduce((n, [, c]) => n + c, 0);
  const [time, count] = all.sort((a, b) => b[1] - a[1])[0] ?? [];
  return time && count >= 2 && count / total >= 0.6 ? time : undefined;
}

/** For "at 6" with no am/pm: has she put something mentioned in `text` at 6 AM or 6 PM before? */
export function meridiemHint(text: string, hour12: number): 'AM' | 'PM' | undefined {
  const said = new Set(words(text));
  let am = 0;
  let pm = 0;
  for (const [k, h] of Object.entries(load().habits)) {
    if (!k.split(' ').every((w) => said.has(w))) continue;
    for (const [t, c] of Object.entries(h.times)) {
      const hh = +t.slice(0, 2);
      if (hh % 12 !== hour12 % 12) continue;
      if (hh >= 12) pm += c;
      else am += c;
    }
  }
  return am === pm ? undefined : pm > am ? 'PM' : 'AM';
}

/** She tied something to this event ("be at school 30 minutes before the doctor"). */
export function learnLead(anchorTitle: string, lead: Lead) {
  const m = load();
  const h = habit(m, anchorTitle);
  if (!h) return;
  h.lead = lead;
  h.seen = Date.now();
  save(m);
}
export function leadFor(title: string): Lead | undefined {
  const habits = load().habits;
  const exact = habits[keyOf(title)]?.lead;
  if (exact) return exact;
  // Otherwise the most recent one where either title's words contain the other's
  // ("Dr appointment" and "Max doctor appointment" are both "doctor").
  const mine = new Set(words(title));
  if (!mine.size) return undefined;
  return Object.entries(habits)
    .filter(([k, h]) => {
      if (!h.lead) return false;
      const theirs = k.split(' ');
      return theirs.every((w) => mine.has(w)) || [...mine].every((w) => theirs.includes(w));
    })
    .sort((a, b) => b[1].seen - a[1].seen)[0]?.[1].lead;
}

// ---------- things it didn't understand ----------

export function logMiss(text: string) {
  const m = load();
  m.misses = [{ text: text.slice(0, 200), at: Date.now() }, ...m.misses.filter((x) => x.text !== text)].slice(0, 30);
  save(m);
}
export const misses = () => load().misses;
export function clearMisses() {
  const m = load();
  m.misses = [];
  save(m);
}

/** For Settings: what it has learned, in words. */
export function summary(): string[] {
  const out: string[] = [];
  for (const [k, h] of Object.entries(load().habits)) {
    const usual = usualTime(k);
    if (usual) out.push(`"${k}" is usually at ${prettyTime(usual)}`);
    if (h.lead) out.push(`Before "${k}": ${h.lead.title}, ${Math.abs(h.lead.offset)} min ${h.lead.offset < 0 ? 'before' : 'after'}${h.lead.edge === 'end' ? ' it ends' : ''}`);
  }
  return out;
}
export function forgetAll() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
