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
import type { HitSpots } from './hitSpots';
import { closestMisses, type NearMissSet } from './model';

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

export interface MissWeights {
  /** Per row: what it adds to the heat (0: nothing; hits negative in the share). */
  weight: Float32Array;
  /** Per row: the miss distance for the distance filter (hits 0, so any range keeps them; other rows NaN). */
  distance: Float32Array;
  misses: number;
  hits: number;
}

/**
 * Each row's weight and miss distance for the near-miss heat. Hits count once each (a hit is no burst); a near miss
 * once, or its situation's closest shot for all of them: so the distance slider stays a filter of the rows.
 */
export function missWeights(d: Dataset, set: NearMissSet, o: { show: MissShow; count: MissCount; place: MissPlace; bystanders: boolean }, spots: HitSpots | null = null): MissWeights {
  const weight = new Float32Array(d.count);
  const distance = new Float32Array(d.count).fill(NaN);
  const eligible = set.misses.filter((m) => (o.bystanders || m.role !== 'bystander') && !(o.place === 'shooter' && !m.from) && !(o.place === 'impact' && !m.impact));
  const counted = o.count === 'situations' ? closestMisses(eligible) : null;
  for (const m of eligible) {
    weight[m.row] = !counted || counted.has(m) ? 1 : 0;
    distance[m.row] = m.distance;
  }
  let hits = 0;
  if (spots && o.show !== 'misses' && o.place !== 'impact') {
    const sign = o.show === 'share' ? -1 : 1;
    spots.rows.forEach((r, i) => {
      if (!Number.isFinite(spots.xyz[i * 6 + (o.place === 'shooter' ? 3 : 0)])) return;
      weight[r] += sign;
      distance[r] = 0;
      hits++;
    });
  }
  return { weight, distance, misses: eligible.length, hits };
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
 * The renderer's copy of `d` for the near-miss heat: the near misses (and the hits shown with them, `spots`) placed as
 * asked, with the weight and distance columns. `placedFrom` reuses the places of an
 * earlier copy when only the weights changed, so the rows are not sent to the GPU again.
 */
export function heatView(d: Dataset, set: NearMissSet, o: { show: MissShow; count: MissCount; place: MissPlace; bystanders: boolean }, placedFrom: HeatView | null, spots: HitSpots | null = null): HeatView {
  const w = missWeights(d, set, o, spots);
  let unplaced = 0;
  for (const m of set.misses) if ((o.place === 'shooter' && !m.from) || (o.place === 'impact' && !m.impact)) unplaced++;
  const key = placeKey(d, o.place, w.hits > 0);
  const samePlaces = placedFrom && (placedFrom.view as Dataset & { [PLACE]?: string })[PLACE] === key;
  let view: Dataset;
  if (samePlaces) view = placedFrom!.view;
  else {
    let p = placedPositions(d, set, o.place);
    if (w.hits) {
      // The hits' rows may stand at the other party (a shooter's row in the heat of the targets).
      const side = o.place === 'shooter' ? 3 : 0;
      for (let i = 0; i < spots!.rows.length; i++) {
        const r = spots!.rows[i];
        const [x, y, z] = [0, 1, 2].map((k) => spots!.xyz[i * 6 + side + k]);
        if (!Number.isFinite(x) || (x === d.px[r] && y === d.py[r] && z === d.pz[r])) continue;
        p ??= { px: d.px.slice(), py: d.py.slice(), pz: d.pz.slice(), moved: 0 };
        [p.px[r], p.py[r], p.pz[r]] = [x, y, z];
        p.moved++;
      }
    }
    view = { ...d, attrs: [...d.attrs], ...(p ? { px: p.px, py: p.py, pz: p.pz } : {}) } as Dataset;
    (view as Dataset & { [PLACE]?: string })[PLACE] = key;
  }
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
