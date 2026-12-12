// The grocery stores she orders from. Each imported order history (CSV) is tagged with its store, so
// every item remembers where she buys it, and "Order" opens it at that store's website.
// No store lets outside apps fill a cart, so each link opens the product (when the export had its
// product ID) or a search for it, and she taps "Add to cart" there.
import type { GroceryItem } from './db';
import { validAsin, wfmLink, WFM_STORE, AMAZON_CART } from './wholeFoods';

export interface Store {
  id: string;
  name: string;
  home: string; // where she signs in and sets her delivery address
  cart?: string;
  search: (q: string) => string;
  product?: (id: string) => string | undefined;
  detect?: RegExp; // matches file names, column values and seller names for this store
  via?: string; // shown when the store's online ordering runs through another site
}

const q = encodeURIComponent;
const instacart = (slug: string) => (s: string) => `https://www.instacart.com/store/${slug}/s?k=${q(s)}`;
const digits = (id: string) => (/^\d{5,15}$/.test(id) ? id : undefined);

export const STORES: Store[] = [
  {
    id: 'wholefoods',
    name: 'Whole Foods',
    home: WFM_STORE,
    cart: AMAZON_CART,
    search: (s) => wfmLink({ name: s }),
    product: (id) => (validAsin(id) ? wfmLink({ name: '', wfmAsin: id.toUpperCase() }) : undefined),
    detect: /whole\s*foods|wfm\b/i,
    via: 'Amazon',
  },
  {
    id: 'amazonfresh',
    name: 'Amazon Fresh',
    home: 'https://www.amazon.com/alm/storefront?almBrandId=QW1hem9uIEZyZXNo',
    cart: AMAZON_CART,
    search: (s) => `https://www.amazon.com/s?k=${q(s)}&i=amazonfresh`,
    product: (id) => (validAsin(id) ? `https://www.amazon.com/dp/${id.toUpperCase()}` : undefined),
    detect: /amazon\s*fresh/i,
  },
  {
    id: 'walmart',
    name: 'Walmart',
    home: 'https://www.walmart.com/cp/grocery/976759',
    cart: 'https://www.walmart.com/cart',
    search: (s) => `https://www.walmart.com/search?q=${q(s)}`,
    product: (id) => digits(id) && `https://www.walmart.com/ip/${id}`,
    detect: /wal-?mart/i,
  },
  {
    id: 'target',
    name: 'Target',
    home: 'https://www.target.com/c/grocery/-/N-5xt1a',
    cart: 'https://www.target.com/cart',
    search: (s) => `https://www.target.com/s?searchTerm=${q(s)}`,
    product: (id) => digits(id) && `https://www.target.com/p/-/A-${id}`,
    detect: /\btarget\b/i,
  },
  {
    id: 'kroger',
    name: 'Kroger',
    home: 'https://www.kroger.com/',
    cart: 'https://www.kroger.com/cart',
    search: (s) => `https://www.kroger.com/search?query=${q(s)}`,
    detect: /kroger/i,
  },
  { id: 'costco', name: 'Costco', home: 'https://www.costco.com/grocery-household.html', search: (s) => `https://www.costco.com/s?keyword=${q(s)}`, detect: /costco/i },
  { id: 'sams', name: 'Sam’s Club', home: 'https://www.samsclub.com/', cart: 'https://www.samsclub.com/cart', search: (s) => `https://www.samsclub.com/s/${q(s)}`, detect: /sam'?s\s*club/i },
  { id: 'heb', name: 'H-E-B', home: 'https://www.heb.com/', search: (s) => `https://www.heb.com/search/?q=${q(s)}`, detect: /\bh-?e-?b\b/i },
  { id: 'safeway', name: 'Safeway', home: 'https://www.safeway.com/', search: (s) => `https://www.safeway.com/shop/search-results.html?q=${q(s)}`, detect: /safeway/i },
  { id: 'meijer', name: 'Meijer', home: 'https://www.meijer.com/', search: (s) => `https://www.meijer.com/shopping/search.html?text=${q(s)}`, detect: /meijer/i },
  { id: 'publix', name: 'Publix', home: 'https://www.instacart.com/store/publix', search: instacart('publix'), detect: /publix/i, via: 'Instacart' },
  { id: 'aldi', name: 'Aldi', home: 'https://www.instacart.com/store/aldi', search: instacart('aldi'), detect: /\baldi\b/i, via: 'Instacart' },
  { id: 'sprouts', name: 'Sprouts', home: 'https://www.instacart.com/store/sprouts', search: instacart('sprouts'), detect: /sprouts/i, via: 'Instacart' },
  { id: 'wegmans', name: 'Wegmans', home: 'https://www.instacart.com/store/wegmans', search: instacart('wegmans'), detect: /wegmans/i, via: 'Instacart' },
  {
    id: 'instacart',
    name: 'Instacart',
    home: 'https://www.instacart.com/store',
    search: (s) => `https://www.instacart.com/store/s?k=${q(s)}`,
    detect: /instacart/i,
  },
];

// ---------- stores she named herself ("Other store…") ----------

const CUSTOM_KEY = 'groceryStores';
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function customNames(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

/** Finds a known store from any text (a file name, a "Store" column value), or undefined. */
export function detectStore(text: string): string | undefined {
  const t = text.replace(/[_.+]+/g, ' '); // "whole_foods_orders.csv"
  return STORES.find((s) => s.detect?.test(t))?.id;
}

/** The id for a store name she typed or a file listed: a known store, or a new one of her own. */
export function storeIdFor(name: string): string | undefined {
  const n = name.trim();
  if (!n) return undefined;
  const known = detectStore(n) ?? STORES.find((s) => s.name.toLowerCase() === n.toLowerCase())?.id;
  if (known) return known;
  const id = `custom-${slug(n)}`;
  const names = customNames();
  if (!names[id]) {
    names[id] = n.slice(0, 40);
    try {
      localStorage.setItem(CUSTOM_KEY, JSON.stringify(names));
    } catch {
      /* storage unavailable */
    }
  }
  return id;
}

/** A store she added herself searches for its items on Instacart, which carries most grocers. */
export function getStore(id: string): Store {
  const known = STORES.find((s) => s.id === id);
  if (known) return known;
  const name = customNames()[id] ?? id.replace(/^custom-/, '').replace(/-/g, ' ');
  const sl = id.replace(/^custom-/, '');
  return { id, name, home: `https://www.instacart.com/store/${sl}`, search: instacart(sl), via: 'Instacart' };
}

export const storeName = (id: string) => getStore(id).name;

/** Every store she has history with, most-used first (Whole Foods when there's no history yet). */
export function herStores(items: GroceryItem[]): string[] {
  const total = new Map<string, number>();
  for (const i of items) for (const [s, n] of Object.entries(i.stores ?? {})) total.set(s, (total.get(s) ?? 0) + n);
  const list = [...total.entries()].sort((a, b) => b[1] - a[1]).map(([s]) => s);
  return list.length ? list : ['wholefoods'];
}

/** Where she orders this item: her pick, else where she bought it most, else her main store. */
export function itemStore(i: GroceryItem, all: GroceryItem[]): string {
  if (i.store) return i.store;
  const best = Object.entries(i.stores ?? {}).sort((a, b) => b[1] - a[1])[0];
  if (best) return best[0];
  if (i.wfmAsin) return 'wholefoods';
  return herStores(all)[0];
}

/** The item's page at that store when its product ID is known, otherwise a search there. */
export function itemLink(i: GroceryItem, storeId: string): { url: string; exact: boolean } {
  const s = getStore(storeId);
  const id = i.storeIds?.[storeId] ?? (storeId === 'wholefoods' ? i.wfmAsin : undefined);
  const exact = id ? s.product?.(id) : undefined;
  return exact ? { url: exact, exact: true } : { url: s.search(i.name), exact: false };
}

/** "Whole Foods", "Whole Foods and Walmart", "Whole Foods, Walmart and Target". */
export function storeList(ids: string[]): string {
  const names = [...new Set(ids)].map(storeName);
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}
