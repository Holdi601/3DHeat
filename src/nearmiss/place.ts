/**
 * Near misses on the map heat (docs/near-misses.md): where the heat of a near miss stands - where the target was
 * (the row's own place), where the shooter was (`fromX..`), or where the shot landed (`impactX..`, short and cover
 * shots) - and what each row weighs: the misses closer than the slider, once a shot or once a situation, with the
 * hits beside them ("under fire") or against them (the share missed against hit, drawn on the two-sided ramp).
 *
 * The renderer is given these rows alone, as a load of their own (`heatView`, `data/rowPart.ts`): a near-miss row is
 * the victim's, and its track, the figures and every analysis keep the victim's place. So the graphics card takes a
 * few rows whatever the load holds, and a load the app's core holds is drawn the same as one the page built.
 */

import type { AttributeColumn, Bounds, Dataset } from '../state/types';
import type { HitSpots } from './hitSpots';
import { gather, rowPart } from '../data/rowPart';
import { closestMisses, type NearMissSet } from './model';

export type MissPlace = 'target' | 'shooter' | 'impact';
export type MissShow = 'misses' | 'underFire' | 'share';
export type MissCount = 'situations' | 'shots';

export interface MissWeights {
  /** The rows that add to the heat, rising; the rest is one entry for each of them. */
  rows: Uint32Array;
  /** What it adds (hits negative in the share). */
  weight: Float32Array;
  /** The miss distance for the distance filter (hits 0, so any range keeps them). */
  distance: Float32Array;
  misses: number;
  hits: number;
}

/** Where `row` is in `rows` (rising); it must be there. */
function placeIn(rows: Uint32Array, row: number): number {
  let lo = 0, hi = rows.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid] < row) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Each row's weight and miss distance for the near-miss heat, of the rows that add to it: what is counted, clicked or
 * read off the heat is these. Hits count once each (a hit is no burst); a near miss once, or its situation's closest
 * shot for all of them: so the distance slider stays a filter of the rows.
 */
export function missWeights(set: NearMissSet, o: { show: MissShow; count: MissCount; place: MissPlace; bystanders: boolean }, spots: HitSpots | null = null): MissWeights {
  const eligible = set.misses.filter((m) => (o.bystanders || m.role !== 'bystander') && !(o.place === 'shooter' && !m.from) && !(o.place === 'impact' && !m.impact));
  const closest = o.count === 'situations' ? closestMisses(eligible) : null;
  const counted = closest ? eligible.filter((m) => closest.has(m)) : eligible;
  const withHits = spots && o.show !== 'misses' && o.place !== 'impact';
  // The hits that have a place of the kind asked for, with several on a row counted each.
  const hitRows = withHits ? spots.rows.filter((_, i) => Number.isFinite(spots.xyz[i * 6 + (o.place === 'shooter' ? 3 : 0)])) : new Uint32Array(0);
  const all = new Uint32Array(counted.length + hitRows.length);
  counted.forEach((m, i) => (all[i] = m.row));
  all.set(hitRows, counted.length);
  all.sort();
  let n = 0;
  for (let i = 0; i < all.length; i++) if (i === 0 || all[i] !== all[i - 1]) all[n++] = all[i];
  const rows = all.slice(0, n);
  const weight = new Float32Array(n);
  const distance = new Float32Array(n);
  for (const m of counted) {
    const k = placeIn(rows, m.row);
    weight[k] = 1;
    distance[k] = m.distance;
  }
  const sign = o.show === 'share' ? -1 : 1;
  for (const r of hitRows) {
    const k = placeIn(rows, r);
    weight[k] += sign;
    distance[k] = 0;
  }
  return { rows, weight, distance, misses: eligible.length, hits: hitRows.length };
}

/** The columns the renderer's copy carries (never in the dataset the rest of the app sees). */
export const WEIGHT_COLUMN = '\u0000nearmiss.weight';
export const DISTANCE_COLUMN = '\u0000nearmiss.distance';

