/**
 * Near misses on the map heat (docs/near-misses.md): where the heat of a near miss stands - where the target was
 * (the row's own place), where the shooter was (`fromX..`), or where the shot landed (`impactX..`, short and cover
 * shots) - and what each row weighs: the misses closer than the slider, once a shot or once a situation, with the
 * hits beside them ("under fire") or against them (the share missed against hit, drawn on the two-sided ramp).
 *
 * Only the renderer's copy of the rows moves (`heatView`): a near-miss row is the victim's, and its track, the
 * figures and every analysis keep the victim's place.
 */

import type { AttributeColumn, Dataset } from '../state/types';
import { CANON } from '../data/canonical';
import { dataToWorld } from '../render/pose';
import { situationWeight, type NearMissSet } from './model';
import { rowReader } from '../data/packed';

export type MissPlace = 'target' | 'shooter' | 'impact';
export type MissShow = 'misses' | 'underFire' | 'share';
export type MissCount = 'situations' | 'shots';

export interface Placed {
  px: Float32Array;
  py: Float32Array;
  pz: Float32Array;
  /** Rows moved. */
  moved: number;
}

/**
 * The rows' places with the near misses moved to the shooter or the impact; null for the target (nothing moves).
 * A near miss without that place gets NaN, and weighs nothing (`missWeights`).
 */
export function placedPositions(d: Dataset, set: NearMissSet, place: MissPlace): Placed | null {
  if (place === 'target' || !set.misses.length) return null;
  const px = d.px.slice(), py = d.py.slice(), pz = d.pz.slice();
  let moved = 0;
  for (const m of set.misses) {
    const p = place === 'shooter' ? m.from : m.impact;
    if (p) {
      px[m.row] = p[0];
      py[m.row] = p[1];
      pz[m.row] = p[2];
      moved++;
    } else px[m.row] = py[m.row] = pz[m.row] = NaN;
  }
  return { px, py, pz, moved };
}

/** Event types (the canonical column's kinds) that are a hit on the row's own person. */
const HIT_KINDS = new Set(['hit', 'damage']);

/** Whether a row's place can be moved to its shooter: the hits' shooter columns. */
function shooterPlaceOf(d: Dataset): ((r: number) => [number, number, number] | null) | null {
  const col = (n: string) => d.attrs.find((a) => a.name.toLowerCase() === n.toLowerCase() && a.kind === 'number')?.data as Float32Array | undefined;
  for (const [a, b, c] of [['fromX', 'fromY', 'fromZ'], ['attackerX', 'attackerY', 'attackerZ']]) {
    const x = col(a), y = col(b), z = col(c);
    if (x && y && z)
      return (r) => {
        if (!Number.isFinite(x[r]) || !Number.isFinite(y[r]) || !Number.isFinite(z[r])) return null;
        const w = dataToWorld({ x: x[r], y: y[r], z: z[r] }, d.axes);
        return [w.x, w.y, w.z];
      };
  }
  return null;
}

export interface MissWeights {
  /** Per row: what it adds to the heat (0: nothing; hits negative in the share). */
  weight: Float32Array;
  /** Per row: the miss distance for the distance filter (hits 0, so any range keeps them; other rows NaN). */
  distance: Float32Array;
  misses: number;
  hits: number;
  /** Rows of the hits (where the hits shown are), to move them with the misses (`heatView`). */
  hitRows: Uint32Array;
}

/**
 * Each row's weight and miss distance for the near-miss heat. Hits count once each (a hit is no burst);
 * a near miss once, or a share of its situation.
 */
export function missWeights(d: Dataset, set: NearMissSet, o: { show: MissShow; count: MissCount; place: MissPlace; bystanders: boolean }): MissWeights {
  const weight = new Float32Array(d.count);
  const distance = new Float32Array(d.count).fill(NaN);
  let misses = 0;
  for (const m of set.misses) {
    if (!o.bystanders && m.role === 'bystander') continue;
    if (o.place === 'shooter' && !m.from) continue;
    if (o.place === 'impact' && !m.impact) continue;
    weight[m.row] = o.count === 'situations' ? situationWeight(set, m) : 1;
    distance[m.row] = m.distance;
    misses++;
  }
  const hitRows: number[] = [];
  if (o.show !== 'misses' && o.place !== 'impact') {
    const ev = d.attrs.find((a) => a.name === CANON.event && a.kind === 'category');
    if (ev?.categories) {
      const isHit = ev.categories.map((c) => HIT_KINDS.has(c));
      const ids = rowReader(ev);
      const sign = o.show === 'share' ? -1 : 1;
      for (let r = 0; r < d.count; r++) {
        if (!isHit[ids(r)]) continue;
        weight[r] = sign;
        distance[r] = 0;
        hitRows.push(r);
      }
    }
  }
  return { weight, distance, misses, hits: hitRows.length, hitRows: Uint32Array.from(hitRows) };
}

