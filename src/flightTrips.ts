// Flights on her calendar (added in the app, or in iCloud and synced in) become trips on the Travel tab.
//   - A flight event: has a flight number plus a sign it's a flight ("Flight to Chicago (AA 1234)",
//     "AA 1234 DFW → ORD", "Delta 1920"), or says "Flight to <city>".
//   - Where it goes: from the flight lookup when a flight-data key is set, else from the event's title
//     or location ("to Chicago", "DFW → ORD").
//   - A later flight within 3 weeks that heads somewhere else (usually home) is the return: it sets the
//     trip's end date. A flight during an existing trip is added to that trip instead of making a new one.
// Each flight event is handled once, so a trip she deletes isn't recreated.
import { liveQuery } from 'dexie';
import { db, type CalEvent, type Trip } from './db';
import { addDays, prettyTime, today } from './dates';
import { createTrip } from './trips';
import { notifyAdded } from './notify';
import { AIRPORTS } from './airports';
import { destinationOf, flightNumbers, lookupFlight, mentionsAirline, prettyNumber } from './flights';

const code = (c: string) => AIRPORTS[c.toUpperCase()] ?? c.toUpperCase();

export interface FlightEvent {
  key: string; // stable id for the event on this day
  ev: CalEvent;
  numbers: string[];
  from?: string;
  to?: string;
}

