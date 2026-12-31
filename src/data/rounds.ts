/**
 * Rounds a recording counts (a `round` column: Rainbow Six, Counter-Strike): when each starts, so what one round
 * leaves behind - a planted device, a place someone was last seen - does not stand in the next.
 */

import { rowsOf } from '../state/lineage';
import type { Dataset } from '../state/types';
import { rowReader } from './packed';

/** When each round of a table starts, by its session (-1 without) and in order; null where it counts none. */
function starts(d: Dataset): Map<number, number[]> | null {
  const col = d.attrs.find((a) => /^round$/i.test(a.name.trim()));
  if (!col || !d.time) return null;
  const at = rowReader(col);
  const nameless = col.kind === 'category' ? col.categories!.map((c) => !(c ?? '').trim()) : null;
  const { time, sessionId } = d;
  // Per session its rounds, and the one its last row was of: asked for in a frame, so no look-up a row (four million
  // rows took a third of a second).
  const first = new Map<number, Map<number, { t: number }>>();
  const last: { v: number; of: { t: number } }[] = [];
  for (let i = 0; i < d.count; i++) {
    const v = at(i);
    if (!Number.isFinite(v) || nameless?.[v]) continue;
    const session = sessionId ? sessionId[i] : -1;
    let l = last[session + 1];
    if (!l || l.v !== v) {
      let rounds = first.get(session);
      if (!rounds) first.set(session, (rounds = new Map()));
      let of = rounds.get(v);
      if (!of) rounds.set(v, (of = { t: time[i] }));
      last[session + 1] = l = { v, of };
    }
    if (time[i] < l.of.t) l.of.t = time[i];
  }
  const out = new Map<number, number[]>();
  for (const [session, rounds] of first) out.set(session, [...rounds.values()].map((r) => r.t));
  for (const list of out.values()) list.sort((a, b) => a - b);
  return out;
}

const cache = new WeakMap<Dataset, Map<number, number[]> | null>();

/** When the round after `t` starts in a session (-1: a table without sessions); Infinity for none. One pass over the rows the first time. */
export function nextRoundAt(d: Dataset, session: number, t: number): number {
  const of = rowsOf(d);
  let s = cache.get(of);
  if (s === undefined) cache.set(of, (s = starts(d)));
  return s?.get(session)?.find((x) => x > t) ?? Infinity;
}
