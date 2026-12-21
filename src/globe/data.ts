/**
 * The World map's data, as the worker holds it (src/globe/dataWorker.ts): the
 * rows sorted along the equal-area grid once, and from that, quickly, the
 * columns of any cell size, the totals of any area, and each country's share.
 *
 * Every number is added up from the rows themselves, never from what is on
 * screen: the total of an area is the total of its rows whatever cell size is
 * drawn, and the cells of any size add up to the same total.
 */

import { cellOf, MAX_ORDER } from './cells';
import { COAST_REACH, ringTest, RegionIndex, type RegionSet } from './regions';
import { E7, type Places } from './places';

export type MeasureKind = 'count' | 'sum' | 'avg' | 'max';

/** What a column (or a country) shows: how many rows, or a number column added up, averaged, or its highest. */
export interface Measure {
  kind: MeasureKind;
  /** Index of the number column; ignored for `count`. */
  column: number;
}

export type SetId = 'countries' | 'provinces' | 'file';

/** The rows to keep: those in any of the picked regions, and in the band, and in the drawn area. Empty parts keep everything. */
export interface AreaFilter {
  set: SetId;
  /** Region ids; none: everywhere. */
  regions: string[];
  /** South and north, degrees. */
  lat: [number, number] | null;
  /** West and east, degrees, eastwards from west to east; 360 or more apart is all the way round. */
  lon: [number, number] | null;
  /** [lon, lat, ...] */
  ring: number[] | null;
}

export const NO_FILTER: AreaFilter = { set: 'countries', regions: [], lat: null, lon: null, ring: null };
export const isFiltered = (f: AreaFilter) => f.regions.length > 0 || !!f.lat || !!f.lon || !!f.ring;

export interface Tally {
  /** Rows in the area. */
  rows: number;
  /** Rows of them with a value in the column. */
  valued: number;
  sum: number;
  min: number;
  max: number;
}

export const emptyTally = (): Tally => ({ rows: 0, valued: 0, sum: 0, min: Infinity, max: -Infinity });

/** A tally as the measure shows it; NaN when there is nothing to show. */
export function measured(t: Tally, kind: MeasureKind): number {
  if (kind === 'count') return t.rows;
  if (!t.valued) return NaN;
  return kind === 'sum' ? t.sum : kind === 'avg' ? t.sum / t.valued : t.max;
}

/** The columns of one cell size. Values are for the kept rows; NaN: nothing kept there. */
export interface LevelValues {
  order: number;
  h: Float32Array;
  c: Float32Array;
  /** The same for the cell four of these make up, repeated for each of them. */
  ph: Float32Array;
  pc: Float32Array;
  rows: Uint32Array;
  /** What the full height and the top colour stand for (over all rows, kept or not, so filtering never rescales), at this size and the next coarser. */
  scale: LevelScale;
  parent: LevelScale;
}

export interface LevelScale {
  h: [number, number];
  c: [number, number];
}

/** Sorts whole numbers below 2^48 and returns their order. */
export function sortOrder(keys: Float64Array): Uint32Array {
  const n = keys.length;
  let perm = new Uint32Array(n);
  let next = new Uint32Array(n);
  for (let i = 0; i < n; i++) perm[i] = i;
  const lo = new Uint32Array(n);
  const hi = new Uint32Array(n);
  let top = 0;
  for (let i = 0; i < n; i++) {
    const h = Math.floor(keys[i] / 16777216);
    hi[i] = h;
    lo[i] = keys[i] - h * 16777216;
    if (h > top) top = h;
  }
  const count = new Uint32Array(4097);
  for (const [part, shift] of [[lo, 0], [lo, 12], [hi, 0], [hi, 12]] as const) {
    if (part === hi && top >>> shift === 0) continue;
    count.fill(0);
    for (let i = 0; i < n; i++) count[((part[i] >>> shift) & 4095) + 1]++;
    for (let i = 0; i < 4096; i++) count[i + 1] += count[i];
    for (let i = 0; i < n; i++) {
      const p = perm[i];
      next[count[(part[p] >>> shift) & 4095]++] = p;
    }
    [perm, next] = [next, perm];
  }
  return perm;
}

