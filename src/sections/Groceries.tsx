import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type GroceryItem } from '../db';
import { pretty, today } from '../dates';
import { Badge, Check, Empty, Header, Icon, Ring, Sheet } from '../ui';
import { addSuggestedOrder, markOpened, pendingOrder, recordPurchases, setPendingOrder, setPicked } from '../groceryOrder';
import { getStore, herStores, itemLink, itemStore, STORES, storeIdFor, storeList, storeName } from '../stores';
import { guessColumns, guessStore, importOrders, parseCsv, type ColumnMap, type ImportResult } from '../csvImport';

const CAT_COLORS = ['travel', 'home', 'groceries', 'wardrobe', 'calendar', 'today'];

export const GROCERY_CATEGORIES = ['Produce', 'Dairy & Eggs', 'Meat & Seafood', 'Bakery', 'Pantry', 'Frozen', 'Drinks', 'Household', 'Personal care', 'Other'];

const KEYWORDS: Record<string, string[]> = {
  Produce: ['apple', 'banana', 'lettuce', 'spinach', 'tomato', 'onion', 'garlic', 'potato', 'carrot', 'pepper', 'lemon', 'lime', 'avocado', 'berr', 'grape', 'orange', 'broccoli', 'cucumber', 'herb', 'cilantro', 'fruit', 'salad', 'kale', 'celery', 'mushroom', 'zucchini'],
  'Dairy & Eggs': ['milk', 'cheese', 'yogurt', 'butter', 'egg', 'cream'],
  'Meat & Seafood': ['chicken', 'beef', 'pork', 'turkey', 'salmon', 'fish', 'shrimp', 'bacon', 'sausage', 'steak', 'ground'],
  Bakery: ['bread', 'bagel', 'tortilla', 'bun', 'roll', 'muffin'],
  Pantry: ['rice', 'pasta', 'flour', 'sugar', 'oil', 'cereal', 'oat', 'bean', 'sauce', 'spice', 'salt', 'peanut', 'coffee', 'tea', 'soup', 'chips', 'snack', 'honey', 'vinegar', 'can'],
  Frozen: ['frozen', 'ice cream', 'pizza'],
  Drinks: ['water', 'juice', 'soda', 'wine', 'beer', 'sparkling'],
  Household: ['paper towel', 'toilet paper', 'detergent', 'soap', 'trash bag', 'foil', 'sponge', 'cleaner', 'dish'],
  'Personal care': ['shampoo', 'toothpaste', 'deodorant', 'conditioner', 'lotion', 'razor', 'floss'],
};

/** Puts an item on the list. "eggs" uses the eggs she usually buys ("Organic Large Brown Eggs, 12 ct")
 *  when her history has a clear match, so it keeps its store, product link and buying history.
 *  Returns the name of the item that was added. */
export async function addGrocery(raw: string): Promise<string | undefined> {
  const name = raw.trim();
  if (!name) return;
  const all = await db.grocery.toArray();
  const existing = all.find((i) => i.name.toLowerCase() === name.toLowerCase()) ?? usualItem(all, name);
  if (existing) {
    await db.grocery.update(existing.id!, { onList: true, checked: false });
    return existing.name;
  }
  await db.grocery.add({ name, category: guessCategory(name), onList: true, checked: false, staple: false, timesBought: 0 });
  return name;
}

/** Her most-bought item whose name contains every word she typed (plural or singular). */
function usualItem(all: GroceryItem[], typed: string): GroceryItem | undefined {
  const words = typed
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1)
    .map((w) => w.replace(/(es|s)$/, ''));
  if (!words.length) return undefined;
  const has = (name: string, w: string) => new RegExp(`\\b${w}(e?s)?\\b`, 'i').test(name);
  return all
    .filter((i) => i.timesBought > 0 && words.every((w) => has(i.name, w)))
    .sort((a, b) => b.timesBought - a.timesBought)[0];
}

export function guessCategory(name: string): string {
  const n = name.toLowerCase();
  for (const [cat, words] of Object.entries(KEYWORDS)) if (words.some((w) => n.includes(w))) return cat;
  return 'Other';
}

