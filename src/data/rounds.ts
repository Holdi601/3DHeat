/**
 * Rounds a recording counts (a `round` column: Rainbow Six, Counter-Strike): when each starts, so what one round
 * leaves behind - a planted device, a place someone was last seen - does not stand in the next.
 */

import { rowsOf } from '../state/lineage';
import type { Dataset } from '../state/types';
import { cell } from './packed';

/** When each round of a table starts, by its session (-1 without) and in order; null where it counts none. */
function starts(d: Dataset): Map<number, number[]> | null {
  const col = d.attrs.find((a) => /^round$/i.test(a.name.trim()));
  if (!col || !d.time) return null;
  const first = new Map<string, { session: number; t: number }>();
  for (let i = 0; i < d.count; i++) {
    const v = cell(col, i);
    if (!Number.isFinite(v) || (col.kind === 'category' && !(col.categories?.[v] ?? '').trim())) continue;
    const session = d.sessionId ? d.sessionId[i] : -1;
    const key = `${session}|${v}`;
    const f = first.get(key);
    if (!f) first.set(key, { session, t: d.time[i] });
    else if (d.time[i] < f.t) f.t = d.time[i];
  }
  const out = new Map<number, number[]>();
  for (const { session, t } of first.values()) {
    const list = out.get(session);
    if (list) list.push(t);
    else out.set(session, [t]);
  }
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
