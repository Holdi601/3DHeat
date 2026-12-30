/**
 * The bars' width: a first value from where the rows are, kept for each dataset once someone sets it.
 *
 * The first value used to be the heat radius, a 120th of the data's whole extent: a War Thunder battle 37 km across
 * (its airfields far out) got bars 300 m wide over a town two kilometres across (2026-12-14). Now it comes from the
 * local density: the narrowest width in the 1-1.25-1.5-2-2.5-3-4-5-6-8 series at which the rows' occupied bars are
 * at most `AUTO_BARS` and hold `AUTO_ROWS_PER_BAR` sampled rows each on average. The busy places decide it, not the
 * empty space round them, and the same data always gets the same width.
 *
 * A width someone set is kept for that dataset (its name and row count) in the browser's storage and comes back
 * with it; a new dataset starts from its own first value.
 */

const SERIES = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];

/** The next width up in the 1-1.25-1.5-2-2.5-3-4-5-6-8 series (a bar grid too big for the memory grows by it). */
export function niceWidthUp(w: number): number {
  const e = Math.pow(10, Math.floor(Math.log10(Math.max(1e-9, w))));
  for (const s of SERIES) if (s * e > w * (1 + 1e-9)) return s * e;
  return 10 * e;
}

/** Rows sampled for the first value. */
const SAMPLE = 65_536;
/** Occupied bars the first value aims at, at most: enough for the shape of the action, few enough to read. */
export const AUTO_BARS = 2500;
/** Sampled rows an occupied bar holds on average, at least: fewer and each bar is a row or two (noise). */
export const AUTO_ROWS_PER_BAR = 4;

/** The series one step down from `w` (`niceWidthUp`'s inverse). */
export function niceWidthDown(w: number): number {
  const e = Math.pow(10, Math.floor(Math.log10(Math.max(1e-9, w))));
  for (let i = SERIES.length - 1; i >= 0; i--) if (SERIES[i] * e < w * (1 - 1e-9)) return SERIES[i] * e;
  return 0.8 * e;
}

/** The value nearest `w` in the series. */
export function niceWidth(w: number): number {
  const up = niceWidthUp(w * (1 - 1e-9));
  const down = niceWidthDown(up);
  return Math.abs(Math.log(up / w)) <= Math.abs(Math.log(down / w)) ? up : down;
}

/** A first bar width for rows at `px`, `pz` (`count` of them), world units. */
export function autoBarWidth(px: ArrayLike<number>, pz: ArrayLike<number>, count: number): number {
  const n = Math.min(count, px.length, pz.length);
  if (n <= 0) return 1;
  const stride = Math.max(1, Math.floor(n / SAMPLE));
  const xs: number[] = [];
  const zs: number[] = [];
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (let i = 0; i < n; i += stride) {
    const x = px[i];
    const z = pz[i];
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    xs.push(x);
    zs.push(z);
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    z0 = Math.min(z0, z);
    z1 = Math.max(z1, z);
  }
  const span = Math.max(x1 - x0, z1 - z0);
  if (!xs.length || !(span > 0)) return 1;
  const cells = new Set<number>();
  // A width fails once its cells pass this many (too many bars, or too few rows a bar): the cells only grow as the rows
  // go in, so the rest of the rows need not be looked at. The narrow widths tried first failed only after every row,
  // 90-130 ms on ten million rows when a dataset was set.
  const most = Math.min(AUTO_BARS, xs.length / AUTO_ROWS_PER_BAR);
  for (let w = niceWidth(span / 4096); w < span; w = niceWidthUp(w)) {
    cells.clear();
    for (let i = 0; i < xs.length && cells.size <= most; i++) cells.add(Math.floor((xs[i] - x0) / w) * 1_048_576 + Math.floor((zs[i] - z0) / w));
    if (cells.size <= most) return w;
  }
  return niceWidth(span / 8);
}

const KEY = 'heat3d.barSizes';
const KEEP = 200;

/** What a dataset is known by for its bar width: its name and its rows. */
export function barSizeKey(d: { name: string; count: number }): string {
  return `${d.name}|${d.count}`;
}

function read(): Record<string, number> {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '{}');
    return v && typeof v === 'object' ? (v as Record<string, number>) : {};
  } catch {
    return {};
  }
}

/** The width kept for this dataset, or null. */
export function savedBarSize(d: { name: string; count: number }): number | null {
  const v = read()[barSizeKey(d)];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

/** Keeps `w` for this dataset (the last `KEEP` datasets). */
export function saveBarSize(d: { name: string; count: number }, w: number): void {
  if (!(Number.isFinite(w) && w > 0)) return;
  const all = read();
  const k = barSizeKey(d);
  delete all[k];
  all[k] = w;
  const keys = Object.keys(all);
  for (const old of keys.slice(0, Math.max(0, keys.length - KEEP))) delete all[old];
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(all));
  } catch {
    // Storage full or off: the width is this session's only.
  }
}

/** A dataset's bar width: the one kept for it, else its first value. */
export function barSizeFor(d: { name: string; count: number; px: ArrayLike<number>; pz: ArrayLike<number> }): number {
  return savedBarSize(d) ?? autoBarWidth(d.px, d.pz, d.count);
}

/** The next width a key press gives, one step of the series up or down (Shift: three). */
export function stepBarSize(w: number, dir: 1 | -1, steps = 1): number {
  let v = niceWidth(w);
  if (dir > 0 && v <= w * (1 + 1e-9)) v = niceWidthUp(v);
  if (dir < 0 && v >= w * (1 - 1e-9)) v = niceWidthDown(v);
  for (let i = 1; i < steps; i++) v = dir > 0 ? niceWidthUp(v) : niceWidthDown(v);
  return Math.max(0.01, Math.min(50_000, v));
}