export default function Groceries() {
  const items = useLiveQuery(() => db.grocery.toArray(), []) ?? [];
  const [text, setText] = useState('');
  const [importing, setImporting] = useState(false);
  // Shown after a "Time for a grocery order" notification adds her usual items.
  const [suggestNote, setSuggestNote] = useState('');
  const [ordering, setOrdering] = useState<false | 'shop' | 'confirm'>(false);
  useEffect(() => {
    const read = () => {
      try {
        const n = sessionStorage.getItem('suggestNote');
        if (n) {
          setSuggestNote(n);
          sessionStorage.removeItem('suggestNote');
        }
      } catch {
        /* ignore */
      }
    };
    const openOrder = () => {
      try {
        if (sessionStorage.getItem('openWfOrder')) {
          sessionStorage.removeItem('openWfOrder');
          setOrdering('shop');
        }
      } catch {
        /* ignore */
      }
    };
    read();
    openOrder();
    window.addEventListener('suggest-note', read);
    window.addEventListener('suggest-note', openOrder);
    return () => {
      window.removeEventListener('suggest-note', read);
      window.removeEventListener('suggest-note', openOrder);
    };
  }, []);
  const onList = items.filter((i) => i.onList);
  const checked = onList.filter((i) => i.checked);
  const staples = items.filter((i) => i.staple);
  const buyAgain = items
    .filter((i) => !i.onList && i.timesBought > 0)
    .sort((a, b) => b.timesBought - a.timesBought)
    .slice(0, 15);

  const add = addGrocery;
  const storeOf = (i: GroceryItem) => itemStore(i, items);
  const manyStores = herStores(items).length > 1;
  const tickStores = [...new Set(checked.map(storeOf))];
  const listStores = [...new Set(onList.map(storeOf))];
  const orderLabel = checked.length
    ? `Order ${checked.length} ticked from ${tickStores.length === 1 ? storeName(tickStores[0]) : `${tickStores.length} stores`}`
    : listStores.length === 1
      ? `Order from ${storeName(listStores[0])}`
      : 'Order groceries online';

  // In-store shopping: ticking an item means she has it in hand, so "Done shopping" records them as bought.
  const finishTrip = () => recordPurchases(checked.map((i) => i.id!));

  const addStaples = () =>
    db.grocery.bulkUpdate(staples.filter((s) => !s.onList).map((s) => ({ key: s.id!, changes: { onList: true, checked: false } })));

  const grouped = GROCERY_CATEGORIES.map((c) => [c, onList.filter((i) => i.category === c)] as const).filter(([, l]) => l.length);

  return (
    <>
      <Header
        title="Groceries"
        sub={`${onList.length} item${onList.length === 1 ? '' : 's'} on your list`}
        action={
          <button className="btn" onClick={() => setImporting(true)}>
            Import orders
          </button>
        }
      />
      {suggestNote && (
        <p className="note" role="status">
          {suggestNote}
        </p>
      )}
      {importing && <ImportSheet onClose={() => setImporting(false)} />}
      {ordering && <StoreOrder confirmFirst={ordering === 'confirm'} onClose={() => setOrdering(false)} />}
      {!ordering && <PendingOrderBanner onReview={() => setOrdering('confirm')} />}
      {onList.length > 0 && (
        <section className="card sec-groceries">
          <div className="summary">
            <Ring value={checked.length} total={onList.length} />
            <div>
              <b className="block">
                {onList.length} item{onList.length === 1 ? '' : 's'} on your list
              </b>
              <small className="muted">
                {checked.length
                  ? `${checked.length} ticked. Tap “${orderLabel}”, or “Done shopping” if you bought them in the store.`
                  : `Tick items to order them from ${storeList(listStores)}, or to check them off in the store.`}
              </small>
            </div>
          </div>
          <div className="cat-grid">
            {grouped.slice(0, 4).map(([cat, list], i) => (
              <div key={cat} className={`sec-${CAT_COLORS[i % CAT_COLORS.length]}`}>
                <Badge sec={CAT_COLORS[i % CAT_COLORS.length]} icon="groceries" size={16} />
                <span>
                  <small>{cat}</small>
                  <b>{list.filter((x) => !x.checked).length}</b>
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
      <form
        className="add-bar"
        onSubmit={(e) => {
          e.preventDefault();
          add(text);
          setText('');
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Add an item…" enterKeyHint="done" />
        <button className="btn primary round" aria-label="Add item">
          <Icon name="plus" />
        </button>
      </form>

      <div className="toolbar">
        {onList.length > 0 && (
          <button
            className="chip accent"
            onClick={() => {
              // Items she ticked on the list are the order: go straight to opening them at their stores.
              // With nothing ticked, it resumes an order she paused, or asks what to order.
              if (checked.length) setPicked(checked.map((i) => i.id!));
              setOrdering('shop');
            }}
          >
            {orderLabel}
          </button>
        )}
        {staples.some((s) => !s.onList) && (
          <button className="chip" onClick={addStaples}>
            + Add weekly staples ({staples.filter((s) => !s.onList).length})
          </button>
        )}
        {checked.length > 0 && (
          <button className="chip accent" onClick={finishTrip}>
            Done shopping · bought {checked.length}
          </button>
        )}
        {checked.length > 0 && (
          <button className="chip" onClick={() => db.grocery.bulkUpdate(checked.map((i) => ({ key: i.id!, changes: { onList: false, checked: false } })))}>
            Remove ticked ({checked.length})
          </button>
        )}
        {onList.length > 0 && (
          <button
            className="chip"
            onClick={() => {
              if (!confirm(`Take all ${onList.length} items off your list? Your order history stays as it is.`)) return;
              db.grocery.bulkUpdate(onList.map((i) => ({ key: i.id!, changes: { onList: false, checked: false } })));
              setPendingOrder(null);
            }}
          >
            Clear list
          </button>
        )}
      </div>

      {onList.length === 0 && (
        <Empty>
          Your list is empty. Star items to make them weekly staples you can add in one tap
          {items.length === 0 ? ', or import past orders to get suggestions.' : '.'}
          {buyAgain.length > 0 && (
            <>
              {' '}
              <button className="link small" onClick={async () => setSuggestNote(((n) => (n.length ? `Added from your order history: ${n.join(', ')}` : 'Nothing is due yet based on your history.'))(await addSuggestedOrder()))}>
                Fill it from your order history
              </button>
            </>
          )}
        </Empty>
      )}
      {grouped.map(([cat, list]) => (
        <section key={cat}>
          <h3 className="section-label">{cat}</h3>
          <ul className="list card">
            {list
              .sort((a, b) => Number(a.checked) - Number(b.checked) || a.name.localeCompare(b.name))
              .map((i) => (
                <GroceryRow key={i.id} i={i} store={manyStores ? storeName(storeOf(i)) : undefined} />
              ))}
          </ul>
        </section>
      ))}

      {buyAgain.length > 0 && (
        <>
          <h3 className="section-label">Buy again</h3>
          <div className="chips">
            {buyAgain.map((i) => (
              <button key={i.id} className="chip" onClick={() => add(i.name)}>
                + {i.name}
              </button>
            ))}
          </div>
        </>
      )}
    </>
  );
}

function GroceryRow({ i, store }: { i: GroceryItem; store?: string }) {
  return (
    <li className={`row ${i.checked ? 'done' : ''}`}>
      <Check done={i.checked} onToggle={() => db.grocery.update(i.id!, { checked: !i.checked })} label={`Check off ${i.name}`} />
      <span className="grow">
        {i.name}
        {store && <small className="muted block">{store}</small>}
      </span>
      <select
        className="mini-select"
        value={i.category}
        aria-label="Category"
        onChange={(e) => db.grocery.update(i.id!, { category: e.target.value })}
      >
        {GROCERY_CATEGORIES.map((c) => (
          <option key={c}>{c}</option>
        ))}
      </select>
      <button
        className={`icon-btn ${i.staple ? 'starred' : 'faint'}`}
        onClick={() => db.grocery.update(i.id!, { staple: !i.staple })}
        aria-label={i.staple ? 'Remove from weekly staples' : 'Make weekly staple'}
      >
        <Icon name="star" size={18} filled={i.staple} />
      </button>
      <button className="icon-btn faint" onClick={() => db.grocery.update(i.id!, { onList: false, checked: false })} aria-label={`Remove ${i.name}`}>
        <Icon name="x" size={18} />
      </button>
    </li>
  );
}

function ImportSheet({ onClose }: { onClose: () => void }) {
  const [rows, setRows] = useState<string[][] | null>(null);
  const [fileName, setFileName] = useState('');
  const [hasHeader, setHasHeader] = useState(true);
  const [map, setMap] = useState<ColumnMap>({ name: 0, date: -1, category: -1, asin: -1, store: -1 });
  const [store, setStore] = useState(''); // a store id, 'other', or '' (not chosen)
  const [otherStore, setOtherStore] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [staplesDone, setStaplesDone] = useState(false);
  const [listed, setListed] = useState<string[] | null>(null);

  const load = async (f: File | undefined) => {
    if (!f) return;
    setErr('');
    try {
      const parsed = parseCsv(await f.text());
      if (parsed.length < 1 || Math.max(...parsed.map((r) => r.length)) < 1) throw new Error('That file looks empty.');
      const guess = guessColumns(parsed[0]);
      // Treat the first row as headers if it names an item/product/date column.
      const header = parsed[0].some((h) => /item|product|description|name|date|quantity|qty|category|department|asin/i.test(h));
      setHasHeader(header);
      setMap(header ? guess : { name: 0, date: -1, category: -1, asin: -1, store: -1 });
      setStore(guessStore(f.name, parsed) ?? '');
      setRows(parsed);
      setFileName(f.name);
    } catch (e) {
      setErr((e as Error).message || "Couldn't read that file. Make sure it's a .csv.");
    }
  };

  const cols = rows ? Math.max(...rows.slice(0, 20).map((r) => r.length)) : 0;
  const label = (i: number) => (hasHeader && rows?.[0][i] ? rows[0][i] : `Column ${i + 1}`);
  const sample = rows ? [...new Set((hasHeader ? rows.slice(1) : rows).slice(0, 12).map((r) => r[map.name]).filter(Boolean))].slice(0, 4) : [];

  const colSelect = (key: keyof ColumnMap, optional: boolean) => (
    <select value={map[key]} onChange={(e) => setMap({ ...map, [key]: Number(e.target.value) })}>
      {optional && <option value={-1}>None</option>}
      {Array.from({ length: cols }, (_, i) => (
        <option key={i} value={i}>
          {label(i)}
        </option>
      ))}
    </select>
  );

  return (
    <Sheet title="Import past grocery orders" onClose={onClose}>
      {!rows && (
        <div className="form">
          <p className="muted small">
            Upload a CSV of your past orders from any grocery store (Whole Foods, Walmart, Target, Kroger, Instacart…) or a spreadsheet. Each row should include the item
            name; the order date is optional. Import one file per store. Your items then remember where you buy them, and “Order” opens each one at that store.
          </p>
          <label className="btn primary wide file-btn">
            Choose CSV file
            <input type="file" accept=".csv,text/csv,text/plain" hidden onChange={(e) => load(e.target.files?.[0])} />
          </label>
          {err && <p className="error">{err}</p>}
        </div>
      )}

      {rows && !result && (
        <form
          className="form"
          onSubmit={async (e) => {
            e.preventDefault();
            const fileStore = store === 'other' ? storeIdFor(otherStore) : store || undefined;
            if (!fileStore && map.store < 0) {
              setErr('Pick which store these orders are from.');
              return;
            }
            setErr('');
            setBusy(true);
            try {
              setResult(await importOrders(rows, map, hasHeader, fileStore));
            } catch (er) {
              setErr((er as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <p className="muted small">
            <b>{fileName}</b> · {hasHeader ? rows.length - 1 : rows.length} rows. Check that the columns are right:
          </p>
          <label>
            Store these orders are from
            <select value={store} onChange={(e) => setStore(e.target.value)}>
              <option value="">{map.store >= 0 ? 'Use the Store column' : 'Choose a store…'}</option>
              {STORES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
              <option value="other">Other store…</option>
            </select>
          </label>
          {store === 'other' && (
            <label>
              Store name
              <input value={otherStore} onChange={(e) => setOtherStore(e.target.value)} placeholder="e.g. Fresh Market" />
            </label>
          )}
          <label>
            Item name {colSelect('name', false)}
          </label>
          <div className="two">
            <label>
              Order date {colSelect('date', true)}
            </label>
            <label>
              Category {colSelect('category', true)}
            </label>
          </div>
          <div className="two">
            <label>
              Product ID {colSelect('asin', true)}
            </label>
            <label>
              Store column {colSelect('store', true)}
            </label>
          </div>
          {map.date < 0 && map.asin >= 0 && <p className="muted small">No date column, so this links items to their products at the store without counting them as purchases.</p>}
          <label className="inline-check">
            <input type="checkbox" checked={hasHeader} onChange={(e) => setHasHeader(e.target.checked)} /> First row is column names
          </label>
          {sample.length > 0 && (
            <p className="note-box">
              Items look like: <b>{sample.join(' · ')}</b>
            </p>
          )}
          {err && <p className="error">{err}</p>}
          <div className="actions">
            <button type="button" className="btn" onClick={() => setRows(null)}>
              Back
            </button>
            <button className="btn primary" disabled={busy}>
              {busy ? 'Importing…' : 'Import'}
            </button>
          </div>
        </form>
      )}

      {result && (
        <div className="form">
          {result.purchases > 0 ? (
            <p>
              Imported <b>{result.purchases}</b> purchases of <b>{result.items}</b> items{result.newItems ? ` (${result.newItems} new)` : ''}
              {result.stores.length > 0 && ` from ${storeList(result.stores)}`}. They now show under “Buy again”, and “Order” opens them there.
              {result.linked > 0 && ` ${result.linked} are linked to their exact products.`}
            </p>
          ) : (
            <p>
              Linked <b>{result.linked}</b> items to their products at {storeList(result.stores)}
              {result.newItems ? ` (${result.newItems} weren’t in your history yet and were added to Buy again)` : ''}. “Order” now opens each one’s exact product page.
            </p>
          )}
          {result.frequent.length > 0 && !staplesDone && (
            <div className="note-box">
              <p>
                <b>You buy these often.</b> Make them weekly staples so you can add them all in one tap?
              </p>
              <p className="muted small">{result.frequent.join(', ')}</p>
              <button
                className="btn primary wide"
                onClick={async () => {
                  const names = new Set(result.frequent.map((n) => n.toLowerCase()));
                  await db.grocery.toCollection().modify((g) => {
                    if (names.has(g.name.toLowerCase())) g.staple = true;
                  });
                  setStaplesDone(true);
                }}
              >
                Make them weekly staples
              </button>
            </div>
          )}
          {staplesDone && <p className="note">Done. Tap “Add weekly staples” on your list any time.</p>}
          {result.purchases > 0 && listed === null && (
            <div className="note-box">
              <p>
                <b>Your history is loaded, but your shopping list is still empty.</b> Fill it with what you’re likely running low on, based on these orders?
              </p>
              <button className="btn primary wide" onClick={async () => setListed(await addSuggestedOrder())}>
                Fill my list from my history
              </button>
            </div>
          )}
          {listed !== null && (
            <p className="note">
              {listed.length ? `Added ${listed.length} items to your list: ${listed.slice(0, 6).join(', ')}${listed.length > 6 ? ' and more' : ''}.` : 'Nothing is due yet, so your list stays as it is.'}
            </p>
          )}
          <button className="btn wide" onClick={onClose}>
            Close
          </button>
        </div>
      )}
    </Sheet>
  );
}

/** Walks through her order store by store: each link opens that item at its store. Nothing counts as
 *  bought until she confirms which items she actually ordered. */
function StoreOrder({ onClose, confirmFirst = false }: { onClose: () => void; confirmFirst?: boolean }) {
  const all = useLiveQuery(() => db.grocery.toArray(), []) ?? [];
  const list = all.filter((g) => g.onList);
  const storeOf = (i: GroceryItem) => itemStore(i, all);
  const pending = usePendingOrder();
  const opened = new Set(pending?.opened ?? []);
  const chosen = new Set(pending?.picked ?? []);
  const [step, setStep] = useState<'pick' | 'shop' | 'confirm' | 'done'>(confirmFirst ? 'confirm' : pending?.picked.length ? 'shop' : 'pick');
  const [choosing, setChoosing] = useState<Set<number>>(() => new Set(pending?.picked ?? []));
  const [ordered, setOrdered] = useState<Set<number> | null>(null);
  const [saved, setSaved] = useState(0);
  const sortedAll = [...list].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  // The Open and confirm screens only show the items she chose for this order.
  const sorted = sortedAll.filter((i) => chosen.has(i.id!));
  const stores = [...new Set(sorted.map(storeOf))];
  const where = storeList(stores) || 'the store';
  // What she ordered: starts as the items she opened; she unticks anything she didn't order.
  const picked = ordered ?? new Set(sorted.filter((i) => opened.has(i.id!)).map((i) => i.id!));
  const toggle = (id: number) => {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setOrdered(next);
  };
  const manyStores = herStores(all).length > 1;

  if (step === 'done')
    return (
      <Sheet title="Order saved" onClose={onClose}>
        <div className="form">
          <p className="note">
            {saved ? `Saved ${saved} item${saved === 1 ? '' : 's'} to your order history. Reminders will plan around this order.` : 'Nothing was saved. Your list is unchanged.'}
          </p>
          <button className="btn primary wide" onClick={onClose}>
            Done
          </button>
        </div>
      </Sheet>
    );

  if (step === 'pick') {
    const flip = (id: number) => {
      const next = new Set(choosing);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      setChoosing(next);
    };
    return (
      <Sheet title="Choose what to order" onClose={onClose}>
        <div className="form">
          <p className="muted small">Tick the items you want to order this time. Only these show up on the next screen. Everything else stays on your list.</p>
          <div className="actions start">
            <button className="link small" onClick={() => setChoosing(new Set(sortedAll.map((i) => i.id!)))}>
              Select all
            </button>
            <button className="link small" onClick={() => setChoosing(new Set())}>
              Clear
            </button>
          </div>
          {sortedAll.length === 0 ? (
            <p className="note">Your list is empty. Add items first.</p>
          ) : (
            <ul className="list card">
              {sortedAll.map((i) => (
                <li key={i.id} className="row tap" onClick={() => flip(i.id!)}>
                  {/* the row handles the tap, so the checkbox itself doesn't toggle a second time */}
                  <Check done={choosing.has(i.id!)} onToggle={() => {}} label={`${choosing.has(i.id!) ? 'Skip' : 'Order'} ${i.name}`} />
                  <span className="grow">
                    {i.name}
                    {manyStores && <small className="muted block">{storeName(storeOf(i))}</small>}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="actions">
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button
              className="btn primary"
              disabled={choosing.size === 0}
              onClick={() => {
                setPicked([...choosing]);
                setOrdered(null);
                setStep('shop');
              }}
            >
              Next ({choosing.size})
            </button>
          </div>
        </div>
      </Sheet>
    );
  }

  if (step === 'confirm')
    return (
      <Sheet title="What did you order?" onClose={onClose}>
        <div className="form">
          <p className="muted small">
            Tick what was in your {where} order{stores.length > 1 ? 's' : ''}
            {pending ? ` (started ${pretty(pending.started, { weekday: 'short', month: 'short', day: 'numeric' })})` : ''}. Only these are saved to your history and taken off
            your list. Anything unticked stays on your list.
          </p>
          <ul className="list card">
            {sorted.map((i) => (
              <li key={i.id} className="row">
                <Check done={picked.has(i.id!)} onToggle={() => toggle(i.id!)} label={`${picked.has(i.id!) ? 'Not ordered' : 'Ordered'}: ${i.name}`} />
                <span className="grow">
                  <span className="block">{i.name}</span>
                  {opened.has(i.id!) && <small className="muted">Opened at {storeName(storeOf(i))}</small>}
                </span>
              </li>
            ))}
          </ul>
          <div className="actions">
            <button className="btn" onClick={() => setStep('shop')}>
              Back
            </button>
            <button
              className="btn primary"
              disabled={picked.size === 0}
              onClick={async () => {
                const ids = [...picked];
                await recordPurchases(ids, today(), new Map(sorted.filter((i) => picked.has(i.id!)).map((i) => [i.id!, storeOf(i)])));
                setPendingOrder(null);
                setSaved(picked.size);
                setStep('done');
              }}
            >
              Save {picked.size} to history
            </button>
          </div>
          <button
            className="link small"
            onClick={() => {
              setPendingOrder(null);
              setSaved(0);
              setStep('done');
            }}
          >
            I didn’t place an order
          </button>
        </div>
      </Sheet>
    );

  const storeChoices = [...new Set([...herStores(all), ...stores])];
  return (
    <Sheet title={stores.length === 1 ? `Order from ${storeName(stores[0])}` : 'Order groceries'} onClose={onClose}>
      <div className="form">
        <ol className="wf-steps muted small">
          <li>Open each store once and make sure you’re signed in with your delivery address set.</li>
          <li>
            Tap an item to open it at its store, and tap <b>Add to cart</b> there if you want it.
          </li>
          <li>
            Check out at {stores.length > 1 ? 'each store' : 'the store'}, then tap <b>I placed my order</b> below so your history stays accurate.
          </li>
        </ol>
        <p className="muted small">
          {sorted.filter((i) => opened.has(i.id!)).length} of {sorted.length} opened ·{' '}
          <button className="link small" onClick={() => setStep('pick')}>
            Change items
          </button>
        </p>
        {sorted.length === 0 && <p className="note">No items chosen yet.</p>}
        {stores.map((sid) => {
          const st = getStore(sid);
          return (
            <section key={sid}>
              <h3 className="section-label">
                {st.name}
                {st.via && <small className="muted"> · through {st.via}</small>}
              </h3>
              <p className="muted small">
                <a href={st.home} target="_blank" rel="noopener noreferrer">
                  Open {st.name}
                </a>
                {st.cart && (
                  <>
                    {' · '}
                    <a href={st.cart} target="_blank" rel="noopener noreferrer">
                      Cart
                    </a>
                  </>
                )}
              </p>
              <ul className="list card wf-list">
                {sorted
                  .filter((i) => storeOf(i) === sid)
                  .map((i) => {
                    const link = itemLink(i, sid);
                    return (
                      <li key={i.id} className="row">
                        <span className="grow">
                          <span className="block">{i.name}</span>
                          <small className="muted">{opened.has(i.id!) ? 'Opened' : link.exact ? 'Opens the exact product' : `Opens a ${st.name} search`}</small>
                          {storeChoices.length > 1 && (
                            <select
                              className="mini-select block"
                              value={sid}
                              aria-label={`Store for ${i.name}`}
                              onChange={(e) => db.grocery.update(i.id!, { store: e.target.value })}
                            >
                              {storeChoices.map((c) => (
                                <option key={c} value={c}>
                                  {storeName(c)}
                                </option>
                              ))}
                            </select>
                          )}
                        </span>
                        <a className={opened.has(i.id!) ? 'btn' : 'btn primary'} href={link.url} target="_blank" rel="noopener noreferrer" onClick={() => markOpened(i.id!)}>
                          {opened.has(i.id!) ? 'Open again' : 'Open'}
                        </a>
                      </li>
                    );
                  })}
              </ul>
            </section>
          );
        })}
        <div className="actions">
          <button className="btn" onClick={onClose}>
            Finish later
          </button>
          <button className="btn primary" onClick={() => setStep('confirm')}>
            I placed my order
          </button>
        </div>
      </div>
    </Sheet>
  );
}

/** The order in progress, kept across app restarts (she leaves for the store's site and comes back). */
function usePendingOrder() {
  const [p, setP] = useState(pendingOrder);
  useEffect(() => {
    const update = () => setP(pendingOrder());
    window.addEventListener('wf-pending', update);
    return () => window.removeEventListener('wf-pending', update);
  }, []);
  return p;
}

/** Asks after an order she started but never confirmed. */
function PendingOrderBanner({ onReview }: { onReview: () => void }) {
  const p = usePendingOrder();
  const all = useLiveQuery(() => db.grocery.toArray(), []) ?? [];
  if (!p || !p.opened.length) return null;
  const where = storeList(all.filter((i) => p.opened.includes(i.id!)).map((i) => itemStore(i, all)));
  return (
    <section className="card note-box" role="status">
      <p>
        <b>Did you place your {where ? `${where} ` : ''}order?</b> You opened {p.opened.length} item{p.opened.length === 1 ? '' : 's'} on{' '}
        {pretty(p.started, { weekday: 'long', month: 'short', day: 'numeric' })}. Confirm what you ordered so your reminders stay accurate.
      </p>
      <div className="actions start">
        <button className="btn primary" onClick={onReview}>
          Yes, review it
        </button>
        <button className="btn" onClick={() => setPendingOrder(null)}>
          No order
        </button>
      </div>
    </section>
  );
}
