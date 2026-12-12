import { useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type Clothing } from '../db';
import { today } from '../dates';
import { Empty, Header, Icon, Sheet, useBlobUrl } from '../ui';

export const CLOTHING_CATEGORIES = ['Shirts', 'Pants', 'Shorts', 'Dresses & skirts', 'Shoes', 'Jackets', 'Accessories'];
export const OCCASIONS = ['Work', 'Casual', 'Date night', 'Gym', 'Formal'];
const COLORS = ['Black', 'White', 'Gray', 'Navy', 'Beige', 'Brown', 'Denim', 'Blue', 'Green', 'Red', 'Pink', 'Yellow', 'Purple', 'Orange', 'Pattern'];
const NEUTRALS = new Set(['Black', 'White', 'Gray', 'Navy', 'Beige', 'Brown', 'Denim']);
export type Weather = 'Warm' | 'Mild' | 'Cold';

async function resize(file: File, max = 900): Promise<Blob> {
  const img = await new Promise<HTMLImageElement>((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = rej;
    i.src = URL.createObjectURL(file);
  });
  const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * scale);
  c.height = Math.round(img.naturalHeight * scale);
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(img.src);
  return new Promise((res) => c.toBlob((b) => res(b ?? file), 'image/jpeg', 0.85));
}

const pick = <T,>(arr: T[]): T | undefined => arr[Math.floor(Math.random() * arr.length)];

export function suggestOutfit(clothes: Clothing[], occasion: string, weather: Weather): Clothing[] {
  const fits = (c: Clothing) => occasion === 'Any' || c.occasions.length === 0 || c.occasions.includes(occasion);
  const of = (...cats: string[]) => clothes.filter((c) => cats.includes(c.category) && fits(c));
  const dresses = of('Dresses & skirts');
  const tops = of('Shirts');
  const bottoms = weather === 'Warm' && of('Shorts').length ? of('Shorts', 'Pants') : of('Pants');
  let best: Clothing[] = [];
  let bestScore = -Infinity;
  for (let i = 0; i < 25; i++) {
    const useDress = dresses.length > 0 && (tops.length === 0 || Math.random() < 0.3);
    const base = useDress ? [pick(dresses)] : [pick(tops), pick(bottoms)];
    const extra = [pick(of('Shoes'))];
    if (weather === 'Cold' || (weather === 'Mild' && Math.random() < 0.5)) extra.push(pick(of('Jackets')));
    if (Math.random() < 0.5) extra.push(pick(of('Accessories')));
    const outfit = [...base, ...extra].filter((x): x is Clothing => !!x);
    const bold = outfit.filter((c) => c.color && !NEUTRALS.has(c.color)).length;
    const score = outfit.length * 2 - Math.max(0, bold - 1) * 3 + Math.random();
    if (score > bestScore) {
      best = outfit;
      bestScore = score;
    }
  }
  return best;
}

export function Thumb({ c, onClick }: { c: Clothing; onClick?: () => void }) {
  const url = useBlobUrl(c.photo);
  return (
    <button className="thumb" onClick={onClick} aria-label={c.name || c.category}>
      {url && <img src={url} alt="" loading="lazy" />}
    </button>
  );
}

export default function Wardrobe() {
  const clothes = useLiveQuery(() => db.clothes.toArray(), []) ?? [];
  const [view, setView] = useState<'closet' | 'outfit'>('closet');
  const [filter, setFilter] = useState('All');
  const [draft, setDraft] = useState<Clothing | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const blobs = await Promise.all(Array.from(files).map((f) => resize(f)));
    const category = filter === 'All' ? 'Shirts' : filter;
    if (blobs.length === 1) setDraft({ category, occasions: [], photo: blobs[0], added: today() });
    else await db.clothes.bulkAdd(blobs.map((photo) => ({ category, occasions: [], photo, added: today() })));
    if (fileRef.current) fileRef.current.value = '';
  };

  const shown = filter === 'All' ? clothes : clothes.filter((c) => c.category === filter);

  return (
    <>
      <Header
        title="Wardrobe"
        sub={`${clothes.length} item${clothes.length === 1 ? '' : 's'}`}
        action={
          <button className="btn primary round" aria-label="Add clothing photo" onClick={() => fileRef.current?.click()}>
            <Icon name="plus" />
          </button>
        }
      />
      <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => onFiles(e.target.files)} />
      <div className="segmented">
        <button className={view === 'closet' ? 'on' : ''} onClick={() => setView('closet')}>
          Closet
        </button>
        <button className={view === 'outfit' ? 'on' : ''} onClick={() => setView('outfit')}>
          Outfit ideas
        </button>
      </div>

      {view === 'closet' ? (
        <>
          <div className="chips scroll">
            {['All', ...CLOTHING_CATEGORIES].map((c) => (
              <button key={c} className={`chip ${filter === c ? 'accent' : ''}`} onClick={() => setFilter(c)}>
                {c}
              </button>
            ))}
          </div>
          {shown.length === 0 ? (
            <Empty>
              Tap + to photograph clothes or pick them from your camera roll. Tip: lay items flat on a plain background.
            </Empty>
          ) : (
            <div className="photo-grid">
              {shown.map((c) => (
                <Thumb key={c.id} c={c} onClick={() => setDraft(c)} />
              ))}
            </div>
          )}
        </>
      ) : (
        <OutfitPicker clothes={clothes} />
      )}
      {draft && <ClothingForm initial={draft} onClose={() => setDraft(null)} />}
    </>
  );
}

