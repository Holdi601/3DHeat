/**
 * The numbers behind the World map's charts (ui/globe/GlobeCharts.tsx),
 * counted in the data worker over the very rows the globe shows.
 *
 * Every chart shows what all other picks leave and its own pick only
 * brightens it: pick a country and the hours are that country's, while the
 * bar next to it can still be picked. The bars stand for the same measure as
 * the columns on the globe, added up from the same rows, so a chart, the
 * total and the globe always say the same.
 */

import { E7 } from './places';
import { emptyTally, type FilterPart, type GlobeData, type SetId, type Tally, type ValueId } from './data';

/** What a chart is over. */
export type ChartId = 'region' | 'lat' | ValueId;
/** Charts of paths (`TrackSet.counts`), and of a table by country, which need no rows. */
export type PathChart = 'pathType' | 'pathAirline' | 'pathHour' | 'pathHeight';
export type TableChart = 'values' | 'years';
export type AnyChart = ChartId | PathChart | TableChart;

/** Only a part of the rows, picked on the globe: a column's, or one unit's. */
export type Only = { order: number; key: number } | { category: number; value: number };

export interface ChartsAsk {
  /** The charts, and for one of words the bars it has now, to keep them where they are. */
  want: Array<{ id: ChartId; keep?: number[] }>;
  /** The number column the measure is of; -1 when rows are counted. */
  column: number;
  /** Bars are put in order of this. */
  by: 'count' | 'sum' | 'avg' | 'max';
  set: SetId;
  only: Only | null;
}

export type ChartCount =
  /** Bars of words or regions: `keys` are region ids, `index` the words' numbers. */
  | { id: ChartId; kind: 'bars'; index: number[]; keys: string[]; tallies: Tally[]; /** All that have no bar, and how many they are. */ rest: Tally; others: number }
  /** Equal steps from `lo` to `hi`; the outermost also hold what lies beyond when `below` or `above`. */
  | { id: ChartId; kind: 'steps'; lo: number; hi: number; below: boolean; above: boolean; tallies: Tally[] };

const BARS = 8;
const STEPS = 48;
const LAT_STEP = 5;

const value = (t: Tally, by: ChartsAsk['by']) => (by === 'count' ? t.rows : !t.valued ? -Infinity : by === 'sum' ? t.sum : by === 'avg' ? t.sum / t.valued : t.max);

export function addTo(t: Tally, d: ArrayLike<number> | null, i: number): void {
  t.rows++;
  if (!d) return;
  const v = d[i];
  if (v !== v) return;
  t.valued++;
  t.sum += v;
  if (v < t.min) t.min = v;
  if (v > t.max) t.max = v;
}

export function merge(a: Tally, b: Tally): void {
  a.rows += b.rows;
  a.valued += b.valued;
  a.sum += b.sum;
  if (b.min < a.min) a.min = b.min;
  if (b.max > a.max) a.max = b.max;
}

/** The steps a chart of numbers is cut into: whole numbers each for itself, a few far ones not stretching all others flat. */
export function stepsOf(d: ArrayLike<number>, steps = STEPS): { lo: number; hi: number; n: number; below: boolean; above: boolean } | null {
  let min = Infinity;
  let max = -Infinity;
  let whole = true;
  for (let i = 0; i < d.length; i++) {
    const v = d[i];
    if (v !== v || v === Infinity || v === -Infinity) continue;
    if (v < min) min = v;
    if (v > max) max = v;
    if (whole && v !== Math.floor(v)) whole = false;
  }
  if (!(max >= min)) return null;
  if (whole && max - min < 60) return { lo: min, hi: max + 1, n: max - min + 1, below: false, above: false };
  const some: number[] = [];
  const by = Math.max(1, Math.floor(d.length / 100_000));
  for (let i = 0; i < d.length; i += by) if (Number.isFinite(d[i])) some.push(d[i]);
  const a = Float64Array.from(some).sort();
  const at = (q: number) => a[Math.min(a.length - 1, Math.floor(q * a.length))];
  const low = at(0.005);
  const high = at(0.98);
  const above = max - low > 3 * (high - low) && high > low;
  const below = high - min > 3 * (high - low) && high > low;
  const lo = below ? low : min;
  const hi = above ? high : max;
  if (!(hi > lo)) return { lo, hi: lo + 1, n: 1, below, above };
  return { lo, hi, n: steps, below, above };
}

/** Counts the charts of a set of rows; what does not change with the filter is kept. */
export class ChartCounter {
  private readonly spans = new Map<ValueId, ReturnType<typeof stepsOf>>();

  constructor(private readonly data: GlobeData) {}

  private band: { lo: number; step: number; n: number } | null = null;

  /** The rows are others now. */
  clear(): void {
    this.spans.clear();
    this.band = null;
  }

  private span(id: ValueId): ReturnType<typeof stepsOf> {
    if (!this.spans.has(id)) {
      const d = this.data.numbers(id);
      this.spans.set(id, d && stepsOf(d));
    }
    return this.spans.get(id)!;
  }

