// Map pins and weather for the trip shown on the Home screen.
// Places are looked up once per trip (and again only if the destination or hotel changes),
// then cached on the trip record so the map works offline and doesn't re-query.
import { db, type Trip, type TripGeo } from './db';
import { addDays, today } from './dates';
import { WMO } from './assistant';

type Pt = { lat: number; lng: number; label: string };

const geoKey = (t: Trip) => [t.destination, t.hotel ?? '', t.hotelAddress ?? ''].join('|');

/** The hotel field often holds "Name, address, conf #"; keep the part useful for a map search. */
function hotelQuery(t: Trip): string {
  if (t.hotelAddress?.trim()) return t.hotelAddress.trim();
  return (t.hotel ?? '')
    .split(/·|\bconf(irmation)?\b|#/i)[0]
    .replace(/[,\s]+$/, '')
    .trim();
}

async function findCity(name: string): Promise<Pt | undefined> {
  // Open-Meteo geocoding: free, no key, made for browser use.
  const city = name.split(',')[0].trim();
  const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=5&language=en`).then((x) => x.json());
  const list = (r.results ?? []) as { name: string; admin1?: string; country?: string; country_code: string; latitude: number; longitude: number }[];
  if (!list.length) return undefined;
  const hint = name.toLowerCase();
  const p =
    list.find((x) => (x.admin1 && hint.includes(x.admin1.toLowerCase())) || (x.country && hint.includes(x.country.toLowerCase()))) ??
    list.find((x) => x.country_code === 'US') ??
    list[0];
  return { lat: p.latitude, lng: p.longitude, label: `${p.name}${p.admin1 ? ', ' + p.admin1 : ''}` };
}

async function findAddress(q: string, near?: Pt): Promise<Pt | undefined> {
  // OpenStreetMap Nominatim: street addresses and named places. Light use only (one lookup per trip).
  const params = new URLSearchParams({ q, format: 'jsonv2', limit: '1' });
  if (near) params.set('viewbox', `${near.lng - 0.6},${near.lat + 0.6},${near.lng + 0.6},${near.lat - 0.6}`);
  const r = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, { headers: { Accept: 'application/json' } }).then((x) => x.json());
  const p = (r as { lat: string; lon: string; display_name: string }[])[0];
  return p ? { lat: +p.lat, lng: +p.lon, label: p.display_name.split(',').slice(0, 2).join(',') } : undefined;
}

/** Returns cached pins, looking them up first if the trip's places changed. */
export async function locateTrip(t: Trip): Promise<TripGeo> {
  const key = geoKey(t);
  if (t.geo?.key === key) return t.geo;
  const dest = await findCity(t.destination).catch(() => undefined);
  const q = hotelQuery(t);
  let hotel: Pt | undefined;
  if (q) {
    hotel = await findAddress(dest ? `${q}, ${dest.label}` : q, dest).catch(() => undefined);
    if (!hotel && dest) hotel = await findAddress(q, dest).catch(() => undefined);
  }
  const geo: TripGeo = { key, dest, hotel };
  if (t.id !== undefined) await db.trips.update(t.id, { geo });
  return geo;
}

export interface DayWeather {
  date: string;
  hi: number;
  lo: number;
  rain: number;
  sky: string;
}
export interface TripWeather {
  now?: { temp: number; sky: string };
  days: DayWeather[];
}

/** Current conditions plus a daily forecast for the rest of the trip (Open-Meteo goes 16 days out). */
export async function tripWeather(p: Pt, t: Trip): Promise<TripWeather> {
  const from = t.start > today() ? t.start : today();
  const last = addDays(today(), 15);
  const to = t.end < last ? t.end : last;
  if (from > to) return { days: [] };
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${p.lat}&longitude=${p.lng}` +
    `&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code` +
    `&temperature_unit=fahrenheit&timezone=auto&start_date=${from}&end_date=${to}`;
  const f = await fetch(url).then((x) => x.json());
  const d = f.daily ?? {};
  const days: DayWeather[] = (d.time ?? []).map((date: string, i: number) => ({
    date,
    hi: Math.round(d.temperature_2m_max[i]),
    lo: Math.round(d.temperature_2m_min[i]),
    rain: d.precipitation_probability_max[i] ?? 0,
    sky: WMO[d.weather_code[i]] ?? 'mixed',
  }));
  const now = f.current ? { temp: Math.round(f.current.temperature_2m), sky: WMO[f.current.weather_code] ?? 'mixed' } : undefined;
  return { now, days };
}

export const mapsLink = (q: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
export const directionsLink = (q: string) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(q)}`;
export { hotelQuery };
