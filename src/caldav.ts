// Two-way sync with Apple (iCloud) Calendar over CalDAV.
// Requests go through /api/caldav (see api/_caldav-proxy.js) because browsers can't call iCloud directly.
import { liveQuery } from 'dexie';
import { db, type CalEvent, type Repeat } from './db';
import { choreEvents, tripEvents } from './trips';
import { notifyAdded } from './notify';
import { getPasscode } from './assistant';
import { addDays, fmt, pretty, prettyTime, today } from './dates';
import { clashNote } from './conflicts';
import { learnTime } from './memory';

export const ICLOUD_BASE = (import.meta.env.VITE_CALDAV_BASE as string | undefined) ?? 'https://caldav.icloud.com/';
const KEY = 'appleCalendar';
const DAV = 'DAV:';
const CAL = 'urn:ietf:params:xml:ns:caldav';
const ICAL = 'http://apple.com/ns/ical/';

export interface AppleCalendarInfo {
  url: string;
  name: string;
  color?: string;
  enabled: boolean;
}

export interface AppleConfig {
  user: string;
  password: string;
  calendars: AppleCalendarInfo[];
  defaultCal?: string; // where new events are saved
  lastSync?: number;
  lastError?: string;
}

// ---------- config + status ----------

export function loadApple(): AppleConfig | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as AppleConfig) : null;
  } catch {
    return null;
  }
}

export function saveApple(cfg: AppleConfig | null) {
  try {
    if (cfg) localStorage.setItem(KEY, JSON.stringify(cfg));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable */
  }
  notify();
}

const listeners = new Set<() => void>();
let syncing = false;
export const isSyncing = () => syncing;
export function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function notify() {
  listeners.forEach((fn) => fn());
}

// ---------- transport ----------

interface DavResponse {
  status: number;
  body: string;
  url: string;
  etag?: string;
}

async function dav(
  cfg: Pick<AppleConfig, 'user' | 'password'>,
  method: string,
  url: string,
  opts: { depth?: string; body?: string; contentType?: string; ifMatch?: string; ifNoneMatch?: string } = {},
): Promise<DavResponse> {
  const res = await fetch('/api/caldav', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-app-passcode': getPasscode() },
    body: JSON.stringify({ method, url, user: cfg.user, password: cfg.password, ...opts }),
  });
  if (res.status === 401) throw new Error('Calendar sync needs the app passcode. Enter it in Settings.');
  if (res.status === 429) throw new Error('Too many wrong passcodes. Calendar sync is paused for an hour.');
  if (!res.ok && res.status !== 502) throw new Error(`Sync service unavailable (${res.status})`);
  const out = (await res.json()) as DavResponse;
  if (out.status === 401) throw new Error('Apple ID or app-specific password was not accepted.');
  if (out.status === 502) throw new Error(`Couldn't reach iCloud: ${out.body}`);
  return out;
}

const xml = (s: string) => new DOMParser().parseFromString(s, 'application/xml');
const all = (n: Document | Element, ns: string, name: string) => Array.from(n.getElementsByTagNameNS(ns, name));
const first = (n: Document | Element, ns: string, name: string) => n.getElementsByTagNameNS(ns, name)[0];
const abs = (href: string, base: string) => new URL(href, base).href;

function propfind(props: string) {
  return `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="${CAL}" xmlns:a="${ICAL}"><d:prop>${props}</d:prop></d:propfind>`;
}

// ---------- discovery ----------

