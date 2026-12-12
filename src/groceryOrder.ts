// When it's time to order groceries, and what to order, learned from her order history.
//
// Imported orders (Groceries → Import orders) and "Finish shopping" record the days each item was
// bought. From that:
//   - her big orders (days with many items) give her rhythm: every N days, usually on the same weekday
//   - each item's own gaps say when it runs out (milk weekly, paper towels monthly...)
//   - the reminder lists the items that will have run out by the next order, plus her staples
//   - fast-running items (produce, milk) can trigger a mid-week top-up reminder, like her history shows
import { db, type GroceryItem } from './db';
import { addDays, daysBetween, parse, today } from './dates';

const SHOP_KEY = 'shopDates';

/** Days she shopped or ordered (kept for history imported before per-item dates existed). */
export function shopDates(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(SHOP_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((d) => typeof d === 'string').sort() : [];
  } catch {
    return [];
  }
}

export function recordShopDates(dates: string[]) {
  const all = [...new Set([...shopDates(), ...dates])].sort().slice(-60);
  try {
    localStorage.setItem(SHOP_KEY, JSON.stringify(all));
  } catch {
    /* storage unavailable */
  }
}

export const todayShopped = () => recordShopDates([today()]);

export const mergeDates = (a: string[] | undefined, b: Iterable<string>) => [...new Set([...(a ?? []), ...b])].sort().slice(-40);

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : NaN;
};
const gaps = (dates: string[]) => dates.slice(1).map((d, i) => daysBetween(dates[i], d)).filter((g) => g > 0);

/** Big order days: days with at least half as many items as a typical order (skips small top-ups). */
export function mainOrderDays(items: GroceryItem[]): string[] {
  const size = new Map<string, number>();
  for (const i of items) for (const d of i.buyDates ?? []) size.set(d, (size.get(d) ?? 0) + 1);
  if (size.size < 2) return shopDates();
  const typical = median([...size.values()]);
  return [...size.entries()]
    .filter(([, n]) => n >= typical * 0.5)
    .map(([d]) => d)
    .sort();
}

/** Typical days between big orders: 3–21, 7 when there's no history. */
export function shoppingCadence(items: GroceryItem[] = []): number {
  const g = median(gaps(mainOrderDays(items).slice(-10)));
  return Number.isFinite(g) ? Math.min(21, Math.max(3, g)) : 7;
}

/** The weekday she usually places her big order (0 = Sunday), if she has one. */
export function usualOrderDay(items: GroceryItem[]): number | undefined {
  const days = mainOrderDays(items).slice(-12);
  if (days.length < 3) return undefined;
  const count = [0, 0, 0, 0, 0, 0, 0];
  for (const d of days) count[parse(d).getDay()]++;
  const top = count.indexOf(Math.max(...count));
  return count[top] / days.length >= 0.4 ? top : undefined;
}

/** When the next big order is due, or undefined without any history. */
export function nextOrderDate(items: GroceryItem[]): string | undefined {
  const last = [...mainOrderDays(items), ...items.map((i) => i.lastBought).filter((x): x is string => !!x)].sort().pop();
  if (!last) return undefined;
  const base = addDays(last, shoppingCadence(items));
  const dow = usualOrderDay(items);
  if (dow === undefined) return base;
  // Move to her usual order day if it's within two days.
  for (const n of [0, -1, 1, -2, 2]) {
    const d = addDays(base, n);
    if (parse(d).getDay() === dow) return d;
  }
  return base;
}

/** How many days an item usually lasts (needs 3+ purchases), or undefined. */
export function itemInterval(i: GroceryItem): number | undefined {
  const d = i.buyDates ?? [];
  if (d.length < 3) return undefined;
  const g = median(gaps(d.slice(-8)));
  return Number.isFinite(g) ? g : undefined;
}

/** The day an item is expected to run out. */
export function itemDue(i: GroceryItem): string | undefined {
  const n = itemInterval(i);
  const last = i.buyDates?.at(-1) ?? i.lastBought;
  return n && last ? addDays(last, n) : undefined;
}

/** She seems to have stopped buying it: more than three of its usual gaps since the last purchase. */
function dropped(i: GroceryItem, on: string): boolean {
  const n = itemInterval(i);
  const last = i.buyDates?.at(-1) ?? i.lastBought;
  return !!n && !!last && daysBetween(last, on) > 3 * n;
}

/**
 * What to order on `by`: items that will have run out by then (from their own rhythm), plus staples.
 * Without per-item history, falls back to staples plus what she buys most often.
 */
