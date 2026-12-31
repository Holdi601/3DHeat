/**
 * The colour an ability is known by: the strongest colour of its own icon from the local pack. The icon is read once,
 * small; until then, and without a pack, there is none and whoever draws takes the side's colour.
 */

import { abilityIcon } from './clips';

const known = new Map<string, string | null>();
const numbers = new Map<string, readonly [number, number, number]>();
let read = 0;

/** Counts up with every colour read: a picture that stands still is drawn again then. */
export const iconColoursRead = (): number => read;

/** The colour most of the picture's coloured points share, as `rgb(r g b)`; null: it has none (grey, empty). `px`: RGBA bytes. */
export function strongColour(px: ArrayLike<number>): string | null {
  const bins = Array.from({ length: 12 }, () => [0, 0, 0, 0]);
  for (let i = 0; i + 3 < px.length; i += 4) {
    const [r, g, b, a] = [px[i], px[i + 1], px[i + 2], px[i + 3]];
    const hi = Math.max(r, g, b);
    const lo = Math.min(r, g, b);
    if (a < 128 || hi < 40 || hi - lo < 24) continue;
    const c = hi - lo;
    const h = hi === r ? ((g - b) / c + 6) % 6 : hi === g ? (b - r) / c + 2 : (r - g) / c + 4;
    // Strong and bright points say more than dull ones.
    const w = (c / hi) * hi * (c / 255);
    const bin = bins[Math.min(11, Math.floor(h * 2))];
    bin[0] += w;
    bin[1] += w * r;
    bin[2] += w * g;
    bin[3] += w * b;
  }
  const best = bins.reduce((a, b) => (b[0] > a[0] ? b : a));
  if (best[0] <= 0) return null;
  const rgb = [best[1] / best[0], best[2] / best[0], best[3] / best[0]];
  // As bright as it can be in that colour: an icon's shadow side is no colour to see on dark ground.
  const up = 235 / Math.max(...rgb, 1);
  return `rgb(${rgb.map((v) => Math.round(Math.min(255, v * Math.max(1, up)))).join(' ')})`;
}

/** An ability's colour; null: not read yet, or none. */
export function iconColour(ability: string): string | null {
  const url = abilityIcon(ability);
  if (!url) return null;
  const hit = known.get(url);
  if (hit !== undefined) return hit;
  known.set(url, null);
  if (typeof Image === 'undefined') return null;
  const img = new Image();
  img.onload = () => {
    const c = document.createElement('canvas');
    c.width = c.height = 16;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return;
    g.drawImage(img, 0, 0, 16, 16);
    known.set(url, strongColour(g.getImageData(0, 0, 16, 16).data));
    read++;
  };
  img.src = url;
  return null;
}

/** The same as three numbers 0..1. */
export function iconRgb(ability: string): readonly [number, number, number] | null {
  const c = iconColour(ability);
  if (!c) return null;
  let n = numbers.get(c);
  if (!n) {
    const [r, g, b] = c.match(/\d+/g)!.map((v) => Number(v) / 255);
    numbers.set(c, (n = [r, g, b]));
  }
  return n;
}
