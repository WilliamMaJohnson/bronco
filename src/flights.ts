// Flight numbers typed on a trip ("AA 1234", "Delta 1920"), looked up through /api/flight for the
// route (to fill in the destination) and live status (on time, delayed, gate, baggage claim).
// Lookups are cached on the phone so the free flight-data plan isn't used up.
import type { Trip } from './db';
import type { FlightInfo } from './flightTypes';
import { addDays, today } from './dates';
import { getPasscode } from './assistant';

export type { FlightInfo };

const AIRLINES: Record<string, string> = {
  american: 'AA', delta: 'DL', united: 'UA', southwest: 'WN', jetblue: 'B6', alaska: 'AS', spirit: 'NK', frontier: 'F9', hawaiian: 'HA',
  allegiant: 'G4', 'sun country': 'SY', breeze: 'MX', 'air canada': 'AC', westjet: 'WS', 'british airways': 'BA', lufthansa: 'LH',
  'air france': 'AF', klm: 'KL', aeromexico: 'AM', emirates: 'EK', qatar: 'QR', 'virgin atlantic': 'VS', icelandair: 'FI',
};
const KNOWN_CODES = new Set([...Object.values(AIRLINES), 'HA', 'QX', 'OO', 'YX', 'MQ', '9E', 'OH', 'G7', 'C5', 'ZW', 'YV', 'PT', 'EV', 'XP', 'VB', 'Y4', '4O', 'TS', 'PD', 'NH', 'JL', 'CX', 'SQ', 'QF', 'TK', 'IB', 'EI', 'AY', 'SK', 'LX', 'OS', 'AZ', 'TP', 'UX', 'VY', 'FR', 'U2', 'LA', 'AV', 'CM', 'Y4', 'VX']);
const AIRLINE_RE = new RegExp(`\\b(${Object.keys(AIRLINES).join('|')})(?:\\s+airlines?|\\s+airways)?\\s*(?:flight\\s*)?#?\\s*(\\d{1,4})\\b`, 'gi');

/** True when the text names an airline ("Delta", "American Airlines"). */
export const mentionsAirline = (text: string) =>
  new RegExp(`\\b(${Object.keys(AIRLINES).join('|')})\\s+(airlines?|airways|air lines|flight|\\d)`, 'i').test(text);

/** Every flight number in the text, as "AA1234", in the order typed. */
export function flightNumbers(text = ''): string[] {
  const found: { at: number; n: string }[] = [];
  for (const m of text.matchAll(AIRLINE_RE)) found.push({ at: m.index!, n: AIRLINES[m[1].toLowerCase()] + m[2] });
  // "AA 1234", "B6 615", "UA1"; the code needs a letter and isn't the end of a longer word (conf ABC123).
  // Lowercase ("aa 1234") and letter+digit codes ("B6") only count for airlines we know, so "Gate B12" isn't a flight.
  for (const m of text.matchAll(/(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]|[0-9][A-Za-z])\s?(\d{1,4})(?![\d:])(?!\s?(?:am|pm)\b)/g)) {
    const code = m[1].toUpperCase();
    const before = text.slice(0, m.index).toLowerCase();
    if (/\b(gate|seat|row|terminal|room|zone|group)\s*$/.test(before)) continue;
    if (!KNOWN_CODES.has(code) && (m[1] !== code || /\d/.test(code))) continue;
    found.push({ at: m.index!, n: code + m[2] });
  }
  return [...new Set(found.sort((a, b) => a.at - b.at).map((f) => f.n))];
}

export const prettyNumber = (n: string) => n.replace(/^([A-Z0-9]{2})(\d+)$/, '$1 $2');

/** Her flights on a trip: the first number flies on the day she leaves, a second one on the day she returns. */
export function tripFlights(trip: Pick<Trip, 'flight' | 'start' | 'end'> & { destination?: string }): { number: string; date: string; leg: 'out' | 'back'; to?: string }[] {
  const [out, back] = flightNumbers(trip.flight);
  // The way out goes to the trip's destination (used to pick the right leg of a multi-stop flight).
  return [...(out ? [{ number: out, date: trip.start, leg: 'out' as const, to: trip.destination || undefined }] : []), ...(back ? [{ number: back, date: trip.end, leg: 'back' as const }] : [])];
}

/** Live status is worth checking from the day before the flight through the day after. */
export const liveWindow = (date: string) => today() >= addDays(date, -1) && today() <= addDays(date, 1);

export interface Lookup {
  configured: boolean;
  flight: FlightInfo | null;
  error?: string;
}

const CACHE = 'flightCache';
function cache(): Record<string, { at: number; v: Lookup }> {
  try {
    return JSON.parse(localStorage.getItem(CACHE) ?? '{}');
  } catch {
    return {};
  }
}

/** The last lookup saved on this phone, without asking the server. */
export const cachedFlight = (number: string, date: string): FlightInfo | null => cache()[`${number}|${date}`]?.v.flight ?? null;