/** The value a share `q` of the values lie at or below; from an even sample when there are very many. */
export function quantile(v: Float32Array, q: number): number {
  const step = Math.max(1, Math.floor(v.length / 200_000));
  const s: number[] = [];
  for (let i = 0; i < v.length; i += step) if (!Number.isNaN(v[i])) s.push(v[i]);
  if (!s.length) return NaN;
  const a = Float64Array.from(s).sort();
  return a[Math.min(a.length - 1, Math.floor(q * a.length))];
}

/** The share of cells the full height and top colour stand above: a few outliers rise higher instead of flattening the rest. */
const TOP_SHARE = 0.995;
const LEVELS_KEPT = 6;

/** The finest cells worth drawing: more cells than this are never handed over at once. */
export const MAX_CELLS = 4_000_000;

export class GlobeData {
  places: Places | null = null;
  private keys = new Float64Array(0);
  private lat: Int32Array = new Int32Array(0);
  private lon: Int32Array = new Int32Array(0);
  private cols: Float64Array[] = [];
  private country: Int16Array | null = null;
  private countryIds: string[] = [];
  /** First row of each cell, and one past the last, per order. */
  private readonly starts = new Map<number, Uint32Array>();
  private readonly scales = new Map<string, LevelScale['h']>();
  private readonly members = new Map<SetId, Int16Array>();
  readonly sets = new Map<SetId, { set: RegionSet; index: RegionIndex }>();
  filter: AreaFilter = NO_FILTER;
  /** Kept rows, null when all are. */
  private mask: Uint8Array | null = null;

  get count(): number {
    return this.keys.length;
  }

  setRegions(id: SetId, set: RegionSet, index = new RegionIndex(set)): void {
    this.sets.set(id, { set, index });
    this.members.delete(id);
    if (this.filter.set === id) this.setFilter(this.filter);
  }

  /** Takes the rows over (their arrays are copied in the grid's order and the originals let go). */
  setPlaces(p: Places): void {
    const n = p.count;
    const keys = new Float64Array(n);
    for (let i = 0; i < n; i++) keys[i] = cellOf(MAX_ORDER, p.lat[i] / E7, p.lon[i] / E7);
    const perm = sortOrder(keys);
    const pick = <T extends Float64Array | Int32Array | Int16Array | Float32Array>(a: T): T => {
      const out = new (a.constructor as new (n: number) => T)(n);
      for (let i = 0; i < n; i++) out[i] = a[perm[i]];
      return out;
    };
    this.keys = pick(keys);
    this.lat = pick(p.lat);
    this.lon = pick(p.lon);
    this.cols = p.columns.map((c) => pick(c.data));
    this.country = p.country ? pick(p.country.of) : null;
    this.countryIds = p.country?.ids ?? [];
    this.places = { ...p, lat: this.lat, lon: this.lon, alt: p.alt ? pick(p.alt) : null, columns: p.columns.map((c, i) => ({ name: c.name, data: this.cols[i] })) };
    this.starts.clear();
    this.scales.clear();
    this.members.clear();
    this.setFilter(this.filter);
  }

  clear(): void {
    this.places = null;
    this.keys = new Float64Array(0);
    this.lat = this.lon = new Int32Array(0);
    this.cols = [];
    this.country = null;
    this.starts.clear();
    this.scales.clear();
    this.members.clear();
    this.mask = null;
  }

  /** Which region of a set each row lies in (-1 none), worked out once. */
  member(id: SetId): Int16Array | null {
    const have = this.members.get(id);
    if (have) return have;
    const s = this.sets.get(id);
    if (!s) return null;
    const n = this.count;
    const out = new Int16Array(n);
    if (id === 'countries' && this.country) {
      // The rows say their country themselves (sums over cells).
      const at = new Map(s.set.regions.map((r, i) => [r.id, i]));
      const to = this.countryIds.map((x) => at.get(x) ?? -1);
      for (let i = 0; i < n; i++) out[i] = this.country[i] >= 0 ? to[this.country[i]] : -1;
    } else for (let i = 0; i < n; i++) out[i] = s.index.at(this.lat[i] / E7, this.lon[i] / E7, COAST_REACH);
    this.members.set(id, out);
    return out;
  }

