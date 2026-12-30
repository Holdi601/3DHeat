/**
 * A key's word for a person placed by the GPU (`people.ts` reads it): apart from the store and the catalogue, so the
 * lean overlay's decode workers (`overlay/lean/scan.ts`) can write it without loading them.
 */

import { ACTION, AIM_STEP, gaitStride, speedQ, SPEED_STEPS } from '../../figures/personRig';
import type { PersonNow } from '../../figures/personMotion';

/**
 * What the arms do at a key (`KEY_ACT`): 1..5 a `WEAPON` state, 6 hands up, 7 cuffed, 0 nothing known. Three bits:
 * the stride phase keeps the seven above them (128 steps a stride).
 */
export const KEY_ACT = { surrender: 6, cuffed: 7 } as const;

/** The arms' state, the stride phase, the stance, on the back, stepping back into this key, in the air, lean, aim pitch. */
export function packPerson(n: PersonNow, back: boolean, pitch: number, act = 0): number {
  const phase = ((Math.floor((n.phase - Math.floor(n.phase)) * 128) & 127) << 3) | (act & 7);
  const level = Math.max(0, Math.min(126, Math.round(n.level * 63)));
  const lean = Math.max(0, Math.min(30, Math.round((Math.max(-1, Math.min(1, n.lean)) + 1) * 15)));
  const aim = Math.max(0, Math.min(126, Math.round((Number.isFinite(pitch) ? pitch : 0) / AIM_STEP) + 63));
  return (phase | (level << 10) | (n.supine ? 1 << 17 : 0) | (back ? 1 << 18 : 0) | (n.air > 0.5 ? 1 << 19 : 0) | (lean << 20) | (aim << 25)) >>> 0;
}

/** A person's legs where the figure is not known yet (the lean overlay), metres: a soldier's. */
export const LEAN_LEG = 0.94;

/** The strides over `way` metres in `dt` seconds, against the walk where `back` (as `people.ts` counts them between two keys). */
export function stridesBetween(way: number, dt: number, back: number): number {
  const S = way > 1e-4 ? gaitStride(speedQ(way / Math.max(1e-6, dt)) / SPEED_STEPS, LEAN_LEG) : 0;
  return S > 0 ? ((back ? -1 : 1) * way) / S : 0;
}

/**
 * The arms' state of a row for a GPU person's key (`KEY_ACT`): cuffed 7, hands up 6, else
 * the weapon state 1..5; 0 nothing known. The same order as the CPU figures (`replay.ts`: cuffed, surrender, weapon).
 */
export function keyAct(cuffed: ArrayLike<number> | null, surrender: ArrayLike<number> | null, weapon: ArrayLike<number> | null, row: number): number {
  if (row < 0) return 0;
  if (cuffed && cuffed[row] > 0) return 7;
  if (surrender && surrender[row] > 0) return 6;
  return weapon ? weapon[row] & 7 : 0;
}

/** The arms' state of a GPU person's key as the pose word's action and progress (`keyAct`'s code); none: [0, 0]. */
export function keyActArms(code: number): [number, number] {
  if (code === 7) return [ACTION.cuffed, 1];
  if (code === 6) return [ACTION.surrender, 1];
  return code > 0 ? [ACTION.weapon, code / 63] : [0, 0];
}
