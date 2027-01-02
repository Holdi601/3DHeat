/**
 * Which rounds the filter on the round number leaves in, for lists that go by round and not by row (the team debrief):
 * a from-to or single rounds (3 and 7 together).
 */

import { ROUND_NUMBER } from '../data/outcome';
import { filterIsActive } from '../render/filterTables';
import type { Dataset, FilterSpec } from '../state/types';

/** A test for a round's number; null where no filter on the rounds restricts anything. */
export function roundsWanted(d: Dataset, filters: readonly FilterSpec[]): ((round: number) => boolean) | null {
  const tests: ((round: number) => boolean)[] = [];
  for (const f of filters) {
    if ((f.kind !== 'range' && f.kind !== 'categories') || !ROUND_NUMBER.test(f.column.trim()) || !filterIsActive(d, f)) continue;
    if (f.kind === 'range') {
      tests.push((n) => n >= f.min && n <= f.max);
      continue;
    }
    // A column of words ("Round 3") says its number in them; a number column's values are the rounds themselves.
    const words = d.attrs.find((a) => a.name === f.column)?.categories;
    const ok = new Set(words ? f.allowed.map((i) => Number(/\d+/.exec(words[i] ?? '')?.[0] ?? NaN)) : f.allowed);
    tests.push((n) => ok.has(n));
  }
  return tests.length ? (n) => tests.every((test) => test(n)) : null;
}

/** Of a match's rounds the ids the filter leaves in; null where it restricts none, or there is only one round. */
export function roundsLeft(d: Dataset | null, filters: readonly FilterSpec[], rounds: readonly { id: number; label: string }[]): ReadonlySet<number> | null {
  const ok = d && rounds.length > 1 ? roundsWanted(d, filters) : null;
  return ok && new Set(rounds.filter((r) => ok(Number(r.label))).map((r) => r.id));
}