  setFilter(f: AreaFilter): void {
    this.filter = f;
    if (!isFiltered(f) || !this.count) {
      this.mask = null;
      return;
    }
    const n = this.count;
    const m = this.mask ?? new Uint8Array(n);
    m.fill(1);
    if (f.regions.length) {
      const set = this.sets.get(f.set);
      const of = this.member(f.set);
      if (set && of) {
        const on = new Uint8Array(set.set.regions.length + 1);
        const want = new Set(f.regions);
        set.set.regions.forEach((r, i) => (on[i + 1] = want.has(r.id) ? 1 : 0));
        for (let i = 0; i < n; i++) m[i] = on[of[i] + 1];
      } else m.fill(0);
    }
    if (f.lat) {
      const s = Math.round(Math.min(f.lat[0], f.lat[1]) * E7);
      const e = Math.round(Math.max(f.lat[0], f.lat[1]) * E7);
      for (let i = 0; i < n; i++) if (this.lat[i] < s || this.lat[i] > e) m[i] = 0;
    }
    if (f.lon && f.lon[1] - f.lon[0] < 360) {
      const wrap = (x: number) => ((((x + 180) % 360) + 360) % 360) - 180;
      const w = Math.round(wrap(f.lon[0]) * E7);
      const e = Math.round(wrap(f.lon[1]) * E7);
      if (w <= e) {
        for (let i = 0; i < n; i++) if (this.lon[i] < w || this.lon[i] > e) m[i] = 0;
      } else for (let i = 0; i < n; i++) if (this.lon[i] < w && this.lon[i] > e) m[i] = 0;
    }
    if (f.ring && f.ring.length >= 6) {
      const inside = ringTest(f.ring);
      let s = 90;
      let e = -90;
      for (let i = 1; i < f.ring.length; i += 2) {
        s = Math.min(s, f.ring[i]);
        e = Math.max(e, f.ring[i]);
      }
      for (let i = 0; i < n; i++) {
        if (!m[i]) continue;
        const la = this.lat[i] / E7;
        if (la < s || la > e || !inside(la, this.lon[i] / E7)) m[i] = 0;
      }
    }
    this.mask = m;
  }

  /** The whole kept area added up. */
  total(column: number, all = false): Tally {
    const t = emptyTally();
    const m = all ? null : this.mask;
    const d = this.cols[column];
    const n = this.count;
    for (let i = 0; i < n; i++) {
      if (m && !m[i]) continue;
      t.rows++;
      if (!d) continue;
      const v = d[i];
      if (v !== v) continue;
      t.valued++;
      t.sum += v;
      if (v < t.min) t.min = v;
      if (v > t.max) t.max = v;
    }
    return t;
  }

  /** Each region's tally, and the rows in none. */
  byRegion(id: SetId, column: number, all = false): { regions: Tally[]; none: Tally } | null {
    const s = this.sets.get(id);
    const of = this.member(id);
    if (!s || !of) return null;
    const out = s.set.regions.map(emptyTally);
    const none = emptyTally();
    const d = this.cols[column];
    const m = all ? null : this.mask;
    for (let i = 0; i < this.count; i++) {
      if (m && !m[i]) continue;
      const t = of[i] < 0 ? none : out[of[i]];
      t.rows++;
      if (!d) continue;
      const v = d[i];
      if (v !== v) continue;
      t.valued++;
      t.sum += v;
      if (v < t.min) t.min = v;
      if (v > t.max) t.max = v;
    }
    return { regions: out, none };
  }

  /** The first row of every cell of an order, and the count at the end. */
  private cellStarts(order: number): Uint32Array {
    const have = this.starts.get(order);
    if (have) {
      this.starts.delete(order);
      this.starts.set(order, have);
      return have;
    }
    const size = 4 ** (MAX_ORDER - order);
    const k = this.keys;
    const n = k.length;
    let out = new Uint32Array(Math.min(n, 12 * 4 ** order) + 1);
    let c = 0;
    let end = -1;
    for (let i = 0; i < n; i++) {
      if (k[i] < end) continue;
      out[c++] = i;
      end = (Math.floor(k[i] / size) + 1) * size;
    }
    out[c] = n;
    out = out.slice(0, c + 1);
    this.starts.set(order, out);
    if (this.starts.size > LEVELS_KEPT) this.starts.delete(this.starts.keys().next().value!);
    return out;
  }

