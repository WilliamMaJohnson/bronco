import type { CalEvent, Unit } from './db';

export function fmt(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

export function parse(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export const today = () => fmt(new Date());

export function addDays(s: string, n: number): string {
  const d = parse(s);
  d.setDate(d.getDate() + n);
  return fmt(d);
}

export function addInterval(s: string, n: number, unit: Unit): string {
  const d = parse(s);
  if (unit === 'day') d.setDate(d.getDate() + n);
  if (unit === 'week') d.setDate(d.getDate() + 7 * n);
  if (unit === 'month') d.setMonth(d.getMonth() + n);
  if (unit === 'year') d.setFullYear(d.getFullYear() + n);
  return fmt(d);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((parse(b).getTime() - parse(a).getTime()) / 86400000);
}

export function occursOn(ev: CalEvent, day: string): boolean {
  if (day < ev.date) return false;
  if (day === ev.date) return true;
  if (ev.endDate && ev.repeat === "none") return day <= ev.endDate;
  const a = parse(ev.date);
  const b = parse(day);
  if (ev.every && ev.unit) {
    if (ev.unit === 'day' || ev.unit === 'week') return daysBetween(ev.date, day) % (ev.every * (ev.unit === 'week' ? 7 : 1)) === 0;
    const months = (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth();
    return a.getDate() === b.getDate() && months % (ev.every * (ev.unit === 'year' ? 12 : 1)) === 0;
  }
  switch (ev.repeat) {
    case 'daily':
      return true;
    case 'weekly':
      return daysBetween(ev.date, day) % 7 === 0;
    case 'monthly':
      return a.getDate() === b.getDate();
    case 'yearly':
      return a.getDate() === b.getDate() && a.getMonth() === b.getMonth();
    default:
      return false;
  }
}

export function eventsOn(events: CalEvent[], day: string): CalEvent[] {
  return events
    .filter((e) => occursOn(e, day))
    .sort((x, y) => (x.time ?? '99').localeCompare(y.time ?? '99'));
}

export function pretty(s: string, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }) {
  return parse(s).toLocaleDateString(undefined, opts);
}

export function prettyTime(t?: string) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  const d = new Date();
  d.setHours(h, m);
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export function relDays(n: number): string {
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  return n > 0 ? `in ${n} days` : `${-n} days ago`;
}
