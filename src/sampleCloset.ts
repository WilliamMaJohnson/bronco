// Testing only: 30 sample closet items with drawn pictures, so outfit picking can be tried
// without photographing real clothes. Offered in Settings while running `npm run dev`.
// Every sample item is named "Sample: …" so it can be removed in one tap.
import { db, type Clothing } from './db';
import { today } from './dates';

type Item = [category: string, name: string, color: string, occasions: string[]];

const ITEMS: Item[] = [
  ['Shirts', 'White button-down', 'White', ['Work', 'Formal', 'Date night']],
  ['Shirts', 'Navy polo', 'Navy', ['Work', 'Casual']],
  ['Shirts', 'Gray tee', 'Gray', ['Casual', 'Gym']],
  ['Shirts', 'Black silk blouse', 'Black', ['Date night', 'Formal', 'Work']],
  ['Shirts', 'Striped tee', 'Pattern', ['Casual']],
  ['Shirts', 'Pink blouse', 'Pink', ['Work', 'Date night']],
  ['Shirts', 'Green tank', 'Green', ['Gym', 'Casual']],
  ['Shirts', 'Beige knit sweater', 'Beige', ['Casual', 'Work']],
  ['Pants', 'Dark jeans', 'Denim', ['Casual', 'Date night']],
  ['Pants', 'Black trousers', 'Black', ['Work', 'Formal']],
  ['Pants', 'Khaki chinos', 'Beige', ['Work', 'Casual']],
  ['Pants', 'Gray joggers', 'Gray', ['Gym', 'Casual']],
  ['Pants', 'Navy slacks', 'Navy', ['Work', 'Formal']],
  ['Shorts', 'Denim shorts', 'Denim', ['Casual']],
  ['Shorts', 'Black running shorts', 'Black', ['Gym']],
  ['Shorts', 'White linen shorts', 'White', ['Casual', 'Date night']],
  ['Dresses & skirts', 'Little black dress', 'Black', ['Date night', 'Formal']],
  ['Dresses & skirts', 'Floral sundress', 'Pattern', ['Casual', 'Date night']],
  ['Dresses & skirts', 'Red wrap dress', 'Red', ['Date night', 'Formal']],
  ['Dresses & skirts', 'Navy midi skirt', 'Navy', ['Work']],
  ['Shoes', 'White sneakers', 'White', ['Casual', 'Gym']],
  ['Shoes', 'Black heels', 'Black', ['Date night', 'Formal']],
  ['Shoes', 'Brown loafers', 'Brown', ['Work', 'Casual']],
  ['Shoes', 'Running shoes', 'Blue', ['Gym']],
  ['Shoes', 'Tan sandals', 'Beige', ['Casual', 'Date night']],
  ['Jackets', 'Denim jacket', 'Denim', ['Casual']],
  ['Jackets', 'Black blazer', 'Black', ['Work', 'Formal', 'Date night']],
  ['Jackets', 'Camel wool coat', 'Brown', ['Work', 'Formal', 'Casual']],
  ['Accessories', 'Gold necklace', 'Yellow', ['Date night', 'Formal', 'Work']],
  ['Accessories', 'Brown leather belt', 'Brown', ['Work', 'Casual']],
];

const FILL: Record<string, string> = {
  White: '#f4f4f2', Black: '#222326', Gray: '#8d939b', Navy: '#24365e', Beige: '#d8c3a0', Brown: '#7a5235',
  Denim: '#4a6c96', Blue: '#2f7fd6', Green: '#3f8f5a', Red: '#c4352f', Pink: '#e79bb4', Yellow: '#d9a92b', Pattern: '#f4f4f2',
};

