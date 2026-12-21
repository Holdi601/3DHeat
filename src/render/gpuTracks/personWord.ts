/**
 * A key's word for a person placed by the GPU (`people.ts` reads it): apart from the store and the catalogue, so the
 * lean overlay's decode workers (`overlay/lean/scan.ts`) can write it without loading them.
 */

import { AIM_STEP, gaitStride, speedQ, SPEED_STEPS } from '../../figures/personRig';
import type { PersonNow } from '../../figures/personMotion';

/** The stride phase, the stance, on the back, stepping back into this key, in the air, lean, aim pitch. */
export function packPerson(n: PersonNow, back: boolean, pitch: number): number {
  const phase = Math.floor((n.phase - Math.floor(n.phase)) * 1024) & 1023;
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
