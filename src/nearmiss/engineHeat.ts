/**
 * What the engine draws for the near-miss heat (docs/near-misses.md), asked once a frame: the renderer's copy of
 * the rows (`place.ts` `heatView`), the weight column and the distance filter. Made again only when the dataset or
 * a setting that changes the rows' places or weights changes; the distance slider is a filter (a uniform), so
 * dragging it costs no upload. Null while off, for data without near misses, or while they are being read.
 */

import type { Dataset } from '../state/types';
import type { ActiveFilter } from '../render/types';
import { useNearMiss, type NearMissState } from '../state/nearMissStore';
import { nearMissesSoon, type NearMissSet } from './model';
import { hitSpotsSoon } from './hitSpots';
import { heatView, type HeatView } from './place';

export interface NearMissHeat {
  /** The dataset the renderer is given in place of the loaded one. */
  view: Dataset;
  weight: { column: string; scale: number; signed: boolean };
  filter: ActiveFilter;
  set: NearMissSet;
  shown: HeatView;
  closer: number;
}

let last: { d: Dataset; key: string; hv: HeatView; set: NearMissSet } | null = null;

/** The "closer than" in use: the setting, else the game's near; never past the far limit. */
export function closerOf(s: Pick<NearMissState, 'closer'>, set: NearMissSet): number {
  return Math.min(s.closer ?? set.limits.near, Math.max(set.limits.far, set.limits.near));
}

export function nearMissHeat(d: Dataset | null, s: NearMissState = useNearMiss.getState()): NearMissHeat | null {
  if (!s.on || !d) return null;
  // The rows must be the page's own (a load the app's core holds keeps them there).
  if (d.px.length !== d.count) return null;
  const set = nearMissesSoon(d);
  if (!set || !set.misses.length) return null;
  // The hits beside them are worked out over the next frames: the misses alone until then.
  const spots = s.show !== 'misses' && s.place !== 'impact' ? hitSpotsSoon(d) : null;
  const o = { show: spots ? s.show : ('misses' as const), count: s.count, place: s.place, bystanders: s.bystanders };
  const key = `${o.show}|${o.count}|${o.place}|${o.bystanders}`;
  if (!last || last.d !== d || last.key !== key || last.set !== set) last = { d, key, hv: heatView(d, set, o, last && last.d === d ? last.hv : null, spots), set };
  const hv = last.hv;
  const closer = closerOf(s, set);
  return {
    view: hv.view,
    // A counted row weighs 1 (a situation's share less): the saturation that suited the rows suits this too.
    weight: { column: hv.weightColumn, scale: 1, signed: o.show === 'share' },
    filter: { column: hv.distanceColumn, kind: 'range', min: 0, max: closer, mask: null, key: `nm:${closer}:${hv.weightColumn}` },
    set,
    shown: hv,
    closer,
  };
}

/** Let the copy go (the data was unloaded). */
export function releaseNearMissHeat(): void {
  last = null;
}
