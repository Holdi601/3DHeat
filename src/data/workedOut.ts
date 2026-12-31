/**
 * Places a recording does not hold but its converter worked out: a strategy game's unit between two times its replay
 * names it, from the orders it had (StarCraft II). The converter says so in a `posFrom` column: `recorded` (or `played`,
 * by the game's own engine) is a place of the file; `order`, `between` and `held` are worked out. Such places are
 * marked wherever units are shown, and can be left out of the heat.
 */

import { personRows } from './flight';
import { ANY_MATCH, matchOfRow } from './matchRows';
import { rowReader } from './packed';
import type { AttributeColumn, Dataset, FilterSpec } from '../state/types';

/** The words for a place that is the recording's own; every other word is a guess, better or worse. */
const SURE = /^(recorded|played)?$/i;

const cache = new WeakMap<AttributeColumn, { guess: Uint8Array; ids: (row: number) => number } | null>();

function column(d: Dataset): AttributeColumn | undefined {
  return d.attrs.find((a) => a.kind === 'category' && !!a.categories && /^posFrom$/i.test(a.name.trim()));
}

/** Whether a row's place was worked out; null where the data says no such thing, or holds none. */
export function workedOutRows(d: Dataset): ((row: number) => boolean) | null {
  const a = column(d);
  if (!a) return null;
  let c = cache.get(a);
  if (c === undefined) {
    const guess = Uint8Array.from(a.categories!, (w) => (SURE.test(w.trim()) ? 0 : 1));
    cache.set(a, (c = guess.includes(1) ? { guess, ids: rowReader(a) } : null));
  }
  if (!c) return null;
  const { guess, ids } = c;
  return (row) => row >= 0 && guess[ids(row)] === 1;
}

/** The filter that leaves only the recorded places. */
export function onlyRecorded(d: Dataset): FilterSpec | null {
  const a = column(d);
  return a && workedOutRows(d) ? { kind: 'categories', column: a.name, allowed: a.categories!.flatMap((w, i) => (SURE.test(w.trim()) ? [i] : [])) } : null;
}

/**
 * Whether person `p`'s place at `t` is worked out. Between two samples it is as sure as the one it goes to: a unit
 * the replay named a second ago and that walks on by an order is already at a guess. By the rows, not by the motion
 * model's knots, which leave out every sample on a straight way. `match`: its rows of that match alone, where one is
 * said (matches loaded together run on one clock).
 */
export function workedOutAt(d: Dataset, guess: (row: number) => boolean, p: number, t: number, match = ANY_MATCH): boolean {
  const idx = personRows(d);
  if (!idx || !d.time || p < 0 || p + 1 >= idx.start.length) return false;
  const end = idx.start[p + 1];
  let lo = idx.start[p];
  let hi = end;
  if (lo >= hi || d.time[idx.rows[lo]] > t) return false;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (d.time[idx.rows[mid]] <= t) lo = mid;
    else hi = mid;
  }
  let next = lo + 1;
  if (match !== ANY_MATCH) {
    while (matchOfRow(d, idx.rows[lo]) !== match) if (--lo < idx.start[p]) return false;
    while (next < end && matchOfRow(d, idx.rows[next]) !== match) next++;
  }
  return guess(idx.rows[lo]) || (next < end && t > d.time[idx.rows[lo]] && guess(idx.rows[next]));
}