  cellCount(order: number): number {
    return this.count ? this.cellStarts(order).length - 1 : 0;
  }

  /** The finest order at or below the asked one that has no more cells than may be drawn. */
  finest(order: number): number {
    let o = Math.max(0, Math.min(MAX_ORDER, order));
    while (o > 0 && this.count > MAX_CELLS && this.cellCount(o) > MAX_CELLS) o--;
    return o;
  }

  cells(order: number): Float64Array {
    const s = this.cellStarts(order);
    const size = 4 ** (MAX_ORDER - order);
    const out = new Float64Array(s.length - 1);
    for (let i = 0; i < out.length; i++) out[i] = Math.floor(this.keys[s[i]] / size);
    return out;
  }

  /** Per cell of an order: the measure over the kept rows (or all), NaN where none. */
  cellValues(order: number, m: Measure, all: boolean, rows?: Uint32Array): Float32Array {
    const s = this.cellStarts(order);
    const n = s.length - 1;
    const out = new Float32Array(n);
    const mask = all ? null : this.mask;
    const d = m.kind === 'count' ? null : this.cols[m.column];
    for (let c = 0; c < n; c++) {
      const e = s[c + 1];
      let cnt = 0;
      let val = 0;
      let sum = 0;
      let max = -Infinity;
      if (!mask && !d) cnt = e - s[c];
      else {
        for (let i = s[c]; i < e; i++) {
          if (mask && !mask[i]) continue;
          cnt++;
          if (!d) continue;
          const v = d[i];
          if (v !== v) continue;
          val++;
          sum += v;
          if (v > max) max = v;
        }
      }
      if (rows) rows[c] = cnt;
      out[c] = !cnt ? NaN : m.kind === 'count' ? cnt : !val ? NaN : m.kind === 'sum' ? sum : m.kind === 'avg' ? sum / val : max;
    }
    return out;
  }

  /** Lowest and full value of a measure at an order, over all rows. */
  scale(order: number, m: Measure): [number, number] {
    const key = `${order} ${m.kind} ${m.kind === 'count' ? '' : m.column}`;
    const have = this.scales.get(key);
    if (have) return have;
    const v = this.cellValues(order, m, true);
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < v.length; i++) {
      if (v[i] < lo) lo = v[i];
      if (v[i] > hi) hi = v[i];
    }
    if (!(hi >= lo)) return [0, 1];
    let top = v.length < 400 ? hi : quantile(v, TOP_SHARE);
    const base = Math.min(0, lo);
    if (!(top > base)) top = hi > base ? hi : base + 1;
    const out: [number, number] = [base, top];
    this.scales.set(key, out);
    return out;
  }

  level(order: number, height: Measure, colour: Measure): LevelValues {
    const rows = new Uint32Array(this.cellCount(order));
    const h = this.cellValues(order, height, false, rows);
    const same = colour.kind === height.kind && (colour.kind === 'count' || colour.column === height.column);
    const c = same ? h.slice() : this.cellValues(order, colour, false);
    const up = Math.max(0, order - 1);
    const spread = (m: Measure) => {
      if (order === 0) return this.cellValues(0, m, false);
      const p = this.cellValues(up, m, false);
      const a = this.cellStarts(up);
      const b = this.cellStarts(order);
      const out = new Float32Array(b.length - 1);
      let k = 0;
      for (let i = 0; i < out.length; i++) {
        while (a[k + 1] <= b[i]) k++;
        out[i] = p[k];
      }
      return out;
    };
    const ph = spread(height);
    const pc = same ? ph.slice() : spread(colour);
    const scale = { h: this.scale(order, height), c: this.scale(order, colour) };
    const parent = { h: this.scale(up, height), c: this.scale(up, colour) };
    return { order, h, c, ph, pc, rows, scale, parent };
  }
}
