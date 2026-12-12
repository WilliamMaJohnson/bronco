// Imports grocery order history from a CSV export (Instacart, Walmart, Kroger, Amazon, a spreadsheet...).
// Column layouts differ by store, so we guess which column is which and let her adjust.
import { db } from './db';
import { mergeDates, recordShopDates } from './groceryOrder';
import { validAsin } from './wholeFoods';
import { detectStore, storeIdFor } from './stores';
import { fmt, today } from './dates';
import { guessCategory, GROCERY_CATEGORIES } from './sections/Groceries';

/** RFC 4180-ish CSV parser: quoted fields, escaped quotes, commas/newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  text = text.replace(/^\uFEFF/, ''); // Excel BOM
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',' || ch === ';' || ch === '\t') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      if (row.some((f) => f.trim())) rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim())) rows.push(row);
  return rows.map((r) => r.map((f) => f.trim()));
}

export interface ColumnMap {
  name: number;
  date: number; // -1 = none
  category: number; // -1 = none
  asin: number; // -1 = none. The store's product ID (Amazon's ASIN, Walmart/Target item number...)
  store: number; // -1 = none. A column naming the store on each row (Instacart and card exports)
}

export function guessColumns(header: string[]): ColumnMap {
  const find = (re: RegExp, avoid?: RegExp) => header.findIndex((h) => re.test(h) && !(avoid && avoid.test(h)));
  let name = find(/item|product|description|title|name/i, /store|retailer|shopper|customer|category|id$/i);
  if (name < 0) name = 0;
  return {
    name,
    date: find(/date|ordered|purchased|delivered|time/i),
    category: find(/category|department|aisle/i),
    asin: find(/^asin$|\basin\b|product[ _]?id|item[ _]?(?:id|number)|\btcin\b|\bsku\b|\bupc\b/i),
    store: find(/store|retailer|merchant|seller|vendor|shop\b/i, /store[ _]?(?:id|number|#)|address|city/i),
  };
}

/** The store a file is from, guessed from its name, its column names and its first rows. */
export function guessStore(fileName: string, rows: string[][]): string | undefined {
  return detectStore(fileName) ?? detectStore(rows.slice(0, 30).map((r) => r.join(' ')).join(' '));
}

function toDate(s: string): string | undefined {
  if (!s) return undefined;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const d = new Date(s);
  return isNaN(d.getTime()) ? undefined : fmt(d);
}

const tidy = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 80);
const matchCategory = (s: string) => GROCERY_CATEGORIES.find((c) => c.toLowerCase().startsWith(s.toLowerCase().slice(0, 4)));

export interface ImportResult {
  purchases: number;
  items: number;
  newItems: number;
  frequent: string[]; // bought 3+ times and not yet a staple
  linked: number; // items now linked to their product at the store
  stores: string[]; // store ids found in this import
}

const productId = (raw: string, store: string) => {
  const id = raw.trim();
  if (store === 'wholefoods' || store === 'amazonfresh') return validAsin(id) ? id.toUpperCase() : undefined;
  return /^[\w-]{3,30}$/.test(id) ? id : undefined;
};

