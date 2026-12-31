/**
 * How many rows lie at which height: the bars on the cut's ruler, the counts in and outside the cut, and the storeys
 * guessed from the data. Counted off the frame path, a few milliseconds at a time; the counts of a cut are sums over
 * it, so moving the cut counts nothing again.
 */

import type { Dataset } from '../state/types';
import { filterColumnData } from '../render/filterTables';
import { rowShare } from '../data/rowPart';
import { insideCut } from './draw';
import { UNDER_COLUMN } from './under';
import { rowDrawn, type DrawnRows } from '../render/pick';

/** Height of a bin, metres. */
export const BIN_M = 0.25;
/** No more bins than this: over a mountain range they get taller. */
export const MAX_BINS = 4096;

export interface HeightCounts {
  /** World height the first bin starts at. */
  from: number;
  /** World units a bin. */
  bin: number;
  counts: Float64Array;
  /** Rows counted. */
  total: number;
  /** Some stand for others that are not on the page (`rowShare`): the counts are estimates. */
  about?: boolean;
  /** Of them under the ground, where that was asked. */
  under?: number;
  /** Running sums: `sums[k]` is how many lie in the bins before `k`. */
  sums: Float64Array;
}

export function emptyHeights(minY: number, maxY: number, unitsPerMetre: number): HeightCounts {
  const span = Math.max(1e-6, maxY - minY);
  const bin = Math.max(BIN_M * unitsPerMetre, span / (MAX_BINS - 1));
  const n = Math.min(MAX_BINS, Math.floor(span / bin) + 1);
  return { from: minY, bin, counts: new Float64Array(n), total: 0, sums: new Float64Array(n + 1) };
}

export function addHeight(h: HeightCounts, y: number, weight = 1): void {
  const k = Math.max(0, Math.min(h.counts.length - 1, Math.floor((y - h.from) / h.bin)));
  h.counts[k] += weight;
  h.total += weight;
}

export function closeHeights(h: HeightCounts): HeightCounts {
  let s = 0;
  for (let k = 0; k < h.counts.length; k++) {
    h.sums[k] = s;
    s += h.counts[k];
  }
  h.sums[h.counts.length] = s;
  return h;
}

/** How many lie from `lo` to `hi` (world heights), a bin cut through counted by its share. */
export function countBetween(h: HeightCounts, lo: number, hi: number): number {
  if (hi <= lo) return 0;
  const upTo = (y: number): number => {
    const f = (y - h.from) / h.bin;
    if (f <= 0) return 0;
    const n = h.counts.length;
    if (f >= n) return h.sums[n];
    const k = Math.floor(f);
    return h.sums[k] + h.counts[k] * (f - k);
  };
  return Math.round(upTo(hi) - upTo(lo));
}

/** The height most of them are at between two heights: where one stands on that floor. Null with none there. */
export function mostAt(h: HeightCounts, lo: number, hi: number): number | null {
  let best = -1;
  for (let k = 0; k < h.counts.length; k++) {
    const y = h.from + (k + 0.5) * h.bin;
    if (y >= lo && y <= hi && h.counts[k] > 0 && (best < 0 || h.counts[k] > h.counts[best])) best = k;
  }
  return best < 0 ? null : h.from + (best + 0.5) * h.bin;
}

/** Rows looked at between two looks at the clock. */
const STEP = 1 << 14;

/** The drawn rows by height (no cut): `drawn` as the frame drew them, its own cut left aside; of those outside `within` only the total is kept. */
export function* heightSteps(ds: Dataset, drawn: DrawnRows, unitsPerMetre: number, under: ((x: number, y: number, z: number) => boolean) | null = null, within: Float32Array | null = null): Generator<number, HeightCounts, void> {
  const h = emptyHeights(ds.bounds.minY, ds.bounds.maxY, unitsPerMetre);
  // The under ground is a cut too, though it is drawn by a filter.
  const d: DrawnRows = { ...drawn, clip: null, filters: drawn.filters.filter((f) => f.column !== UNDER_COLUMN) };
  let below = 0;
  const resolved = d.filters.map((f) => ({ f, data: filterColumnData(ds, f.column) }));
  const split = d.splitColumn ? filterColumnData(ds, d.splitColumn) : null;
  const share = rowShare(ds);
  for (let i = d.rowLo; i < d.rowHi; i++) {
    if (rowDrawn(ds, i, d, resolved, split)) {
      const n = share ? share(i) : 1;
      if (n > 1) h.about = true;
      if (!insideCut(within, ds.px[i], ds.py[i], ds.pz[i])) h.total += n;
      else {
        addHeight(h, ds.py[i], n);
        if (under?.(ds.px[i], ds.py[i], ds.pz[i])) below += n;
      }
    }
    if ((i - d.rowLo) % STEP === STEP - 1) yield (i - d.rowLo) / Math.max(1, d.rowHi - d.rowLo);
  }
  if (under) h.under = below;
  return closeHeights(h);
}
