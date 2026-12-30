/** How far a difference can be trusted, for the Compare window: Student's t, and the words for a size. No dataset, no DOM. */

import { betaInc } from '../insights/stats';

/** Two-sided p of Student's t with `dof` degrees of freedom. */
export function studentP(t: number, dof: number): number {
  if (!Number.isFinite(t)) return Number.isNaN(t) ? NaN : 0;
  if (!(dof > 0)) return NaN;
  return Math.min(1, betaInc(dof / 2, 0.5, dof / (dof + t * t)));
}

export type EffectWord = 'tiny' | 'small' | 'medium' | 'large';

/** Cohen's usual steps. */
export function effectWord(e: number): EffectWord | null {
  if (!Number.isFinite(e)) return null;
  const a = Math.abs(e);
  return a < 0.2 ? 'tiny' : a < 0.5 ? 'small' : a < 0.8 ? 'medium' : 'large';
}

/** From this q down a difference is called clear. */
export const CLEAR_Q = 0.05;

/** Of the differences called clear, about how many may be chance: the largest q among them, times how many they are. */
export function falseFinds(qs: Iterable<number>): { clear: number; chance: number } {
  let clear = 0;
  let worst = 0;
  for (const q of qs)
    if (q <= CLEAR_Q) {
      clear++;
      worst = Math.max(worst, q);
    }
  return { clear, chance: clear * worst };
}

/** The few-moments mark: less than this many moments, or matches, says little. */
export const FEW_ROWS = 30;
export const FEW_CLUSTERS = 3;
export const isFew = (r: { rows: number; clusters: number }): boolean => r.rows < FEW_ROWS || (r.clusters > 0 && r.clusters < FEW_CLUSTERS);