export interface HeatView {
  /** The rows that add to the heat, placed, with the two columns: a part of the dataset (`rowPart`). */
  view: Dataset;
  /** The two columns' names (new ones each time: the renderer uploads columns by name). */
  weightColumn: string;
  distanceColumn: string;
  misses: number;
  hits: number;
  /** Near misses that have no place of the kind asked for (no shooter place, no impact): left out. */
  unplaced: number;
}

/** The places the near-miss heat stands at with this distance, a call of `each` a row that adds to it. */
export function eachPlace(h: HeatView, closer: number, each: (x: number, y: number, z: number) => void): void {
  const at = h.view.attrs.find((a) => a.name === h.distanceColumn)?.data;
  if (!at) return;
  const { px, py, pz } = h.view;
  for (let r = 0; r < at.length; r++) if (at[r] <= closer && Number.isFinite(px[r]) && Number.isFinite(py[r]) && Number.isFinite(pz[r])) each(px[r], py[r], pz[r]);
}

/** The box round those places, `least` world units wide and deep at least; null without any. */
export function heatBox(h: HeatView, closer: number, least = 0): Bounds | null {
  const b: Bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
  eachPlace(h, closer, (x, y, z) => {
    b.minX = Math.min(b.minX, x); b.maxX = Math.max(b.maxX, x);
    b.minY = Math.min(b.minY, y); b.maxY = Math.max(b.maxY, y);
    b.minZ = Math.min(b.minZ, z); b.maxZ = Math.max(b.maxZ, z);
  });
  if (b.minX > b.maxX) return null;
  const dx = Math.max(0, least - (b.maxX - b.minX)) / 2, dz = Math.max(0, least - (b.maxZ - b.minZ)) / 2;
  return { ...b, minX: b.minX - dx, maxX: b.maxX + dx, minZ: b.minZ - dz, maxZ: b.maxZ + dz };
}

let serial = 0;

/** The rows of `d` that add to the near-miss heat: the near misses (and the hits shown with them, `spots`) placed as asked, with the weight and distance columns. */
export function heatView(d: Dataset, set: NearMissSet, o: { show: MissShow; count: MissCount; place: MissPlace; bystanders: boolean }, spots: HitSpots | null = null): HeatView {
  const w = missWeights(set, o, spots);
  const { rows } = w;
  const px = gather(d.px, rows), py = gather(d.py, rows), pz = gather(d.pz, rows);
  const put = (row: number, x: number, y: number, z: number) => {
    const k = placeIn(rows, row);
    if (rows[k] === row) [px[k], py[k], pz[k]] = [x, y, z];
  };
  let unplaced = 0;
  if (o.place !== 'target')
    for (const m of set.misses) {
      const p = o.place === 'shooter' ? m.from : m.impact;
      if (p) put(m.row, ...p);
      else unplaced++;
    }
  if (w.hits) {
    // The hits' rows may stand at the other party (a shooter's row in the heat of the targets).
    const side = o.place === 'shooter' ? 3 : 0;
    const at = spots!.xyz;
    for (let i = 0; i < spots!.rows.length; i++) {
      const k = i * 6 + side;
      if (Number.isFinite(at[k])) put(spots!.rows[i], at[k], at[k + 1], at[k + 2]);
    }
  }
  const id = ++serial;
  const weightColumn = `${WEIGHT_COLUMN}.${id}`, distanceColumn = `${DISTANCE_COLUMN}.${id}`;
  const num = (name: string, data: Float32Array): AttributeColumn => {
    let min = Infinity, max = -Infinity;
    for (const v of data) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
    return { name, kind: 'number', data, min: min === Infinity ? 0 : min, max: max === -Infinity ? 0 : max };
  };
  const view = rowPart(d, rows, { px, py, pz, attrs: [num(weightColumn, w.weight), num(distanceColumn, w.distance)] });
  return { view, weightColumn, distanceColumn, misses: w.misses, hits: w.hits, unplaced };
}