export function suggestedOrder(items: GroceryItem[], by = nextOrderDate(items) ?? today()): GroceryItem[] {
  const off = items.filter((i) => !i.onList);
  const staples = off.filter((i) => i.staple);
  const timed = off.filter((i) => itemInterval(i) !== undefined);
  if (timed.length) {
    const due = timed.filter((i) => !i.staple && itemDue(i)! <= addDays(by, 1) && !dropped(i, by)).sort((a, b) => b.timesBought - a.timesBought);
    return [...staples, ...due];
  }
  const frequent = off
    .filter((i) => !i.staple && i.timesBought >= 2)
    .sort((a, b) => b.timesBought - a.timesBought)
    .slice(0, Math.max(0, 15 - staples.length));
  return [...staples, ...frequent];
}

/**
 * Mid-week top-up: when 3+ fast-running items (usually lasting 5 days or less) run out at least
 * two days before the next big order. Returns the day and the items, or undefined.
 */
export function topUp(items: GroceryItem[]): { date: string; items: GroceryItem[] } | undefined {
  const next = nextOrderDate(items);
  if (!next) return undefined;
  const fast = items
    .filter((i) => !i.onList && (itemInterval(i) ?? 99) <= 5 && !dropped(i, today()))
    .map((i) => ({ i, due: itemDue(i)! < today() ? today() : itemDue(i)! }))
    .sort((a, b) => a.due.localeCompare(b.due));
  if (fast.length < 3) return undefined;
  const date = fast[2].due;
  if (date > addDays(next, -2)) return undefined;
  return { date, items: fast.filter((x) => x.due <= date).map((x) => x.i) };
}

/** Puts the suggested order (or the top-up items) on her list. Returns the names added. */
export async function addSuggestedOrder(kind: 'order' | 'topup' = 'order'): Promise<string[]> {
  const all = await db.grocery.toArray();
  const add = kind === 'topup' ? (topUp(all)?.items ?? []) : suggestedOrder(all, today() > (nextOrderDate(all) ?? today()) ? today() : nextOrderDate(all));
  await db.grocery.bulkUpdate(add.map((i) => ({ key: i.id!, changes: { onList: true, checked: false } })));
  return add.map((i) => i.name);
}

/** Records items as bought on `day`: takes them off the list and adds the purchase to their history.
 *  `storeOf` says which store each item was ordered from, so its store history stays right. */
export async function recordPurchases(ids: number[], day = today(), storeOf?: Map<number, string>) {
  if (!ids.length) return;
  await db.transaction('rw', db.grocery, async () => {
    for (const i of await db.grocery.bulkGet(ids)) {
      if (!i) continue;
      const s = storeOf?.get(i.id!);
      const stores = s ? { ...(i.stores ?? {}), [s]: (i.stores?.[s] ?? 0) + 1 } : i.stores;
      await db.grocery.update(i.id!, { onList: false, checked: false, timesBought: i.timesBought + 1, lastBought: day, buyDates: mergeDates(i.buyDates, [day]), stores });
    }
  });
  recordShopDates([day]);
}

// ---------- an online order in progress ----------
// Opening an item's page at the store doesn't mean she ordered it. The app only remembers which
// items she opened, then asks her to confirm what she actually ordered before touching her history.

export interface PendingOrder {
  started: string; // YYYY-MM-DD
  picked: number[]; // grocery item ids she chose to order this time
  opened: number[]; // of those, the ones she opened at the store
}
const PENDING_KEY = 'wfPendingOrder';

export function pendingOrder(): PendingOrder | null {
  try {
    const v = JSON.parse(localStorage.getItem(PENDING_KEY) ?? 'null');
    return v && Array.isArray(v.opened) && typeof v.started === 'string' ? { ...v, picked: Array.isArray(v.picked) ? v.picked : v.opened } : null;
  } catch {
    return null;
  }
}

export function setPendingOrder(p: PendingOrder | null) {
  try {
    if (p) localStorage.setItem(PENDING_KEY, JSON.stringify(p));
    else localStorage.removeItem(PENDING_KEY);
  } catch {
    /* storage unavailable */
  }
  window.dispatchEvent(new Event('wf-pending'));
}

export function markOpened(id: number) {
  const p = pendingOrder() ?? { started: today(), picked: [id], opened: [] };
  if (!p.opened.includes(id)) p.opened.push(id);
  setPendingOrder(p);
}

/** Saves which items she chose to order (keeps what she already opened among them). */
export function setPicked(ids: number[]) {
  const p = pendingOrder();
  setPendingOrder({ started: p?.started ?? today(), picked: ids, opened: (p?.opened ?? []).filter((id) => ids.includes(id)) });
}
