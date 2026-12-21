/**
 * Countries, provinces or a file's own shapes coloured by a value
 * (choropleth): from a table that names them, from shapes that came with
 * values, or from the rows on the map counted per country. Here is only the
 * arithmetic; `shapesGl.ts` draws and `GlobeValues.tsx` asks.
 */

import { measured, type Measure, type SetId, type Tally } from './data';
import type { RegionInfo, ShapesMeta, TableMeta } from './dataHost';
import { rampAt, type RampId } from './ramps';

export type ValueSource = 'table' | 'shapes' | 'rows';

export interface ValueLook {
  source: ValueSource;
  /** The table's or shapes' column. */
  column: number;
  /** Which of the table's times. */
  time: number;
  /** Divide by nothing, by square kilometre, or by another column (people). */
  per: 'none' | 'area' | number;
  /** Colours in even steps of the value, or by rank: every step of colour covers as much land. */
  scale: 'even' | 'rank';
  ramp: RampId;
  /** Stand up as blocks: kilometres of the highest; 0 lies flat. */
  raised: number;
  opacity: number;
}

export const VALUE_LOOK: ValueLook = { source: 'table', column: 0, time: 0, per: 'none', scale: 'rank', ramp: 'sea', raised: 0, opacity: 0.85 };

/** Rows counted per country (`Ask.byRegion`), and what by. */
export interface RowsByRegion {
  set: SetId;
  ids: string[];
  tallies: Tally[];
  none: Tally;
  measure: Measure;
}

export interface RegionValues {
  set: SetId;
  /** A value for each region that has one. */
  of: Map<string, number>;
  /** The same, rising. */
  sorted: Float64Array;
  /** How much of the land with a value lies below each of them, 0 to 1. */
  below: Float64Array;
}

/** Each region's value. Several rows of one region (and time) are added up; a missing or empty divisor leaves the region without. */
export function regionValues(look: ValueLook, table: TableMeta | null, shapes: ShapesMeta | null, rows: RowsByRegion | null, regions: Partial<Record<SetId, RegionInfo[]>>): RegionValues | null {
  const top = new Map<string, number>();
  const under = new Map<string, number>();
  const add = (m: Map<string, number>, k: string, v: number | undefined) => {
    if (v !== undefined && v === v) m.set(k, (m.get(k) ?? 0) + v);
  };
  let set: SetId;
  if (look.source === 'table') {
    if (!table) return null;
    set = table.set;
    for (const r of table.rows) {
      if (r.time !== look.time) continue;
      add(top, r.region, r.values[look.column]);
      if (typeof look.per === 'number') add(under, r.region, r.values[look.per]);
    }
  } else if (look.source === 'shapes') {
    if (!shapes) return null;
    set = 'file';
    for (const r of shapes.regions) {
      add(top, r.id, r.values?.[shapes.columns[look.column]]);
      if (typeof look.per === 'number') add(under, r.id, r.values?.[shapes.columns[look.per]]);
    }
  } else {
    if (!rows) return null;
    set = rows.set;
    rows.ids.forEach((id, i) => {
      if (rows.tallies[i].rows) add(top, id, measured(rows.tallies[i], rows.measure.kind));
    });
  }
  if (look.per === 'area') {
    const list = regions[set];
    if (!list) return null;
    for (const r of list) under.set(r.id, r.area / 1e6);
  }
  const of = new Map<string, number>();
  for (const [k, v] of top) {
    if (look.per === 'none') of.set(k, v);
    else {
      const d = under.get(k);
      if (d) of.set(k, v / d);
    }
  }
  // Large countries fill the map and are few in a list with hundreds of islands: counted by area, the colours on the map are spread evenly.
  const areas = new Map(regions[set]?.map((r) => [r.id, r.area]));
  const order = [...of].sort((a, b) => a[1] - b[1]);
  const n = order.length;
  const sorted = Float64Array.from(order, (o) => o[1]);
  const below = new Float64Array(n);
  let sum = 0;
  for (let i = 0; i < n; ) {
    // Equal values share one colour: the middle of their run.
    let e = i;
    let land = 0;
    while (e < n && sorted[e] === sorted[i]) land += Math.max(areas.get(order[e++][0]) ?? 0, 1);
    below.fill(sum + land / 2, i, e);
    sum += land;
    i = e;
  }
  const [lo, hi] = [below[0], below[n - 1]];
  for (let i = 0; i < n; i++) below[i] = hi > lo ? (below[i] - lo) / (hi - lo) : 1;
  return { set, of, sorted, below };
}

/** Where a value is on the colours, 0 to 1. */
export function shareOf(v: number, { sorted, below }: Pick<RegionValues, 'sorted' | 'below'>, scale: ValueLook['scale']): number {
  const n = sorted.length;
  if (n < 2) return 1;
  const lo = Math.min(sorted[0], 0);
  const hi = sorted[n - 1];
  if (scale === 'even') return hi > lo ? (v - lo) / (hi - lo) : 1;
  let a = 0;
  let b = n;
  while (a < b) {
    const m = (a + b) >> 1;
    if (sorted[m] < v) a = m + 1;
    else b = m;
  }
  return below[Math.min(a, n - 1)];
}

/** Colours are drawn in this many steps, so regions of a colour go in one draw. */
export const COLOUR_STEPS = 32;

export function valueColour(share: number, ramp: RampId): [number, number, number] {
  return [...rampAt(ramp, Math.round(share * COLOUR_STEPS) / COLOUR_STEPS)] as [number, number, number];
}

/** Every block stands on a plate this thick, metres: no mountain comes through the top of a low one. */
export const PLATE = 9000;

/** Metres a region's block stands high: the plate, and on it in proportion to its value, the highest `raised` kilometres; none at or below zero. */
export const blockHeight = (v: number, sorted: Float64Array, raised: number): number => (raised > 0 && v > 0 ? PLATE + (v / sorted[sorted.length - 1]) * raised * 1000 : 0);

type Needs = { values: ValueLook | null; table: TableMeta | null; shapes: ShapesMeta | null; rowsBy: RowsByRegion | null; regions: Partial<Record<SetId, RegionInfo[]>> };
let last: { of: Needs; is: RegionValues | null } | null = null;

/** The values shown now; worked out once for everyone who asks. */
export function valuesNow(s: Needs): RegionValues | null {
  if (!s.values) return null;
  const o = last?.of;
  const v = s.values;
  const w = o?.values;
  if (o && w && o.table === s.table && o.shapes === s.shapes && o.rowsBy === s.rowsBy && o.regions === s.regions && v.source === w.source && v.column === w.column && v.time === w.time && v.per === w.per) return last!.is;
  const is = regionValues(v, s.table, s.shapes, s.rowsBy, s.regions);
  last = { of: { values: s.values, table: s.table, shapes: s.shapes, rowsBy: s.rowsBy, regions: s.regions }, is };
  return is;
}