  count(a: ChartsAsk): ChartCount[] {
    const g = this.data;
    const d = a.column >= 0 ? g.column(a.column) : null;
    const rows: [number, number] = a.only && 'key' in a.only ? g.rowsOf(a.only.order, a.only.key) : [0, g.count];
    const who = a.only && 'category' in a.only ? { of: g.places?.categories?.[a.only.category]?.of, value: a.only.value } : null;
    const each = (but: FilterPart, row: (i: number) => void) => g.each(but, rows, who?.of ? (i) => who.of![i] === who.value && row(i) : row);
    const out: ChartCount[] = [];
    for (const w of a.want) {
      const c = w.id === 'region' ? this.regions(a, each, d, w.keep) : w.id === 'lat' ? this.lat(each, d) : w.id[0] === 'c' ? this.words(w.id as ValueId, a, each, d, w.keep) : this.steps(w.id as ValueId, each, d);
      if (c) out.push(c);
    }
    return out;
  }

  private bars(id: ChartId, all: Tally[], names: (i: number) => string, a: ChartsAsk, keep: number[] | undefined, picked: number[]): ChartCount {
    let index = keep;
    if (!index) {
      const some = all.map((_, i) => i).filter((i) => all[i].rows);
      some.sort((x, y) => value(all[y], a.by) - value(all[x], a.by) || x - y);
      index = some.slice(0, BARS);
      // One picked keeps its bar, whatever else is filtered.
      for (const p of picked) if (all[p] && !index.includes(p)) index.push(p);
    }
    const shown = new Set(index);
    const rest = emptyTally();
    let others = 0;
    all.forEach((t, i) => {
      if (shown.has(i) || !t.rows) return;
      others++;
      merge(rest, t);
    });
    return { id, kind: 'bars', index, keys: index.map(names), tallies: index.map((i) => all[i]), rest, others };
  }

  private regions(a: ChartsAsk, each: (but: FilterPart, row: (i: number) => void) => void, d: Float64Array | null, keep?: number[]): ChartCount | null {
    const s = this.data.sets.get(a.set);
    const of = this.data.member(a.set);
    if (!s || !of) return null;
    const all = s.set.regions.map(emptyTally);
    each('region', (i) => of[i] >= 0 && addTo(all[of[i]], d, i));
    const f = this.data.filter;
    const picked = f.set === a.set ? f.regions.map((id) => s.set.regions.findIndex((r) => r.id === id)) : [];
    return this.bars('region', all, (i) => s.set.regions[i].id, a, keep, picked);
  }

  private words(id: ValueId, a: ChartsAsk, each: (but: FilterPart, row: (i: number) => void) => void, d: Float64Array | null, keep?: number[]): ChartCount | null {
    const c = this.data.places?.categories?.[Number(id.slice(1))];
    if (!c) return null;
    const all = c.labels.map(emptyTally);
    each(id, (i) => c.of[i] >= 0 && addTo(all[c.of[i]], d, i));
    const v = this.data.filter.values?.find((x) => x.id === id);
    return this.bars(id, all, (i) => c.labels[i], a, keep, v && 'of' in v ? v.of : []);
  }

  private steps(id: ValueId, each: (but: FilterPart, row: (i: number) => void) => void, d: Float64Array | null): ChartCount | null {
    const v = this.data.numbers(id);
    const s = this.span(id);
    if (!v || !s) return null;
    const tallies = Array.from({ length: s.n }, emptyTally);
    const k = s.n / (s.hi - s.lo);
    each(id, (i) => {
      const x = v[i];
      if (x !== x) return;
      addTo(tallies[Math.max(0, Math.min(s.n - 1, Math.floor((x - s.lo) * k)))], d, i);
    });
    return { id, kind: 'steps', lo: s.lo, hi: s.hi, below: s.below, above: s.above, tallies };
  }

  /** Steps of latitude from the southernmost row to the northernmost: five degrees, finer where they lie in a small part of the earth. */
  private bands(la: Int32Array): { lo: number; step: number; n: number } {
    if (this.band) return this.band;
    let s = Infinity;
    let n = -Infinity;
    for (let i = 0; i < la.length; i++) {
      if (la[i] < s) s = la[i];
      if (la[i] > n) n = la[i];
    }
    const span = (n - s) / E7;
    const step = [LAT_STEP, 1, 0.1, 0.01, 0.001, 0.0001].find((x) => span / x >= 12) ?? 0.0001;
    const lo = Math.floor(s / E7 / step + 1e-9) * step;
    const m = Math.min(60, Math.max(1, Math.ceil(n / E7 / step - lo / step + 1e-9)));
    return (this.band = { lo, step: Math.max(step, (n / E7 - lo) / m + 1e-9), n: m });
  }

  private lat(each: (but: FilterPart, row: (i: number) => void) => void, d: Float64Array | null): ChartCount | null {
    const la = this.data.places?.lat;
    if (!la?.length) return null;
    const { lo, step, n } = this.bands(la as Int32Array);
    const tallies = Array.from({ length: n }, emptyTally);
    each('lat', (i) => addTo(tallies[Math.max(0, Math.min(n - 1, Math.floor((la[i] / E7 - lo) / step)))], d, i));
    return { id: 'lat', kind: 'steps', lo, hi: lo + step * n, below: false, above: false, tallies };
  }
}