/** Looks up a flight. Fresh for 15 minutes around the flight day (the free plan has 100 lookups a month), 12 hours otherwise. */
/** `to`: where she's flying (city or airport), to pick her leg when the number flies several a day. */
export async function lookupFlight(number: string, date: string, force = false, to?: string): Promise<Lookup> {
  const key = `${number}|${date}`;
  const all = cache();
  const hit = all[key];
  const maxAge = liveWindow(date) ? 15 * 60_000 : 12 * 3_600_000;
  if (hit && !force && Date.now() - hit.at < maxAge) return hit.v;
  const res = await fetch('/api/flight', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-app-passcode': getPasscode() },
    body: JSON.stringify({ number, date, to }),
  });
  const v = (await res.json().catch(() => ({ configured: true, flight: null, error: 'bad response' }))) as Lookup;
  if (!res.ok) return { configured: v.configured ?? true, flight: hit?.v.flight ?? null, error: v.error ?? `status ${res.status}` };
  // keep the cache small: drop entries for flights more than a week past
  for (const k of Object.keys(all)) if (k.split('|')[1] < addDays(today(), -7)) delete all[k];
  all[key] = { at: Date.now(), v };
  try {
    localStorage.setItem(CACHE, JSON.stringify(all));
  } catch {
    /* storage full or unavailable */
  }
  return v;
}

/** The place name for the trip's destination: "Chicago", or the airport if the city isn't known. */
export const destinationOf = (f: FlightInfo) => f.to.city || f.to.airport || f.to.iata || '';

/** "8:05 AM" from "2026-12-01 08:05". */
export function clock(s?: string): string {
  if (!s) return '';
  const [h, m] = s.slice(11, 16).split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

export function statusLabel(f: FlightInfo): { text: string; tone: '' | 'warn' | 'bad' | 'good' } {
  switch (f.status) {
    case 'scheduled':
      return { text: 'On time', tone: 'good' };
    case 'boarding':
      return { text: 'Boarding', tone: 'good' };
    case 'departed':
      return { text: f.delayMin && f.delayMin > 15 ? `In the air · left ${f.delayMin} min late` : 'In the air', tone: '' };
    case 'landed':
      return { text: 'Landed', tone: 'good' };
    case 'delayed':
      return { text: f.delayMin ? `Delayed ${f.delayMin >= 60 ? `${Math.floor(f.delayMin / 60)} h ${f.delayMin % 60} min` : `${f.delayMin} min`}` : 'Delayed', tone: 'warn' };
    case 'canceled':
      return { text: 'Canceled', tone: 'bad' };
    case 'diverted':
      return { text: 'Diverted', tone: 'bad' };
    default:
      return { text: 'Status not available yet', tone: '' };
  }
}

// ---------- which leg she's leaving from (flights with a connection under the same number) ----------

export interface Point {
  lat: number;
  lng: number;
}

/** Her phone's position, or undefined if location is off, denied or slow. Never sent anywhere. */
export function myPosition(): Promise<Point | undefined> {
  return new Promise((done) => {
    if (!('geolocation' in navigator)) return done(undefined);
    navigator.geolocation.getCurrentPosition(
      (p) => done({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => done(undefined),
      { enableHighAccuracy: false, maximumAge: 10 * 60_000, timeout: 10_000 },
    );
  });
}

const POINTS_KEY = 'airportPoints';
/** Where an airport is (looked up once by its name on OpenStreetMap, then kept on the phone). */
export async function airportPoint(iata?: string, name?: string): Promise<Point | undefined> {
  if (!iata) return undefined;
  let all: Record<string, Point> = {};
  try {
    all = JSON.parse(localStorage.getItem(POINTS_KEY) ?? '{}');
  } catch {
    /* start fresh */
  }
  if (all[iata]) return all[iata];
  try {
    const q = new URLSearchParams({ q: name ? `${name} airport` : `${iata} airport`, format: 'jsonv2', limit: '1' });
    const r = (await fetch(`https://nominatim.openstreetmap.org/search?${q}`, { headers: { Accept: 'application/json' } }).then((x) => x.json())) as { lat: string; lon: string }[];
    if (!r[0]) return undefined;
    all[iata] = { lat: +r[0].lat, lng: +r[0].lon };
    localStorage.setItem(POINTS_KEY, JSON.stringify(all));
    return all[iata];
  } catch {
    return undefined;
  }
}

/** Distance in km. */
export function km(a: Point, b: Point): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** The leg departing from the airport she's at (within 60 km), or undefined. */
export async function legHere(legs: FlightInfo[]): Promise<number | undefined> {
  const me = await myPosition();
  if (!me) return undefined;
  let best: { i: number; d: number } | undefined;
  for (const [i, l] of legs.entries()) {
    const p = await airportPoint(l.from.iata, l.from.airport);
    if (!p) continue;
    const d = km(me, p);
    if (d <= 60 && (!best || d < best.d)) best = { i, d };
  }
  return best?.i;
}
