/**
 * The caster's cut (FB12-M7): the level above a height is not drawn while the
 * caster films, so the players it frames stay in sight through ceilings,
 * upper floors and walls. It rides on the slice the level shaders already
 * test (`SliceDraw`, every backend and the native viewport alike): a slab on
 * the height axis from far below to the cut, the rest removed, the data and
 * the figures not cut. A slice the viewer set takes precedence.
 */

import type { SliceSettings } from '../state/store';
import type { SliceDraw } from './types';

/** Far below anything: the slab's floor when only its top cuts. */
const FLOOR = -1e30;

/** The slice to draw: the viewer's own when on, else the caster's cut at `cut` (world height), else none. */
export function sliceDrawFor(sl: Pick<SliceSettings, 'enabled' | 'axis' | 'center' | 'thickness' | 'outsideOpacity' | 'clipHeat'>, cut: number | null): SliceDraw | null {
  if (sl.enabled) {
    return {
      axis: sl.axis === 'x' ? 0 : sl.axis === 'y' ? 1 : 2,
      min: sl.center - sl.thickness * 0.5,
      max: sl.center + sl.thickness * 0.5,
      outside: Math.max(0, Math.min(1, sl.outsideOpacity)),
      clipHeat: sl.clipHeat,
    };
  }
  if (cut === null || !Number.isFinite(cut)) return null;
  return { axis: 1, min: FLOOR, max: cut, outside: 0, clipHeat: false };
}

/** Metres above the lowest filmed unit's feet the level is cut: a person's chest, so walls stop below the head. */
export const CUT_ABOVE_M = 1.3;

/**
 * Where the caster cuts, world units: just above the lowest of the units it
 * films, so every one of them is in sight (one higher up stands over a floor
 * cut away beneath it rather than behind one left above the other). Null
 * with none placed.
 */
export function cutHeight(feet: readonly number[], unitsPerMetre: number): number | null {
  let low = Infinity;
  for (const y of feet) if (Number.isFinite(y) && y < low) low = y;
  return Number.isFinite(low) ? low + CUT_ABOVE_M * unitsPerMetre : null;
}

/** The cut eased toward its new height, so it moves with the units rather than jumping a floor at a cut of the shot. */
export function easeCut(now: number | null, target: number | null, dt: number, unitsPerMetre: number): number | null {
  if (target === null) return null;
  if (now === null || Math.abs(target - now) > 30 * unitsPerMetre) return target;
  return now + (target - now) * Math.min(1, dt * 4);
}