export async function discoverCalendars(user: string, password: string): Promise<AppleCalendarInfo[]> {
  const cfg = { user, password };
  const r1 = await dav(cfg, 'PROPFIND', ICLOUD_BASE, { depth: '0', body: propfind('<d:current-user-principal/>') });
  const principalHref = first(xml(r1.body), DAV, 'current-user-principal')?.getElementsByTagNameNS(DAV, 'href')[0]?.textContent;
  if (!principalHref) throw new Error(`Couldn't find your iCloud account (status ${r1.status}).`);
  const principal = abs(principalHref, r1.url);

  const r2 = await dav(cfg, 'PROPFIND', principal, { depth: '0', body: propfind('<c:calendar-home-set/>') });
  const homeHref = first(xml(r2.body), CAL, 'calendar-home-set')?.getElementsByTagNameNS(DAV, 'href')[0]?.textContent;
  if (!homeHref) throw new Error("Couldn't find your calendars.");
  const home = abs(homeHref, r2.url);

  const r3 = await dav(cfg, 'PROPFIND', home, {
    depth: '1',
    body: propfind('<d:resourcetype/><d:displayname/><a:calendar-color/><c:supported-calendar-component-set/>'),
  });
  const cals: AppleCalendarInfo[] = [];
  for (const resp of all(xml(r3.body), DAV, 'response')) {
    const href = first(resp, DAV, 'href')?.textContent;
    if (!href || !first(resp, CAL, 'calendar')) continue; // not a calendar collection
    const comps = all(resp, CAL, 'comp').map((c) => c.getAttribute('name'));
    if (comps.length && !comps.includes('VEVENT')) continue; // e.g. Reminders lists
    const color = first(resp, ICAL, 'calendar-color')?.textContent?.trim().slice(0, 7) || undefined;
    cals.push({ url: abs(href, r3.url), name: first(resp, DAV, 'displayname')?.textContent || 'Calendar', color, enabled: true });
  }
  if (!cals.length) throw new Error('No calendars found in this iCloud account.');
  return cals;
}

// ---------- iCalendar parsing ----------

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

function unfold(ics: string): string[] {
  return ics.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/);
}

function parseLine(line: string): Prop | null {
  // NAME;PARAM=x;PARAM2="y:z":VALUE
  let i = 0;
  let inQuote = false;
  for (; i < line.length; i++) {
    if (line[i] === '"') inQuote = !inQuote;
    else if (line[i] === ':' && !inQuote) break;
  }
  if (i >= line.length) return null;
  const [name, ...rawParams] = line.slice(0, i).split(';');
  const params: Record<string, string> = {};
  for (const p of rawParams) {
    const [k, v = ''] = p.split('=');
    params[k.toUpperCase()] = v.replace(/^"|"$/g, '');
  }
  return { name: name.toUpperCase(), params, value: line.slice(i + 1) };
}

const unescapeText = (s: string) => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
const escapeText = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** Converts a wall-clock time in an IANA time zone to a local Date. */
function zonedToDate(y: number, mo: number, d: number, h: number, mi: number, tz: string): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(new Date(guess));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'));
    return new Date(guess - (wall - guess));
  } catch {
    return new Date(y, mo - 1, d, h, mi); // unknown zone: treat as local
  }
}

interface ParsedTime {
  date: string;
  time?: string;
}

