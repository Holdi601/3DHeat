/**
 * Lays several recordings of one match on the first one's clock (docs/same-match.md). Each is lined up with the first,
 * or, where the two never overlap, with one that is lined up already.
 */

import { align, spanOf, type Alignment } from './align';
import type { Recording, TableFacts } from './facts';
import { pairPeople, type Pairing } from './people';
import { roundTimes, type TimeMap } from './rounds';

export interface Laid {
  rec: Recording;
  /** Against the first recording; null for the first itself. */
  align: Alignment | null;
  times: TimeMap;
  /** Who is who, against each recording before it. */
  pairs: Pairing[];
}

export const STILL: TimeMap = { of: (t) => t, straight: true, moved: 0, rounds: new Map() };

/** A recording's facts with its times on the first one's clock. */
export function onClock(f: TableFacts, times: TimeMap): TableFacts {
  return times === STILL ? f : { ...f, time: f.time.map((t) => times.of(t)) };
}

const FLAT = { offset: 0, rate: 1 };

/** The order recordings are laid together in: the one that ran longest first, its clock and its document are the match's. */
export function layOrder(recs: readonly Recording[]): number[] {
  const len = recs.map((r) => {
    const [a, b] = spanOf(r.facts);
    return b - a;
  });
  return recs.map((_, i) => i).sort((i, j) => (Math.abs(len[i] - len[j]) > 5 ? len[j] - len[i] : 0) || recs[j].facts.rows - recs[i].facts.rows || (recs[i].key < recs[j].key ? -1 : recs[i].key > recs[j].key ? 1 : i - j));
}

/**
 * All of them in order (`layOrder` first). `byHand`: seconds a recording's zero is after the first one's zero, by key,
 * where the user set it. Null at a place: that recording could not be lined up with any.
 */
export function layTogether(recs: readonly Recording[], byHand: ReadonlyMap<string, number> = new Map()): (Laid | null)[] {
  const out: (Laid | null)[] = recs.map(() => null);
  out[0] = { rec: recs[0], align: null, times: STILL, pairs: [] };
  const facts: (TableFacts | null)[] = recs.map((r, i) => (i ? null : r.facts));
  const place = (i: number, j: number, fit: Alignment): void => {
    const times = roundTimes(facts[j]!, recs[i].facts, fit);
    facts[i] = onClock(recs[i].facts, times);
    out[i] = { rec: recs[i], align: fit, times, pairs: [] };
  };
  recs.forEach((r, i) => {
    const set = byHand.get(r.key);
    if (i && set !== undefined) place(i, 0, { offset: set - (byHand.get(recs[0].key) ?? 0), rate: 1, sure: 0.5, by: 'hand', events: 0, of: 0, apart: null, people: 0 });
  });
  // Against the first, then against each that found its place: none is asked twice.
  const asked = new Set<number>();
  for (let j = 0; j >= 0; j = recs.findIndex((_, k) => facts[k] !== null && !asked.has(k))) {
    asked.add(j);
    for (let i = 1; i < recs.length; i++) {
      if (facts[i]) continue;
      const real = j === 0 && recs[0].started !== null && recs[i].started !== null ? recs[i].started! - recs[0].started! : null;
      const fit = align(facts[j]!, recs[i].facts, real);
      // Against a later one, that one's uncertainty comes on top.
      if (fit) place(i, j, { ...fit, sure: Math.hypot(fit.sure, out[j]!.align?.sure ?? 0) });
    }
  }
  for (let i = 1; i < recs.length; i++)
    if (out[i]) for (let j = 0; j < i; j++) out[i]!.pairs[j] = facts[j] ? pairPeople(facts[j]!, facts[i]!, FLAT, recs[j].recorder, recs[i].recorder) : { same: new Map(), renamed: [], split: [], unsure: [], teams: new Map(), compared: 0, together: 0 };
  return out;
}