/** The columns the renderer's copy carries (never in the dataset the rest of the app sees). */
export const WEIGHT_COLUMN = '\u0000nearmiss.weight';
export const DISTANCE_COLUMN = '\u0000nearmiss.distance';

export interface HeatView {
  /** The renderer's copy: the dataset with the rows placed and the two columns added. */
  view: Dataset;
  /** The weight column's name this time (a new name each time the weights change: the renderer uploads columns by name). */
  weightColumn: string;
  distanceColumn: string;
  misses: number;
  hits: number;
  /** Near misses that have no place of the kind asked for (no shooter place, no impact): left out. */
  unplaced: number;
}

let serial = 0;

/**
 * The renderer's copy of `d` for the near-miss heat: the near misses (and the hits shown with them, where their
 * shooter is written) placed as asked, with the weight and distance columns. `placedFrom` reuses the places of an
 * earlier copy when only the weights changed, so the rows are not sent to the GPU again.
 */
export function heatView(d: Dataset, set: NearMissSet, o: { show: MissShow; count: MissCount; place: MissPlace; bystanders: boolean }, placedFrom: HeatView | null): HeatView {
  const w = missWeights(d, set, o);
  let unplaced = 0;
  for (const m of set.misses) if ((o.place === 'shooter' && !m.from) || (o.place === 'impact' && !m.impact)) unplaced++;
  const key = placeKey(d, o.place, o.place === 'shooter' && w.hits > 0);
  const samePlaces = placedFrom && (placedFrom.view as Dataset & { [PLACE]?: string })[PLACE] === key;
  let view: Dataset;
  if (samePlaces) view = placedFrom!.view;
  else {
    const p = placedPositions(d, set, o.place);
    if (p && o.place === 'shooter' && w.hits) {
      // The hits shown with the misses stand at their shooter too, where the data says who stood where.
      const at = shooterPlaceOf(d);
      for (const r of w.hitRows) {
        const s = at?.(r) ?? null;
        if (s) [p.px[r], p.py[r], p.pz[r]] = s;
        else p.px[r] = p.py[r] = p.pz[r] = NaN;
      }
    }
    view = { ...d, attrs: [...d.attrs], ...(p ? { px: p.px, py: p.py, pz: p.pz } : {}) } as Dataset;
    (view as Dataset & { [PLACE]?: string })[PLACE] = key;
  }
  // Rows whose place is NaN weigh nothing (they would draw nowhere).
  if (o.place !== 'target') for (let r = 0; r < d.count; r++) if (w.weight[r] !== 0 && !Number.isFinite(view.px[r])) w.weight[r] = 0;
  const id = ++serial;
  const weightColumn = `${WEIGHT_COLUMN}.${id}`;
  const keep = view.attrs.filter((a) => !a.name.startsWith(WEIGHT_COLUMN) && a.name !== DISTANCE_COLUMN);
  const num = (name: string, data: Float32Array): AttributeColumn => {
    let min = Infinity, max = -Infinity;
    for (let i = 0; i < data.length; i++) {
      const v = data[i];
      if (v === v) {
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    return { name, kind: 'number', data, min: min === Infinity ? 0 : min, max: max === -Infinity ? 0 : max };
  };
  keep.push(num(weightColumn, w.weight), num(DISTANCE_COLUMN, w.distance));
  // The copy's own list: the dataset the app sees keeps its columns.
  view.attrs.length = 0;
  view.attrs.push(...keep);
  return { view, weightColumn, distanceColumn: DISTANCE_COLUMN, misses: w.misses, hits: w.hits, unplaced };
}

const PLACE = Symbol('nearmiss.place');
const ids = new WeakMap<Dataset, number>();
let nextId = 0;
function placeKey(d: Dataset, place: MissPlace, hitsMoved: boolean): string {
  let id = ids.get(d);
  if (id === undefined) ids.set(d, (id = ++nextId));
  return `${id}:${place}:${hitsMoved ? 1 : 0}`;
}
