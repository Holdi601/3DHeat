/**
 * Two rounds against each other in the heat: the difference split by the
 * round's number, one round on + and the other on −, and the step there from
 * a second round laid over the one watched (`ui/docks/ghost.ts`). With several
 * matches loaded a round is that round of each; from Match only the match
 * watched is counted.
 */

import { roundNumberColumn } from '../data/outcome';
import { useStore } from '../state/store';
import type { Dataset, SplitRule } from '../state/types';
import { matchesOf } from './matches';

/** The numbers a round can have here, and the column they are in; null where there are not two rounds to compare. */
export function roundsToCompare(ds: Pick<Dataset, 'attrs'> | null): { column: string; first: number; last: number } | null {
  const c = ds && roundNumberColumn(ds);
  if (!c || c.kind === 'category' || !(c.max > c.min)) return null;
  return { column: c.name, first: Math.ceil(c.min), last: Math.floor(c.max) };
}

export const roundRule = (column: string, a: number, b: number): SplitRule => ({ kind: 'range', column, positive: [a, a], negative: [b, b] });

/** The two rounds the split in force sets against each other, or null for any other split. */
export function roundsOfSplit(split: SplitRule, ds: Pick<Dataset, 'attrs'> | null): [number, number] | null {
  if (split.kind !== 'range' || split.positive[0] !== split.positive[1] || split.negative[0] !== split.negative[1]) return null;
  return roundsToCompare(ds)?.column === split.column ? [split.positive[0], split.negative[0]] : null;
}

/** Sets round `a` against round `b`, each by its own rows: a long round is not hotter for being long. */
export function splitByRounds(ds: Dataset, a: number, b: number): boolean {
  const c = roundsToCompare(ds);
  if (!c) return false;
  const s = useStore.getState();
  s.setSplit(roundRule(c.column, a, b));
  s.patchHeat({ splitRate: false, splitShares: true, splitPer: 'rows' });
  return true;
}

/** From Match to the heat: the two rounds of the match watched, over their whole length. */
export function compareRounds(ds: Dataset, match: string, a: number, b: number): boolean {
  if (!splitByRounds(ds, a, b)) return false;
  const s = useStore.getState();
  const set = matchesOf(ds);
  const one = set.entries.find((e) => e.id === match);
  // Played were the rounds of one session: the heat counts both of them, and no other match's.
  let session = -1;
  if (one && set.via === 'column' && set.entries.length > 1) {
    s.setFilters([...s.filters.filter((f) => !(f.kind === 'categories' && f.column === set.column)), { kind: 'categories', column: set.column!, allowed: [one.index] }]);
  } else if (one && set.via === 'session' && set.entries.length > 1) session = one.index;
  s.patchTeam({ session });
  s.setPlaying(false);
  s.patchTimeline({ mode: 'all' });
  s.setMode('heat-difference');
  return true;
}
