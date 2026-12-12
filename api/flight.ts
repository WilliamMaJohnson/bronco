// POST /api/flight {number: "AA1234", date: "2026-12-01"} -> the flight's route, times and live status.
// Uses one of two flight-data services with free plans (set the key in .env.local / Vercel):
//   AERODATABOX_KEY  - AeroDataBox, from api.market (its free plan) or RapidAPI; the key's format says which. Looks up any date about a year
//                      ahead, so a trip's destination fills in as soon as she types the flight number.
//   AVIATIONSTACK_KEY - aviationstack (free plan, 100 lookups/month). Only knows today's flights, so the
//                      route comes from today's run of that flight number (normally the same route).
// Without a key it answers {configured: false} and the app simply doesn't show flight details.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { guard } from './_guard.js';

import type { FlightEnd, FlightInfo } from '../src/flightTypes.js';
import { airportCity } from '../src/airports.js';

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage & { body?: unknown }): Promise<Record<string, unknown>> {
  if (req.body !== undefined) return (typeof req.body === 'string' ? JSON.parse(req.body) : req.body) as Record<string, unknown>;
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10_000) throw new Error('Request too large');
  }
  return JSON.parse(raw || '{}');
}

/** "2026-12-01 08:05-06:00" or "2026-12-01T08:05:00+00:00" -> "2026-12-01 08:05" (the airport's local clock). */
const local = (s: unknown) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s) ? `${s.slice(0, 10)} ${s.slice(11, 16)}` : undefined);
const minutesLate = (sched?: string, exp?: string) => {
  if (!sched || !exp) return undefined;
  const m = (Date.parse(exp.replace(' ', 'T') + 'Z') - Date.parse(sched.replace(' ', 'T') + 'Z')) / 60000;
  return Number.isFinite(m) ? Math.round(m) : undefined;
};
const cityOf = (airport?: string) => airport?.replace(/\s*(international|intl\.?|regional|municipal|airport|field)\b.*$/i, '').trim() || undefined;

// ---------- AeroDataBox ----------

type Adb = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ADB_STATUS: Record<string, FlightInfo['status']> = {
  Expected: 'scheduled', CheckIn: 'scheduled', Boarding: 'boarding', GateClosed: 'boarding', Departed: 'departed', EnRoute: 'departed',
  Approaching: 'departed', Delayed: 'delayed', Arrived: 'landed', Canceled: 'canceled', CanceledUncertain: 'canceled', Diverted: 'diverted',
};
function adbEnd(e: Adb | undefined): FlightEnd {
  const scheduled = local(e?.scheduledTime?.local);
  return {
    iata: e?.airport?.iata,
    airport: e?.airport?.name,
    city: airportCity(e?.airport?.iata) ?? e?.airport?.municipalityName ?? cityOf(e?.airport?.name),
    terminal: e?.terminal,
    gate: e?.gate,
    baggage: e?.baggageBelt,
    scheduled,
    expected: local(e?.runwayTime?.local) ?? local(e?.revisedTime?.local) ?? local(e?.predictedTime?.local),
  };
}
// RapidAPI keys are 50 characters ending in "jsn..."; anything else is an api.market key.
const viaRapidApi = (key: string) => /^[0-9a-z]{18}msh[0-9a-z]+jsn[0-9a-z]+$/i.test(key);

