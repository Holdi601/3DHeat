/**
 * "Show hits that" (Display › Shots and hits in the new layout, DELTA4.md section 2): which vehicle hits keep their
 * marks, in four groups of the hit analysis' outcomes (vehicle/hits.ts OUTCOMES): killed, were critical (a module
 * destroyed or a critical hit), did damage (severe or plain damage), did nothing. A hit whose outcome the recording
 * does not say is always drawn. Kept as one number, a bit per outcome hidden (`TeamSettings.hitMarkHide`), so the
 * draw tests one bit per mark.
 */

import { OUTCOMES } from '../vehicle/hits';

export const HIT_SHOW = ['killed', 'critical', 'damage', 'nothing'] as const;
export type HitShow = (typeof HIT_SHOW)[number];

const GROUP: Record<HitShow, readonly string[]> = { killed: ['kill'], critical: ['module', 'critical'], damage: ['severe', 'damage'], nothing: ['nodamage'] };

/** The bits of a group's outcomes. */
export function groupBits(g: HitShow): number {
  let bits = 0;
  for (const o of GROUP[g]) bits |= 1 << OUTCOMES.indexOf(o as (typeof OUTCOMES)[number]);
  return bits;
}

/** Whether a group is shown under the mask. */
export const groupShown = (hide: number, g: HitShow): boolean => (hide & groupBits(g)) === 0;

/** The mask with a group shown or taken out. */
export const withGroup = (hide: number, g: HitShow, show: boolean): number => (show ? hide & ~groupBits(g) : hide | groupBits(g));