export function OutfitPicker({ clothes, compact = false }: { clothes: Clothing[]; compact?: boolean }) {
  const [occasion, setOccasion] = useState('Any');
  const [weather, setWeather] = useState<Weather>('Mild');
  const [seed, setSeed] = useState(0);
  const outfit = useOutfit(clothes, occasion, weather, seed);

  if (clothes.length === 0) return <Empty>Add some clothes to your closet first. Outfit ideas mix shirts, pants or shorts, shoes and jackets.</Empty>;
  return (
    <>
      {!compact && (
        <section className="card form">
          <label>
            Occasion
            <select value={occasion} onChange={(e) => setOccasion(e.target.value)}>
              {['Any', ...OCCASIONS].map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
          </label>
          <div className="segmented">
            {(['Warm', 'Mild', 'Cold'] as Weather[]).map((w) => (
              <button key={w} className={weather === w ? 'on' : ''} onClick={() => setWeather(w)}>
                {w}
              </button>
            ))}
          </div>
        </section>
      )}
      {outfit.length === 0 ? (
        <Empty>No matching items for that occasion. Tag clothes with occasions, or choose “Any”.</Empty>
      ) : (
        <div className="outfit">
          {outfit.map((c) => (
            <Thumb key={c.id} c={c} />
          ))}
        </div>
      )}
      <button className="btn wide" onClick={() => setSeed(seed + 1)}>
        <Icon name="shuffle" size={18} /> Another idea
      </button>
    </>
  );
}

function useOutfit(clothes: Clothing[], occasion: string, weather: Weather, seed: number) {
  const key = `${clothes.map((c) => c.id).join(',')}|${occasion}|${weather}|${seed}`;
  const [state, setState] = useState<{ key: string; outfit: Clothing[] }>({ key: '', outfit: [] });
  if (state.key !== key) {
    const outfit = suggestOutfit(clothes, occasion, weather);
    setState({ key, outfit });
    return outfit;
  }
  return state.outfit;
}

function ClothingForm({ initial, onClose }: { initial: Clothing; onClose: () => void }) {
  const [c, setC] = useState(initial);
  const url = useBlobUrl(c.photo);
  const set = (p: Partial<Clothing>) => setC({ ...c, ...p });
  const toggleOcc = (o: string) => set({ occasions: c.occasions.includes(o) ? c.occasions.filter((x) => x !== o) : [...c.occasions, o] });
  return (
    <Sheet title={initial.id ? 'Edit item' : 'New item'} onClose={onClose}>
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          await db.clothes.put(c);
          onClose();
        }}
      >
        {url && <img className="preview" src={url} alt="" />}
        <div className="two">
          <label>
            Category
            <select value={c.category} onChange={(e) => set({ category: e.target.value })}>
              {CLOTHING_CATEGORIES.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label>
            Color
            <select value={c.color ?? ''} onChange={(e) => set({ color: e.target.value || undefined })}>
              <option value="">—</option>
              {COLORS.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
        </div>
        <label>
          Name (optional)
          <input value={c.name ?? ''} onChange={(e) => set({ name: e.target.value })} placeholder="White oxford shirt" />
        </label>
        <div>
          <small className="eyebrow">Good for</small>
          <div className="chips">
            {OCCASIONS.map((o) => (
              <button type="button" key={o} className={`chip ${c.occasions.includes(o) ? 'accent' : ''}`} onClick={() => toggleOcc(o)}>
                {o}
              </button>
            ))}
          </div>
        </div>
        <div className="actions">
          {initial.id && (
            <button
              type="button"
              className="btn danger"
              onClick={async () => {
                await db.clothes.delete(initial.id!);
                onClose();
              }}
            >
              Delete
            </button>
          )}
          <button className="btn primary" type="submit">
            Save
          </button>
        </div>
      </form>
    </Sheet>
  );
}