/** Flat drawing of the garment on a soft background, as a JPEG like a real photo would be. */
function draw(category: string, name: string, color: string): Promise<Blob> {
  const S = 600;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  g.fillStyle = '#eef1f5';
  g.fillRect(0, 0, S, S);
  const fill = FILL[color] ?? '#999';
  g.fillStyle = fill;
  g.strokeStyle = color === 'White' || color === 'Pattern' ? '#c9ced6' : 'rgba(0,0,0,.25)';
  g.lineWidth = 6;
  g.lineJoin = 'round';
  const shape = (pts: number[][]) => {
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
    g.fill();
    g.stroke();
  };
  const n = name.toLowerCase();
  switch (category) {
    case 'Shirts':
      if (n.includes('tank')) shape([[230, 120], [370, 120], [400, 200], [410, 480], [190, 480], [200, 200]]);
      else
        shape([[220, 110], [380, 110], [490, 190], [450, 260], [400, 230], [400, 490], [200, 490], [200, 230], [150, 260], [110, 190]]);
      break;
    case 'Jackets':
      shape([[210, 100], [390, 100], [500, 180], [470, 520], [400, 520], [400, 250], [200, 250], [200, 520], [130, 520], [100, 180]]);
      shape([[200, 250], [300, 250], [300, 520], [200, 520]]);
      shape([[300, 250], [400, 250], [400, 520], [300, 520]]);
      break;
    case 'Pants':
      shape([[200, 100], [400, 100], [430, 520], [330, 520], [300, 220], [270, 520], [170, 520]]);
      break;
    case 'Shorts':
      shape([[190, 170], [410, 170], [440, 390], [320, 400], [300, 280], [280, 400], [160, 390]]);
      break;
    case 'Dresses & skirts':
      if (n.includes('skirt')) shape([[220, 160], [380, 160], [450, 470], [150, 470]]);
      else shape([[245, 90], [355, 90], [380, 230], [470, 510], [130, 510], [220, 230]]);
      break;
    case 'Shoes':
      if (n.includes('heel')) {
        shape([[150, 330], [330, 330], [450, 390], [450, 420], [180, 420], [180, 470], [150, 470]]);
      } else shape([[130, 300], [260, 270], [320, 320], [470, 350], [480, 420], [130, 420]]);
      break;
    default:
      if (n.includes('belt')) {
        g.fillRect(90, 270, 420, 60);
        g.strokeRect(90, 270, 420, 60);
        g.strokeStyle = '#c9a227';
        g.lineWidth = 10;
        g.strokeRect(250, 260, 70, 80);
      } else {
        g.strokeStyle = fill;
        g.lineWidth = 12;
        g.beginPath();
        g.arc(300, 230, 150, 0.15 * Math.PI, 0.85 * Math.PI);
        g.stroke();
        g.beginPath();
        g.arc(300, 395, 22, 0, 2 * Math.PI);
        g.fill();
      }
  }
  if (color === 'Pattern') {
    // stripes or flowers over the garment
    g.save();
    g.globalCompositeOperation = 'source-atop';
    g.fillStyle = n.includes('floral') ? '#e0577b' : '#24365e';
    if (n.includes('floral')) for (let i = 0; i < 40; i++) g.fillRect(140 + ((i * 97) % 320), 110 + ((i * 53) % 400), 18, 18);
    else for (let y = 120; y < 500; y += 40) g.fillRect(100, y, 400, 14);
    g.restore();
  }
  g.fillStyle = '#5b6574';
  g.font = '600 28px -apple-system, system-ui, sans-serif';
  g.textAlign = 'center';
  g.fillText(name, S / 2, S - 36);
  return new Promise((res) => c.toBlob((b) => res(b!), 'image/jpeg', 0.85));
}

export async function addSampleCloset(): Promise<number> {
  const items: Clothing[] = [];
  for (const [category, name, color, occasions] of ITEMS)
    items.push({ category, name: `Sample: ${name}`, color, occasions, photo: await draw(category, name, color), added: today() });
  await db.clothes.bulkAdd(items);
  return items.length;
}

export async function removeSampleCloset(): Promise<number> {
  return db.clothes.filter((c) => (c.name ?? '').startsWith('Sample: ')).delete();
}

export const sampleCount = () => db.clothes.filter((c) => (c.name ?? '').startsWith('Sample: ')).count();