/** A flight on her calendar, or undefined if the event isn't one. */
export function asFlight(ev: CalEvent): FlightEvent | undefined {
  if (ev.tripId !== undefined || ev.taskId !== undefined || ev.repeat !== 'none') return undefined;
  const text = [ev.title, ev.location, ev.notes].filter(Boolean).join(' · ');
  const numbers = flightNumbers(text);
  const route = /\b([A-Z]{3})\s*(?:→|->|–|—|-|to)\s*([A-Z]{3})\b/.exec(text);
  // A title that's only a flight number ("WN 123") counts too.
  const justNumber = numbers.length === 1 && /^\s*[A-Za-z0-9]{2}\s?\d{1,4}\s*$/.test(ev.title);
  const looksLikeFlight = /\bflight\b|✈|\bairlines?\b|\bairways\b|\bboarding\b/i.test(text) || mentionsAirline(text) || !!route || justNumber;
  if (!looksLikeFlight || (!numbers.length && !/\bflight (?:to|from)\b|✈/i.test(ev.title))) return undefined;
  const place = (s?: string) => s?.replace(/\s*\(.*$/, '').replace(/\s+(?:on|at|via)\b.*$/i, '').replace(/[\s,.·|–-]+$/, '').trim() || undefined;
  // "to phoenix" works as well as "to Phoenix"; the city is capitalized for the trip.
  const cap = (s?: string) => s?.replace(/\b([a-z])/g, (c) => c.toUpperCase());
  const to = route ? code(route[2]) : cap(place(/\bto\s+([A-Za-z][A-Za-z .'’-]+)/i.exec(ev.title)?.[1]));
  const from = route ? code(route[1]) : cap(place(/\bfrom\s+([A-Za-z][A-Za-z .'’-]+?)(?=\s+to\b|\s*\(|$)/i.exec(ev.title)?.[1]));
  return { key: `${ev.uid ?? `local-${ev.id}`}|${ev.date}`, ev, numbers, from, to };
}

const DONE_KEY = 'flightTripsDone';
function done(): Record<string, number | 'skip'> {
  try {
    return JSON.parse(localStorage.getItem(DONE_KEY) ?? '{}');
  } catch {
    return {};
  }
}
function saveDone(d: Record<string, number | 'skip'>) {
  try {
    localStorage.setItem(DONE_KEY, JSON.stringify(d));
  } catch {
    /* storage unavailable */
  }
}

/** Fills in from/to with the flight lookup when the server has a flight-data key (cached, so cheap). */
async function enrich(f: FlightEvent): Promise<FlightEvent> {
  if (!f.numbers[0] || (f.to && f.from)) return f;
  try {
    const r = await lookupFlight(f.numbers[0], f.ev.date);
    if (r.flight) return { ...f, to: f.to ?? (destinationOf(r.flight) || undefined), from: f.from ?? r.flight.from.city ?? r.flight.from.iata };
  } catch {
    /* offline or not set up: use what the event says */
  }
  return f;
}

const same = (a?: string, b?: string) => !!a && !!b && (a.toLowerCase().includes(b.toLowerCase()) || b.toLowerCase().includes(a.toLowerCase()));
const flightText = (f: FlightEvent) => [f.numbers.map(prettyNumber).join(', ') || f.ev.title, f.ev.time && prettyTime(f.ev.time)].filter(Boolean).join(' · ');

/** Adds a flight to a trip's flight details, keeping them in date order (outbound first, return second). */
function addFlightTo(trip: Trip, f: FlightEvent): string | undefined {
  if (f.numbers.length && f.numbers.every((n) => flightNumbers(trip.flight).includes(n))) return undefined;
  if (!f.numbers.length && trip.flight?.includes(f.ev.title)) return undefined;
  const text = flightText(f);
  if (!trip.flight?.trim()) return text;
  return f.ev.date <= trip.start ? `${text}, ${trip.flight}` : `${trip.flight}, ${text}`;
}

let running = false;

/** Looks through her calendar for flights that aren't on the Travel tab yet. */
export async function linkFlightsToTrips(): Promise<void> {
  if (running) return;
  running = true;
  const record = done();
  try {
    const events = await db.events.toArray();
    const flights = events
      .filter((e) => e.date >= addDays(today(), -1))
      .map(asFlight)
      .filter((f): f is FlightEvent => !!f && record[f.key] === undefined)
      .sort((a, b) => (a.ev.date + (a.ev.time ?? '')).localeCompare(b.ev.date + (b.ev.time ?? '')));
    if (!flights.length) return;

    const handled = new Set<string>();
    for (const raw of flights) {
      if (handled.has(raw.key)) continue;
      const f = await enrich(raw);
      handled.add(f.key);
      const trips = await db.trips.toArray();

      // During (or right around) a trip she already has: add the flight to it.
      const during = trips.find((t) => f.ev.date >= addDays(t.start, -1) && f.ev.date <= addDays(t.end, 1));
      // A trip from her calendar still waiting for its way home: this flight may be it.
      const open = trips.find((t) => t.end === t.start && f.ev.date > t.start && f.ev.date <= addDays(t.start, 21) && !same(f.to, t.destination) && record[`open|${t.id}`] !== undefined);
      const trip = during ?? open;
      if (trip) {
        const flight = addFlightTo(trip, f);
        const end = f.ev.date > trip.end ? f.ev.date : trip.end;
        if (flight || end !== trip.end) await db.trips.update(trip.id!, { ...(flight ? { flight } : {}), end });
        if (open && trip === open) {
          delete record[`open|${trip.id}`];
          notifyAdded(`Trip updated: ${trip.destination}`, `Your return flight is on your calendar, so the trip now ends ${f.ev.date}.`, `/?tab=travel&trip=${trip.id}`);
        }
        record[f.key] = trip.id!;
        continue;
      }

      // A new trip. Its return is the next flight within 3 weeks that heads somewhere else.
      if (!f.to) {
        // Can't tell where it goes yet (the flight lookup may know closer to the day): try again later.
        continue;
      }
      let back: FlightEvent | undefined;
      for (const later of flights) {
        if (handled.has(later.key) || later.ev.date <= f.ev.date || later.ev.date > addDays(f.ev.date, 21)) continue;
        const l = await enrich(later);
        if (same(l.to, f.to)) continue; // another event for the same trip out
        back = l;
        break;
      }
      const id = await createTrip({
        destination: f.to,
        start: f.ev.date,
        end: back?.ev.date ?? f.ev.date,
        flight: [flightText(f), back && flightText(back)].filter(Boolean).join(', '),
        notes: `Added from your calendar: “${f.ev.title}”${back ? ` and “${back.ev.title}”` : ''}.${back ? '' : ' Set the return date when you know it.'}`,
      });
      record[f.key] = id;
      if (back) {
        handled.add(back.key);
        record[back.key] = id;
      } else record[`open|${id}`] = id;
    }
  } finally {
    saveDone(record); // even after an error, so nothing handled is added twice
    running = false;
  }
}

/** Call once at startup: checks for new flights whenever her calendar changes. */
export function startFlightTrips() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  liveQuery(() => db.events.toArray()).subscribe({
    next: () => {
      clearTimeout(timer);
      timer = setTimeout(() => linkFlightsToTrips().catch(() => {}), 2000);
    },
    error: () => {},
  });
}
