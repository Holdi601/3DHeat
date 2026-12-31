/**
 * Label rules per kind of object, as Tacview sets its labels apart for the
 * selected objects and the rest: which rule a unit's label follows, what it
 * shows, and where it stands when labels would cover each other.
 */

import type { Dataset } from '../../state/types';
import { labelFieldsFor, type LabelCategory, type LabelRule } from '../../state/replayStore';
import { unitCategory } from './objectType';
import type { Unit } from './units';

/** The rule a unit's label follows: the units in question have their own, then weapons, AI, and each kind of object. */
export function labelCategory(d: Dataset, u: Unit, inQuestion: boolean): LabelCategory {
  if (inQuestion) return 'selected';
  if (u.kind === 'weapon') return 'weapon';
  if (u.kind === 'ai') return 'ai';
  return unitCategory(d, u);
}

/** The fields a rule shows: its own, else the ones chosen for every unit. */
export function ruleFields(d: Dataset, rule: LabelRule, chosen: string[] | null, category?: 'air' | 'ground' | 'sea' | 'weapon'): string[] {
  return rule.fields ?? labelFieldsFor(d, chosen, category);
}

/**
 * Where a label stands in the queue for space: the followed unit first, the
 * selected one, the measured pair and the target, then by the rule's priority
 * (5 first). Lower goes first.
 */
export function labelRank(special: 0 | 1 | 2 | null, priority: number): number {
  return special !== null ? special : 3 + (5 - Math.max(1, Math.min(5, priority)));
}

/**
 * Labels that carry the line of what acts on their unit now (field 'influences'), beside the followed, selected and paired
 * units' (rank 0-2): the nearest few in view. On every label a crowded scene became a wall of names (24 ships: wide
 * labels, some left out).
 */
export const NEAR_SIGNS = 3;

/** Whether a label carries that line; `near`: labels in view of rank 3 or more before it, nearest first. */
export function labelSigns(rank: number, onScreen: boolean, near: number): boolean {
  return rank <= 2 || (onScreen && near < NEAR_SIGNS);
}

/** Where a label goes beside its unit, in the order tried: above, right, left, below, above right, above left. */
export function spotDx(spot: number, w: number, m: number): number {
  return spot === 0 || spot === 3 ? -w / 2 : spot === 1 ? m + 2 : spot === 2 ? -w - m - 2 : spot === 4 ? m : -w - m;
}
export function spotDy(spot: number, h: number, m: number): number {
  return spot === 0 ? -h - m : spot === 1 || spot === 2 ? -h / 2 : spot === 3 ? m : -h - m * 0.7;
}

/**
 * The first of those spots no label placed before covers; -1 where there is none, and the label is left out. The
 * followed unit's is always above it. The selected one's is always shown: above its unit where no spot is free.
 */
export function labelSpot(rank: number, declutter: boolean, placed: { covers(x0: number, y0: number, x1: number, y1: number): boolean }, px: number, py: number, w: number, h: number, m: number): number {
  if (!declutter || rank === 0) return 0;
  for (let spot = 0; spot < 6; spot++) {
    const x = px + spotDx(spot, w, m);
    const y = py + spotDy(spot, h, m);
    if (!placed.covers(x, y, x + w, y + h)) return spot;
  }
  return rank === 1 ? 0 : -1;
}