/** `fileStore`: the store the whole file is from (a Store column on a row wins over it). */
export async function importOrders(rows: string[][], map: ColumnMap, hasHeader: boolean, fileStore?: string): Promise<ImportResult> {
  const data = hasHeader ? rows.slice(1) : rows;
  const rowStore = (r: string[]) => (map.store >= 0 && r[map.store] ? storeIdFor(r[map.store]) : undefined) ?? fileStore;
  // Count each item once per order date (several rows of the same item on one day = one purchase).
  const orderDates = new Set<string>();
  // A file with product IDs but no dates is a product list, not orders: link items, don't count purchases.
  if (map.date < 0 && map.asin >= 0) return linkProducts(data, map, rowStore);
  type Tally = { name: string; dates: Set<string>; last?: string; category?: string; rows: number; at: Map<string, Set<string>>; ids: Record<string, string> };
  const tally = new Map<string, Tally>();
  const seenStores = new Set<string>();
  for (const r of data) {
    const name = tidy(r[map.name] ?? '');
    if (!name || /^(total|subtotal|tax|tip|delivery|service fee|bag fee)/i.test(name)) continue;
    const key = name.toLowerCase();
    const date = map.date >= 0 ? toDate(r[map.date] ?? '') : undefined;
    const t: Tally = tally.get(key) ?? { name, dates: new Set<string>(), rows: 0, at: new Map(), ids: {} };
    t.rows++;
    if (date) {
      orderDates.add(date);
      t.dates.add(date);
      if (!t.last || date > t.last) t.last = date;
    }
    const store = rowStore(r);
    if (store) {
      seenStores.add(store);
      // one purchase per store per day (rows without dates count one each)
      const at = t.at.get(store) ?? new Set<string>();
      at.add(date ?? `row${t.rows}`);
      t.at.set(store, at);
      const id = map.asin >= 0 ? productId(r[map.asin] ?? '', store) : undefined;
      if (id) t.ids[store] = id;
    }
    if (map.category >= 0 && r[map.category]) t.category = matchCategory(r[map.category]) ?? t.category;
    tally.set(key, t);
  }

  let newItems = 0;
  let purchases = 0;
  await db.transaction('rw', db.grocery, async () => {
    const existing = await db.grocery.toArray();
    const byName = new Map(existing.map((g) => [g.name.toLowerCase(), g]));
    for (const [key, t] of tally) {
      const count = t.dates.size || t.rows;
      purchases += count;
      const g = byName.get(key);
      const stores = { ...(g?.stores ?? {}) };
      for (const [s, d] of t.at) stores[s] = (stores[s] ?? 0) + d.size;
      const storeIds = { ...(g?.storeIds ?? {}), ...t.ids };
      const wfmAsin = t.ids.wholefoods;
      if (g) {
        await db.grocery.update(g.id!, {
          timesBought: g.timesBought + count,
          lastBought: [g.lastBought, t.last].filter(Boolean).sort().pop(),
          buyDates: mergeDates(g.buyDates, t.dates),
          stores,
          storeIds,
          ...(wfmAsin ? { wfmAsin } : {}),
        });
      } else {
        newItems++;
        await db.grocery.add({
          name: t.name,
          category: t.category ?? guessCategory(t.name),
          onList: false,
          checked: false,
          staple: false,
          timesBought: count,
          lastBought: t.last ?? today(),
          buyDates: mergeDates(undefined, t.dates),
          stores,
          storeIds,
          wfmAsin,
        });
      }
    }
  });

  recordShopDates([...orderDates]);
  const all = await db.grocery.toArray();
  const frequent = all
    .filter((g) => !g.staple && g.timesBought >= 3)
    .sort((a, b) => b.timesBought - a.timesBought)
    .slice(0, 15)
    .map((g) => g.name);
  return { purchases, items: tally.size, newItems, frequent, linked: [...tally.values()].filter((t) => Object.keys(t.ids).length).length, stores: [...seenStores] };
}

/** Links her items to a store's products from a list of item names and product IDs. */
async function linkProducts(data: string[][], map: ColumnMap, rowStore: (r: string[]) => string | undefined): Promise<ImportResult> {
  let linked = 0;
  let newItems = 0;
  const seen = new Set<string>();
  await db.transaction('rw', db.grocery, async () => {
    const byName = new Map((await db.grocery.toArray()).map((g) => [g.name.toLowerCase(), g]));
    for (const r of data) {
      const name = tidy(r[map.name] ?? '');
      const store = rowStore(r) ?? 'wholefoods';
      const id = productId(r[map.asin] ?? '', store);
      if (!name || !id) continue;
      seen.add(store);
      const extra = store === 'wholefoods' ? { wfmAsin: id } : {};
      const g = byName.get(name.toLowerCase());
      if (g) await db.grocery.update(g.id!, { storeIds: { ...(g.storeIds ?? {}), [store]: id }, ...extra });
      else {
        newItems++;
        const category = (map.category >= 0 && r[map.category] ? matchCategory(r[map.category]) : undefined) ?? guessCategory(name);
        const item = { name, category, onList: false, checked: false, staple: false, timesBought: 0, storeIds: { [store]: id }, store, ...extra };
        byName.set(name.toLowerCase(), { ...item, id: await db.grocery.add(item) });
      }
      linked++;
    }
  });
  return { purchases: 0, items: linked, newItems, frequent: [], linked, stores: [...seen] };
}