function parseDateTime(p: Prop): ParsedTime {
  const v = p.value.trim();
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(v);
  if (!m) return { date: today() };
  const [, y, mo, d, h, mi, , z] = m;
  if (h === undefined || p.params.VALUE === 'DATE') return { date: `${y}-${mo}-${d}` };
  let dt: Date;
  if (z) dt = new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi));
  else if (p.params.TZID) dt = zonedToDate(+y, +mo, +d, +h, +mi, p.params.TZID.replace(/^\//, ''));
  else dt = new Date(+y, +mo - 1, +d, +h, +mi);
  return { date: fmt(dt), time: `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}` };
}

function mapRRule(rule: string): { repeat: Repeat; simple: boolean } {
  const parts = Object.fromEntries(rule.split(';').map((kv) => kv.split('=')));
  const freq = ({ DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' } as Record<string, Repeat>)[parts.FREQ] ?? 'none';
  const simple = freq !== 'none' && (!parts.INTERVAL || parts.INTERVAL === '1') && !parts.BYDAY && !parts.COUNT && !parts.UNTIL && !parts.BYMONTHDAY && !parts.BYSETPOS;
  return { repeat: freq, simple };
}

interface ParsedEvent {
  uid: string;
  title: string;
  date: string;
  time?: string;
  endDate?: string;
  endTime?: string;
  notes?: string;
  location?: string;
  repeat: Repeat;
  instance: boolean; // part of a recurring series
  complex: boolean; // recurrence rule we can't edit faithfully
  alert?: number; // minutes before the start, from the event's first alarm
  anchor?: CalEvent['anchor'];
}

/** "TRIGGER:-PT15M" -> 15 minutes before the start. Alarms at a fixed time or after the start are ignored. */
function triggerMinutes(p: Prop): number | undefined {
  if (p.params.VALUE === 'DATE-TIME' || p.params.RELATED === 'END') return undefined;
  const m = p.value.match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return undefined;
  const mins = (+(m[2] ?? 0) * 7 + +(m[3] ?? 0)) * 1440 + +(m[4] ?? 0) * 60 + +(m[5] ?? 0) + Math.round(+(m[6] ?? 0) / 60);
  if (m[1] !== '-' && mins > 0) return undefined;
  return mins;
}

export function parseEvents(ics: string): ParsedEvent[] {
  const out: ParsedEvent[] = [];
  let cur: Partial<ParsedEvent> & { start?: Prop; end?: Prop } | null = null;
  let depth = 0;
  let inAlarm = false;
  for (const line of unfold(ics)) {
    const p = parseLine(line);
    if (!p) continue;
    if (p.name === 'BEGIN') {
      if (p.value === 'VEVENT') {
        cur = { repeat: 'none', instance: false, complex: false };
        depth = 0;
      } else if (cur) {
        depth++;
        inAlarm = p.value === 'VALARM';
      }
      continue;
    }
    if (p.name === 'END') {
      if (p.value === 'VEVENT' && cur) {
        if (cur.start) {
          const s = parseDateTime(cur.start);
          const ev: ParsedEvent = {
            uid: cur.uid ?? crypto.randomUUID(),
            title: cur.title || '(No title)',
            date: s.date,
            time: s.time,
            notes: cur.notes,
            location: cur.location,
            repeat: cur.repeat ?? 'none',
            instance: !!cur.instance,
            complex: !!cur.complex,
            alert: s.time ? cur.alert : undefined,
            anchor: cur.anchor,
          };
          if (cur.end) {
            const e = parseDateTime(cur.end);
            if (!s.time) {
              const last = addDays(e.date, -1); // all-day DTEND is exclusive
              if (last > s.date) ev.endDate = last;
            } else {
              if (e.date > s.date) ev.endDate = e.date;
              ev.endTime = e.time;
            }
          }
          out.push(ev);
        }
        cur = null;
      } else if (cur) {
        depth--;
        inAlarm = false;
      }
      continue;
    }
    // Her alert from Apple Calendar ("at time of event", "15 minutes before"...): the first one counts.
    if (cur && inAlarm && depth === 1 && p.name === 'TRIGGER' && cur.alert === undefined) {
      const mins = triggerMinutes(p);
      if (mins !== undefined) cur.alert = mins;
      continue;
    }
    if (!cur || depth > 0) continue; // skip the rest of VALARM etc.
    switch (p.name) {
      case 'UID':
        cur.uid = p.value;
        break;
      case 'SUMMARY':
        cur.title = unescapeText(p.value);
        break;
      case 'DESCRIPTION':
        cur.notes = unescapeText(p.value) || undefined;
        break;
      case 'LOCATION':
        cur.location = unescapeText(p.value) || undefined;
        break;
      case 'X-BRONCO-ANCHOR': {
        // "uid:ABC;-30;start;Doctor": timed relative to another event (written by Bronco)
        const [ref, offset, edge, ...title] = unescapeText(p.value).split(';');
        if (ref && Number.isFinite(+offset) && (edge === 'start' || edge === 'end')) cur.anchor = { ref, offset: +offset, edge, title: title.join(';') };
        break;
      }
      case 'DTSTART':
        cur.start = p;
        break;
      case 'DTEND':
        cur.end = p;
        break;
      case 'RECURRENCE-ID':
        cur.instance = true;
        break;
      case 'RRULE': {
        const r = mapRRule(p.value);
        cur.repeat = r.repeat;
        cur.instance = true;
        cur.complex = !r.simple;
        break;
      }
    }
  }
  return out;
}

// ---------- iCalendar writing ----------

const pad = (n: number) => String(n).padStart(2, '0');
const utcStamp = (d: Date) =>
  `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00Z`;
const dateStamp = (s: string) => s.replace(/-/g, '');

function localDate(date: string, time: string) {
  const [y, m, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  return new Date(y, m - 1, d, h, mi);
}

function eventProps(ev: CalEvent): string[] {
  const lines: string[] = [`SUMMARY:${escapeText(ev.title)}`];
  if (ev.time) {
    const start = localDate(ev.date, ev.time);
    const end = ev.endTime && ev.endTime > ev.time ? localDate(ev.endDate ?? ev.date, ev.endTime) : new Date(start.getTime() + 3600000);
    lines.push(`DTSTART:${utcStamp(start)}`, `DTEND:${utcStamp(end)}`);
  } else {
    lines.push(`DTSTART;VALUE=DATE:${dateStamp(ev.date)}`, `DTEND;VALUE=DATE:${dateStamp(addDays(ev.endDate ?? ev.date, 1))}`);
  }
  if (ev.notes) lines.push(`DESCRIPTION:${escapeText(ev.notes)}`);
  if (ev.anchor) lines.push(`X-BRONCO-ANCHOR:${escapeText([ev.anchor.ref, ev.anchor.offset, ev.anchor.edge, ev.anchor.title].join(';'))}`);
  if (ev.every && ev.unit) lines.push(`RRULE:FREQ=${({ day: 'DAILY', week: 'WEEKLY', month: 'MONTHLY', year: 'YEARLY' } as const)[ev.unit]};INTERVAL=${ev.every}`);
  else if (ev.repeat !== 'none') lines.push(`RRULE:FREQ=${ev.repeat.toUpperCase()}`);
  return lines;
}

/** The alert as an Apple Calendar alarm, so her iPhone's Calendar alerts at the same moment. */
function alarmLines(ev: CalEvent): string[] {
  if (!ev.time || ev.alert === undefined) return [];
  const trigger = ev.alert === 0 ? 'PT0S' : `-PT${ev.alert}M`;
  return ['BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escapeText(ev.title)}`, `TRIGGER:${trigger}`, 'END:VALARM'];
}

function fold(line: string) {
  const out: string[] = [];
  while (line.length > 73) {
    out.push(line.slice(0, 73));
    line = ' ' + line.slice(73);
  }
  out.push(line);
  return out.join('\r\n');
}

function buildIcs(ev: CalEvent, uid: string): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Bronco//EN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${utcStamp(new Date())}`,
    ...eventProps(ev),
    ...alarmLines(ev),
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ]
    .map(fold)
    .join('\r\n');
}

/** Rewrites only the fields we edit, keeping alarms, attendees, location etc. from the original. */
function patchIcs(original: string, ev: CalEvent): string {
  const replaced = new Set(['SUMMARY', 'DTSTART', 'DTEND', 'DURATION', 'DESCRIPTION', 'RRULE', 'DTSTAMP', 'LAST-MODIFIED', 'X-BRONCO-ANCHOR']);
  const out: string[] = [];
  let inEvent = false;
  let depth = 0;
  let done = false;
  for (const line of unfold(original)) {
    if (!line) continue;
    const p = parseLine(line);
    if (p?.name === 'BEGIN' && p.value === 'VEVENT' && !done) {
      inEvent = true;
      depth = 0;
      out.push(line, `DTSTAMP:${utcStamp(new Date())}`, `LAST-MODIFIED:${utcStamp(new Date())}`, ...eventProps(ev));
      continue;
    }
    if (inEvent) {
      if (p?.name === 'BEGIN') depth++;
      if (p?.name === 'END' && p.value === 'VEVENT') {
        inEvent = false;
        done = true;
      } else if (p?.name === 'END') depth--;
      else if (depth === 0 && p && replaced.has(p.name)) continue;
    }
    out.push(line);
  }
  return out.map(fold).join('\r\n') + '\r\n';
}

// ---------- sync ----------

const stamp = (s: string) => `${dateStamp(s)}T000000Z`;

export async function syncApple(): Promise<void> {
  const cfg = loadApple();
  if (!cfg || syncing) return;
  syncing = true;
  notify();
  const from = addDays(today(), -31);
  const to = addDays(today(), 366);
  try {
    await pushToApple(cfg);
    const fresh: CalEvent[] = [];
    for (const cal of cfg.calendars.filter((c) => c.enabled)) {
      const body = `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="${CAL}">
  <d:prop><d:getetag/><c:calendar-data><c:expand start="${stamp(from)}" end="${stamp(to)}"/></c:calendar-data></d:prop>
  <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${stamp(from)}" end="${stamp(to)}"/></c:comp-filter></c:comp-filter></c:filter>
</c:calendar-query>`;
      const r = await dav(cfg, 'REPORT', cal.url, { depth: '1', body });
      if (r.status >= 400) throw new Error(`Couldn't read “${cal.name}” (status ${r.status}).`);
      for (const resp of all(xml(r.body), DAV, 'response')) {
        const href = first(resp, DAV, 'href')?.textContent;
        const data = first(resp, CAL, 'calendar-data')?.textContent;
        if (!href || !data) continue;
        const etag = first(resp, DAV, 'getetag')?.textContent ?? undefined;
        const parsed = parseEvents(data);
        for (const p of parsed) {
          if (p.uid.startsWith(MIRROR_PREFIX)) continue; // her chores and trips, already shown from the app's own data
          const series = p.instance || parsed.length > 1;
          fresh.push({
            title: p.title,
            date: p.date,
            time: p.time,
            endDate: p.endDate,
            endTime: p.endTime,
            notes: p.notes,
            location: p.location,
            alert: p.alert,
            anchor: p.anchor,
            // Expanded instances are one-off occurrences; unexpanded simple rules repeat locally.
            repeat: series && !p.complex ? p.repeat : 'none',
            source: 'apple',
            uid: p.uid,
            href: abs(href, r.url),
            etag,
            calUrl: cal.url,
            calName: cal.name,
            color: cal.color,
            readOnly: series,
            raw: series ? undefined : data,
          });
        }
      }
    }
    await db.transaction('rw', db.events, async () => {
      await db.events.filter((e) => e.source === 'apple').delete();
      await db.events.bulkAdd(fresh);
    });
    saveApple({ ...cfg, lastSync: Date.now(), lastError: undefined });
  } catch (e) {
    saveApple({ ...cfg, lastError: (e as Error).message });
    throw e;
  } finally {
    syncing = false;
    notify();
  }
}

/** Saves an event locally, and to Apple Calendar when it belongs there. */
export async function saveEvent(ev: CalEvent, targetCal?: string): Promise<void> {
  const isNew = ev.id === undefined; // read first: saving writes the new id onto ev
  const heads = isNew ? await clashNote(ev).catch(() => '') : ''; // checked before it's saved, so it isn't compared with itself
  await saveEventInner(ev, targetCal);
  if (isNew) learnTime(ev.title, ev.time); // her usual times (memory.ts)
  if (isNew)
    notifyAdded(
      heads ? `Added, with a conflict: ${ev.title}` : `Event added: ${ev.title}`,
      `${pretty(ev.date, { weekday: 'long', month: 'short', day: 'numeric' })}${ev.time ? ` at ${prettyTime(ev.time)}` : ''}${heads ? `. ${heads}` : ''}`,
      `/?tab=calendar&day=${ev.date}`,
    );
}

async function saveEventInner(ev: CalEvent, targetCal?: string): Promise<void> {
  const cfg = loadApple();
  const isApple = ev.source === 'apple';
  const calUrl = isApple ? ev.calUrl : targetCal;
  if (!cfg || !calUrl) {
    // Chosen "This phone only" while connected: keep it off Apple Calendar on later syncs too.
    await db.events.put(cfg && !isApple ? { ...ev, localOnly: true } : ev);
    return;
  }
  if (ev.readOnly) throw new Error('Repeating Apple events can only be changed in the Calendar app.');
  const uid = ev.uid ?? crypto.randomUUID();
  const href = ev.href ?? new URL(`${encodeURIComponent(uid)}.ics`, calUrl.endsWith('/') ? calUrl : calUrl + '/').href;
  const ics = isApple && ev.raw ? patchIcs(ev.raw, ev) : buildIcs(ev, uid);
  const r = await dav(cfg, 'PUT', href, {
    body: ics,
    contentType: 'text/calendar; charset=utf-8',
    ...(isApple && ev.etag ? { ifMatch: ev.etag } : {}),
    ...(!isApple ? { ifNoneMatch: '*' } : {}),
  });
  if (r.status === 412) throw new Error('This event was changed in Apple Calendar. Sync and try again.');
  if (r.status >= 400) throw new Error(`Apple Calendar didn't accept the change (status ${r.status}).`);
  const cal = cfg.calendars.find((c) => c.url === calUrl);
  await db.events.put({
    ...ev,
    localOnly: undefined,
    source: 'apple',
    uid,
    href,
    etag: r.etag,
    calUrl,
    calName: cal?.name,
    color: cal?.color,
    raw: ics,
  });
}

export async function deleteEvent(ev: CalEvent): Promise<void> {
  const cfg = loadApple();
  if (ev.source === 'apple') {
    if (!cfg) throw new Error('Apple Calendar is not connected.');
    if (ev.readOnly) throw new Error('Repeating Apple events can only be deleted in the Calendar app.');
    const r = await dav(cfg, 'DELETE', ev.href!, ev.etag ? { ifMatch: ev.etag } : {});
    if (r.status >= 400 && r.status !== 404) throw new Error(`Apple Calendar didn't allow the delete (status ${r.status}).`);
  }
  await db.events.delete(ev.id!);
}

// ---------- app → Apple: everything else on the app's calendar ----------
// Events added in the app before Apple Calendar was connected are uploaded to her default calendar
// (unless she chose "This phone only"). Repeating chores/appointments and trips are mirrored as
// events with fixed ids, so changing or deleting them in the app updates Apple Calendar too.

const MIRROR_PREFIX = 'ld-';
const MIRROR_KEY = 'appleMirror';
type Mirror = Record<string, { href: string; hash: string }>;

function loadMirror(): Mirror {
  try {
    return JSON.parse(localStorage.getItem(MIRROR_KEY) ?? '{}') as Mirror;
  } catch {
    return {};
  }
}
function saveMirror(m: Mirror | null) {
  try {
    if (m) localStorage.setItem(MIRROR_KEY, JSON.stringify(m));
    else localStorage.removeItem(MIRROR_KEY);
  } catch {
    /* storage unavailable */
  }
}

async function pushToApple(cfg: AppleConfig): Promise<void> {
  const calUrl = cfg.defaultCal;
  if (!calUrl) return;
  const problems: string[] = [];

  for (const ev of await db.events.filter((e) => e.source !== 'apple' && !e.localOnly).toArray()) {
    try {
      await saveEventInner(ev, calUrl);
    } catch (e) {
      problems.push(`${ev.title}: ${(e as Error).message}`);
    }
  }

  const [tasks, trips] = await Promise.all([db.tasks.toArray(), db.trips.toArray()]);
  const wanted = new Map<string, CalEvent>();
  for (const e of choreEvents(tasks)) wanted.set(`${MIRROR_PREFIX}task-${e.taskId}@life-dashboard`, e);
  for (const e of tripEvents(trips)) wanted.set(`${MIRROR_PREFIX}trip-${e.tripId}@life-dashboard`, { ...e, title: `Trip: ${e.title}` });

  const mirror = loadMirror();
  const base = calUrl.endsWith('/') ? calUrl : calUrl + '/';
  for (const [uid, ev] of wanted) {
    const href = new URL(`${encodeURIComponent(uid)}.ics`, base).href;
    const { title, date, time, endDate, endTime, notes, every, unit } = ev;
    const hash = JSON.stringify([href, title, date, time, endDate, endTime, notes, every, unit]);
    const had = mirror[uid];
    if (had?.hash === hash) continue;
    try {
      if (had && had.href !== href) await dav(cfg, 'DELETE', had.href); // her default calendar changed
      const r = await dav(cfg, 'PUT', href, { body: buildIcs(ev, uid), contentType: 'text/calendar; charset=utf-8' });
      if (r.status >= 400) throw new Error(`status ${r.status}`);
      mirror[uid] = { href, hash };
    } catch (e) {
      problems.push(`${title}: ${(e as Error).message}`);
    }
  }
  for (const [uid, had] of Object.entries(mirror)) {
    if (wanted.has(uid)) continue;
    const r = await dav(cfg, 'DELETE', had.href).catch(() => null);
    if (r && (r.status < 400 || r.status === 404)) delete mirror[uid];
  }
  saveMirror(mirror);
  if (problems.length) throw new Error(`Couldn't send to Apple Calendar: ${problems.slice(0, 2).join('; ')}`);
}

/** Call once at startup: when a chore or trip changes, sends it to Apple Calendar within a few seconds. */
export function startAppleMirror() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let first = true;
  liveQuery(() => Promise.all([db.tasks.toArray(), db.trips.toArray()])).subscribe({
    next: () => {
      if (first) return void (first = false); // startup sync already covers it
      clearTimeout(timer);
      timer = setTimeout(() => loadApple() && syncApple().catch(() => {}), 4000);
    },
    error: () => {},
  });
}

export async function disconnectApple() {
  saveApple(null);
  saveMirror(null);
  await db.events.filter((e) => e.source === 'apple').delete();
}
