/**
 * The place the cut bar stands for: how high it is, its storeys, and how many rows lie at each height. Worked out once
 * for a data set (from at most a few hundred thousand of its rows) and forgotten with it.
 */

import type { Level } from '../render/level';
import type { Dataset } from '../state/types';
import { addHeight, closeHeights, emptyHeights, type HeightCounts } from './heights';
import type { Place } from './moves';
import { floorOfPlace, guessStoreys, nameStoreys } from './storeys';

export interface CutPlace extends Place {
  /** All rows by height, or as many as were looked at; null without data. */
  heights: HeightCounts | null;
  /**
   * Whether a row is out of the house, on no storey whatever its height: known where the game's own place names say the
   * floor ("1F Kitchen") and this one names a place without one (a roof that is a storey is one). Null where nothing tells inside from outside.
   */
  outside: ((row: number) => boolean) | null;
}

/** Rows looked at for the heights. */
const ROWS = 400_000;
/** Of every so many rows one lies further out than the ruler shows: a fall out of the world, a shell in the sky. */
const STRAY = 1 / 2000;

const known = new WeakMap<Float32Array, CutPlace>();

/** The height under which a share of the rows lie. */
export function quantile(h: HeightCounts, share: number): number {
  const want = h.total * share;
  let k = 0;
  while (k < h.counts.length - 1 && h.sums[k + 1] < want) k++;
  return h.from + (k + (share < 0.5 ? 0 : 1)) * h.bin;
}

/** The place of a data set; with a level alone, its heights and no storeys; null with neither. */
export function placeOf(d: Dataset | null, level: Level | null, unitsPerMetre: number): CutPlace | null {
  if (!d?.count) {
    if (level?.kind !== 'model' || !(level.bounds.maxY > level.bounds.minY)) return null;
    return { storeys: [], minY: level.bounds.minY, maxY: level.bounds.maxY, unitsPerMetre, heights: null, outside: null };
  }
  const have = known.get(d.py);
  if (have) return have;
  const heights = emptyHeights(d.bounds.minY, d.bounds.maxY, unitsPerMetre);
  const step = Math.max(1, Math.floor(d.count / ROWS));
  for (let i = 0; i < d.count; i += step) if (Number.isFinite(d.py[i])) addHeight(heights, d.py[i]);
  closeHeights(heights);
  const guessed = guessStoreys(d, unitsPerMetre);
  const col = d.attrs.find((a) => /^(place|callout)$/i.test(a.name.trim()) && a.categories);
  const storeys = col ? nameStoreys(guessed, d, col.data, col.categories!) : guessed;
  const open = col && storeys.length && !storeys[0].guessed ? col.categories!.map((c) => !!c && !floorOfPlace(c) && !(/roof/i.test(c) && storeys[storeys.length - 1].short === 'R')) : null;
  const ids = col?.data;
  const m = unitsPerMetre;
  // The ruler has room over the lowest floor's heads and the top one's, and is never flat.
  const low = Math.min(quantile(heights, STRAY), storeys[0]?.floor ?? Infinity);
  const high = Math.max(quantile(heights, 1 - STRAY) + m, storeys.length ? storeys[storeys.length - 1].floor + 3 * m : -Infinity, low + 3 * m);
  const place: CutPlace = { storeys, minY: low, maxY: high, unitsPerMetre, heights, outside: open && ids ? (row) => open[Math.trunc(ids[row])] === true : null };
  known.set(d.py, place);
  return place;
}

/** Rows between two heights for each of `n` steps of the ruler, low to high, the fullest 1. */
export function bars(p: Pick<Place, 'minY' | 'maxY'>, h: HeightCounts, n: number): number[] {
  const out = new Array<number>(n).fill(0);
  const per = (p.maxY - p.minY) / n;
  let most = 0;
  for (let k = 0; k < h.counts.length; k++) {
    if (!h.counts[k]) continue;
    const at = Math.floor((h.from + (k + 0.5) * h.bin - p.minY) / per);
    if (at < 0 || at >= n) continue;
    out[at] += h.counts[k];
    most = Math.max(most, out[at]);
  }
  // The square root: a storey with a tenth of the rows is still seen.
  return most ? out.map((x) => Math.sqrt(x / most)) : out;
}
