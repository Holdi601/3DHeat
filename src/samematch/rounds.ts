/**
 * Times of matches played in rounds. A recording's rounds follow each other with the breaks its converter gave them,
 * so somebody who joined in round three has every round at another distance: each round is then lined up by itself.
 */

import { anchorsOf, fitEvents, spanOf, type Alignment } from './align';
import type { TableFacts } from './facts';

export interface TimeMap {
  /** A time of the later recording on the first one's clock. */
  of: (t: number) => number;
  /** One distance for all of it: one clock ran through. */
  straight: boolean;
  /** Rounds only the later one has, shown after the last. */
  moved: number;
  /** The later one's round numbers to the first's, where they differ. */
  rounds: Map<number, number>;
}

/** Seconds between the last round and one that is only in another recording. */
const BREAK_S = 5;

interface Round {
  n: number;
  lo: number;
  hi: number;
}

function roundsOf(f: TableFacts): Round[] {
  if (!f.round) return [];
  const m = new Map<number, Round>();
  for (let r = 0; r < f.rows; r++) {
    const n = f.round[r];
    const t = f.time[r];
    if (!Number.isFinite(n) || !Number.isFinite(t)) continue;
    let x = m.get(n);
    if (!x) m.set(n, (x = { n, lo: t, hi: t }));
    if (t < x.lo) x.lo = t;
    if (t > x.hi) x.hi = t;
  }
  return [...m.values()].sort((a, b) => a.lo - b.lo);
}

export function roundTimes(a: TableFacts, b: TableFacts, fit: Alignment): TimeMap {
  const straight: TimeMap = { of: (t) => t * fit.rate + fit.offset, straight: true, moved: 0, rounds: new Map() };
  const rb = roundsOf(b);
  const ra = roundsOf(a);
  // One distance for all of it explains the events: one clock ran through.
  if (rb.length < 2 || ra.length < 1 || (fit.of > 0 && fit.events >= 0.8 * fit.of)) return straight;
  const all = anchorsOf(a);
  const parts: { r: Round; offset: number | null; to: Round | null }[] = rb.map((r) => {
    const mine = anchorsOf(b, true, (k) => b.round![k] === r.n);
    let best: { offset: number; events: number; to: Round } | null = null;
    for (const x of ra) {
      const e = fitEvents(all.filter((p) => p.t >= x.lo - 1 && p.t <= x.hi + 1), mine, 2);
      if (e && (!best || e.events > best.events)) best = { offset: e.offset + (e.rate - 1) * r.lo, events: e.events, to: x };
    }
    return { r, offset: best?.offset ?? null, to: best?.to ?? null };
  });
  if (!parts.some((p) => p.offset !== null)) return straight;
  let end = spanOf(a)[1];
  let moved = 0;
  let next = Math.max(...ra.map((r) => r.n)) + 1;
  const rounds = new Map<number, number>();
  for (const p of parts) {
    if (p.to) {
      if (p.to.n !== p.r.n) rounds.set(p.r.n, p.to.n);
      continue;
    }
    p.offset = end + BREAK_S - p.r.lo;
    end += BREAK_S + (p.r.hi - p.r.lo);
    moved++;
    if (ra.some((x) => x.n === p.r.n)) rounds.set(p.r.n, next++);
  }
  return {
    of: (t) => {
      let k = 0;
      while (k + 1 < parts.length && t >= parts[k + 1].r.lo) k++;
      return t + parts[k].offset!;
    },
    straight: false,
    moved,
    rounds,
  };
}
