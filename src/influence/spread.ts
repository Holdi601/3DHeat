/**
 * A volley's spread with and without what was on (World of Warships first): the game's own spread factors of the
 * shooter's influences on its shots and of the target's on shots fired at it, multiplied. The gun's spread is from
 * the game files (the converter's `dispH` / `dispV`); with the factors it is worked out, not measured. What was
 * measured is the shells' own spread in the volley (`measuredSpread`), kept apart.
 */

import type { InfluenceSet } from './store';
import { shotInfluences } from './store';
import type { InfluenceSpan } from './types';

export interface SpreadWith {
  /** The factors multiplied: 1 when nothing on changed the spread by a known amount. */
  factor: number;
  /** The influences that gave a factor. */
  by: InfluenceSpan[];
  /** Influences on the spread whose size is not known: the worked-out spread leaves them out. */
  unsized: InfluenceSpan[];
}

const SPREAD = new Set(['spread']);

/** The spread factor at a shot of `shooter` at `target` at `t` (session `session`). */
export function spreadWith(set: InfluenceSet, session: number, shooter: number, target: number, t: number): SpreadWith {
  const { own, incoming } = shotInfluences(set, session, shooter, target, t);
  let factor = 1;
  const by: InfluenceSpan[] = [];
  const unsized: InfluenceSpan[] = [];
  const seen = new Set<string>();
  for (const s of [...own, ...incoming]) {
    // One line per item: the same item twice (merged recordings, a repeated row) multiplies once.
    const key = `${s.id}|${s.on}|${s.by}`;
    if (seen.has(key)) continue;
    let sized = false;
    let touches = false;
    for (const c of s.changes) {
      if (!SPREAD.has(c.what)) continue;
      touches = true;
      if (c.factor !== undefined && Number.isFinite(c.factor) && c.factor > 0) {
        factor *= c.factor;
        sized = true;
      }
    }
    if (!touches) continue;
    seen.add(key);
    (sized ? by : unsized).push(s);
  }
  return { factor, by, unsized };
}

/**
 * The shells' measured spread across the line of fire: the farthest shell end from the volley's centre, metres, and
 * how many ends it is from. NaN without two ends or without the gun's spread to scale by. `right` is the line of
 * fire's right hand (world, level); world units turn into metres as the gun's spread does (`dispH` over
 * `ellipseSide`).
 */
export function measuredSpread(v: { aim: readonly number[]; right: readonly [number, number]; dispH: number; ellipseSide: number; ends: readonly { at: readonly number[] }[] }): { side: number; ends: number } {
  const perWorld = v.dispH / v.ellipseSide;
  if (v.ends.length < 2 || !(perWorld > 0) || !Number.isFinite(perWorld)) return { side: NaN, ends: v.ends.length };
  let most = 0;
  for (const e of v.ends) {
    const s = Math.abs((e.at[0] - v.aim[0]) * v.right[0] + (e.at[2] - v.aim[2]) * v.right[1]);
    if (s > most) most = s;
  }
  return { side: most * perWorld, ends: v.ends.length };
}
