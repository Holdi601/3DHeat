/**
 * A key's word for a person placed by the GPU (`people.ts` reads it): apart from the store and the catalogue, so the
 * lean overlay's decode workers (`overlay/lean/scan.ts`) can write it without loading them.
 */

import { type RowRead } from '../../data/packed';
import { ACTION, AIM_STEP, EMPTY_HANDS, gaitStride, speedQ, SPEED_STEPS } from '../../figures/personRig';
import type { PersonNow } from '../../figures/personMotion';

/**
 * What the arms do at a key (`KEY_ACT`): 1..6 a `WEAPON` state (6 cowering), 7 hands up, 8 cuffed, 0 nothing known;
 * 9..15 a state 0..6 with hands that hold no item (`empty` + the state: `personRig.ts` `EMPTY_HANDS`, `itemAway`).
 * Four bits: the stride phase keeps the six above them (64 steps a stride).
 */
export const KEY_ACT = { surrender: 7, cuffed: 8, empty: 9 } as const;

/** The arms' state, the stride phase, the stance, on the back, stepping back into this key, in the air, lean, aim pitch. */
export function packPerson(n: PersonNow, back: boolean, pitch: number, act = 0): number {
  const phase = ((Math.floor((n.phase - Math.floor(n.phase)) * 64) & 63) << 4) | (act & 15);
  const level = Math.max(0, Math.min(126, Math.round(n.level * 63)));
  const lean = Math.max(0, Math.min(30, Math.round((Math.max(-1, Math.min(1, n.lean)) + 1) * 15)));
  const aim = Math.max(0, Math.min(126, Math.round((Number.isFinite(pitch) ? pitch : 0) / AIM_STEP) + 63));
  return (phase | (level << 10) | (n.supine ? 1 << 17 : 0) | (back ? 1 << 18 : 0) | (n.air > 0.5 ? 1 << 19 : 0) | (lean << 20) | (aim << 25)) >>> 0;
}

/**
 * A key's stance where the person is in a vehicle that is on show (`data/riders.ts`): not drawn, or they stood in its
 * roof. The largest stance is 126 (`packPerson`).
 */
export const KEY_ABOARD = 127 << 10;
export const isAboard = (word: number): boolean => (word & KEY_ABOARD) === KEY_ABOARD;

/** A person's legs where the figure is not known yet (the lean overlay), metres: a soldier's. */
export const LEAN_LEG = 0.94;

/** The strides over `way` metres in `dt` seconds, against the walk where `back` (as `people.ts` counts them between two keys). */
export function stridesBetween(way: number, dt: number, back: number): number {
  const S = way > 1e-4 ? gaitStride(speedQ(way / Math.max(1e-6, dt)) / SPEED_STEPS, LEAN_LEG) : 0;
  return S > 0 ? ((back ? -1 : 1) * way) / S : 0;
}

/**
 * The arms' state of a row for a GPU person's key (`KEY_ACT`): cuffed 8, hands up 7, else
 * the weapon state 1..6; 0 nothing known. The same order as the CPU figures (`replay.ts`: cuffed, surrender, weapon).
 */
export function keyAct(cuffed: RowRead | null, surrender: RowRead | null, weapon: ArrayLike<number> | null, row: number): number {
  if (row < 0) return 0;
  if (cuffed && cuffed(row) > 0) return KEY_ACT.cuffed;
  if (surrender && surrender(row) > 0) return KEY_ACT.surrender;
  if (!weapon) return 0;
  const w = weapon[row];
  const st = Math.min(6, w & 7);
  return w >= EMPTY_HANDS ? KEY_ACT.empty + st : st;
}

/** The arms' state of a GPU person's key as the pose word's action and progress (`keyAct`'s code); none: [0, 0]. */
export function keyActArms(code: number): [number, number] {
  if (code === KEY_ACT.cuffed) return [ACTION.cuffed, 1];
  if (code === KEY_ACT.surrender) return [ACTION.surrender, 1];
  if (code >= KEY_ACT.empty) return [ACTION.weapon, (code - KEY_ACT.empty + EMPTY_HANDS) / 63];
  return code > 0 ? [ACTION.weapon, code / 63] : [0, 0];
}