async function aeroDataBox(key: string, number: string, date: string): Promise<FlightInfo | null> {
  const path = `/flights/number/${number}/${date}?withAircraftImage=false&withLocation=false`;
  const r = viaRapidApi(key)
    ? await fetch(`https://aerodatabox.p.rapidapi.com${path}`, { headers: { 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': 'aerodatabox.p.rapidapi.com' } })
    : await fetch(`https://prod.api.market/api/v1/aedbx/aerodatabox${path}`, { headers: { 'x-api-market-key': key, 'x-magicapi-key': key, accept: 'application/json' } });
  if (r.status === 401 || r.status === 403) throw new Error(`flight service rejected the key (${r.status})`);
  if (r.status === 204 || r.status === 404) return null;
  if (!r.ok) throw new Error(`flight service ${r.status}`);
  const list = (await r.json()) as Adb[];
  const f = list?.[0];
  if (!f) return null;
  const from = adbEnd(f.departure);
  const to = adbEnd(f.arrival);
  let status = ADB_STATUS[f.status] ?? 'unknown';
  const delayMin = minutesLate(from.scheduled, from.expected);
  if (status === 'scheduled' && (delayMin ?? 0) > 15) status = 'delayed';
  return { number: f.number?.replace(/\s/g, '') ?? number, airline: f.airline?.name, date, status, delayMin, from, to };
}

// ---------- aviationstack ----------

const AS_STATUS: Record<string, FlightInfo['status']> = { scheduled: 'scheduled', active: 'departed', landed: 'landed', cancelled: 'canceled', incident: 'unknown', diverted: 'diverted' };
// Regional partners fly many flights for the big airlines under the same number but their own code
// ("UA 5400" is listed as YV 5400, airline name "United Airlines"). These names spot them.
const MARKETING: Record<string, RegExp> = {
  UA: /^united/i, DL: /^delta/i, AA: /^american/i, AS: /^alaska/i, WN: /^southwest/i, B6: /^jetblue/i, AC: /^air canada/i, HA: /^hawaiian/i,
};

/**
 * Her leg when one number flies several a day (e.g. Denver → Chicago → Boston).
 * Legs past her destination are ignored; of the rest, the first that hasn't landed yet, so after a
 * connection lands the next leg (from the connecting airport) takes over.
 */
export function defaultLeg(legs: FlightInfo[], to?: string): FlightInfo {
  const want = to?.trim().toLowerCase();
  const arrives = (l: FlightInfo) =>
    !!want && (l.to.iata?.toLowerCase() === want || [l.to.city, l.to.airport].some((x) => !!x && x.toLowerCase().includes(want)));
  const end = legs.findIndex(arrives);
  const mine = end >= 0 ? legs.slice(0, end + 1) : legs;
  return mine.find((l) => !['landed', 'canceled', 'diverted'].includes(l.status)) ?? mine[mine.length - 1];
}

/** Actual or estimated time; when the service only reports a delay, the scheduled time plus that delay. */
function expectedTime(e: Adb | undefined): string | undefined {
  const sched = local(e?.scheduled);
  const exp = local(e?.actual) ?? local(e?.estimated);
  const delay = Number(e?.delay);
  if (sched && delay > 0 && (!exp || exp === sched)) {
    const t = new Date(Date.parse(sched.replace(' ', 'T') + ':00Z') + delay * 60_000).toISOString();
    return `${t.slice(0, 10)} ${t.slice(11, 16)}`;
  }
  return exp;
}

async function aviationstack(key: string, number: string, date: string, to?: string): Promise<FlightInfo | null> {
  // The free plan only answers over plain http; paid plans use https. Try https first, then http.
  const query = async (params: string) => {
    const get = async (scheme: string) => {
      const r = await fetch(`${scheme}://api.aviationstack.com/v1/flights?access_key=${encodeURIComponent(key)}&${params}`);
      if (!r.ok && r.status !== 403) throw new Error(`flight service ${r.status}`);
      return (await r.json()) as { data?: Adb[]; error?: { code?: string; message?: string } };
    };
    let body = await get('https');
    if (body.error?.code === 'https_access_restricted') body = await get('http');
    if (body.error) throw new Error(body.error.message ?? 'flight service error');
    return body.data ?? [];
  };
  // The same flight is listed once per airline selling seats on it (codeshares). Use the airline
  // actually flying it under the number she typed.
  const own = (x: Adb) => String(x.flight?.iata ?? '').toUpperCase() === number;
  let mine = (await query(`flight_iata=${number}`)).filter(own);
  if (!mine.length) {
    // Not listed under its own code: probably a regional partner. One more lookup by the number alone,
    // keeping the entry flown for her airline (or one that says it's sold as her flight number).
    const [, code, digits] = /^([A-Z0-9]{2})(\d+)$/.exec(number)!;
    const brand = MARKETING[code];
    mine = (await query(`flight_number=${digits}`)).filter(
      (x) => String(x.flight?.codeshared?.flight_iata ?? '').toUpperCase() === number || (!x.flight?.codeshared && !!brand && brand.test(String(x.airline?.name ?? ''))),
    );
  }
  if (!mine.length) return null;
  // Her date if listed, else the closest day (still gives the route).
  const away = (x: Adb) => Math.abs(Date.parse(x.flight_date) - Date.parse(date));
  const nearest = mine.reduce((a, b) => (away(b) < away(a) ? b : a)).flight_date;
  const sameDay = nearest === date;
  const end = (e: Adb | undefined, live: boolean): FlightEnd => ({
    iata: e?.iata,
    airport: e?.airport,
    // City: known airports first; abroad the time zone names the city ("Europe/London"). US time
    // zones don't (America/Chicago covers Dallas), so there the airport name is used.
    city: airportCity(e?.iata) ?? (e?.timezone && !/^America\//.test(e.timezone) ? String(e.timezone).split('/').pop()!.replace(/_/g, ' ') : cityOf(e?.airport)),
    terminal: live ? e?.terminal : undefined,
    gate: live ? e?.gate : undefined,
    baggage: live ? e?.baggage : undefined,
    scheduled: live ? local(e?.scheduled) : undefined,
    expected: live ? expectedTime(e) : undefined,
  });
  const info = (f: Adb): FlightInfo => {
    // Another day's run of the flight only tells us the route, not her flight's status.
    const delayMin = sameDay ? (f.departure?.delay ?? undefined) : undefined;
    let status: FlightInfo['status'] = sameDay ? (AS_STATUS[f.flight_status] ?? 'unknown') : 'unknown';
    if (status === 'scheduled' && (delayMin ?? 0) > 15) status = 'delayed'; // airlines call up to 15 min "on time"
    return { number, airline: f.airline?.name, date, status, delayMin, from: end(f.departure, sameDay), to: end(f.arrival, sameDay) };
  };
  // One entry per leg (the same leg can be listed twice), in departure order.
  const seen = new Set<string>();
  const legs = mine
    .filter((x) => x.flight_date === nearest)
    .sort((a, b) => String(a.departure?.scheduled ?? '').localeCompare(String(b.departure?.scheduled ?? '')))
    .filter((x) => {
      const k = `${x.departure?.iata}>${x.arrival?.iata}`;
      return !seen.has(k) && !!seen.add(k);
    })
    .map(info);
  return { ...defaultLeg(legs, to), ...(legs.length > 1 ? { legs } : {}) };
}

/** True when a flight-data key is set on the server. */
export const flightConfigured = () => !!(process.env.AERODATABOX_KEY || process.env.AVIATIONSTACK_KEY);

/** Looks up one flight with whichever service has a key. */
export function fetchFlight(number: string, date: string, to?: string): Promise<FlightInfo | null> {
  const adb = process.env.AERODATABOX_KEY;
  return adb ? aeroDataBox(adb, number, date) : aviationstack(process.env.AVIATIONSTACK_KEY!, number, date, to);
}

export default async function handler(req: IncomingMessage & { body?: unknown }, res: ServerResponse) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  if (!(await guard(req, res))) return;
  if (!flightConfigured()) return send(res, 200, { configured: false });
  let body: Record<string, unknown>;
  try {
    body = await readBody(req);
  } catch {
    return send(res, 400, { error: 'Bad request' });
  }
  const number = String(body.number ?? '').toUpperCase().replace(/\s/g, '');
  const date = String(body.date ?? '');
  const to = typeof body.to === 'string' ? body.to.slice(0, 60) : undefined; // trip destination, to pick the right leg
  if (!/^[A-Z0-9]{2}\d{1,4}$/.test(number) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return send(res, 400, { error: 'number and date required' });
  try {
    const flight = await fetchFlight(number, date, to);
    return send(res, 200, { configured: true, flight });
  } catch (e) {
    return send(res, 502, { configured: true, error: (e as Error).message });
  }
}
