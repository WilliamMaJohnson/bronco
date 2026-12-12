// Links into Whole Foods on Amazon. Amazon doesn't let outside apps add Whole Foods items to a cart
// (tested: its cart-add link leaves the cart empty), so the app opens each product's own Whole Foods
// page, where she taps "Add to Cart".
import type { GroceryItem } from './db';

const WFM = 'almBrandId=VUZHIFdob2xlIEZvb2Rz'; // Amazon's id for the Whole Foods Market store

export const validAsin = (s: unknown): s is string => typeof s === 'string' && /^[A-Z0-9]{10}$/.test(s.trim().toUpperCase());

/** The product's Whole Foods page when we know its Amazon ID, otherwise a Whole Foods search. */
export function wfmLink(item: Pick<GroceryItem, 'name' | 'wfmAsin'>): string {
  if (item.wfmAsin) return `https://www.amazon.com/dp/${item.wfmAsin}?${WFM}&fpw=alm`;
  return `https://www.amazon.com/s?k=${encodeURIComponent(item.name)}&i=wholefoods`;
}

export const WFM_STORE = `https://www.amazon.com/alm/storefront?${WFM}`;
export const AMAZON_CART = 'https://www.amazon.com/gp/cart/view.html';
