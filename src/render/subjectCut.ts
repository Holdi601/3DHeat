/**
 * The caster's cut (FB12-M7): the level above a height is not drawn while the
 * caster films, so the players it frames stay in sight through ceilings,
 * upper floors and walls. It is the level's side of the one cut (`cut/draw.ts`,
 * every backend and the native viewport alike): everything below the height
 * stays, the data and the figures are not cut. A cut the viewer set takes
 * precedence.
 */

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
