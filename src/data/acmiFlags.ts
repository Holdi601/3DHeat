/**
 * Tacview's Visible flag (ACMI 2.2) per person on the CPU: when the recording
 * hides an object without ending it (Visible 0), for the lists that leave it
 * out meanwhile. Worked out once a dataset, and only where the column ever
 * hides anything.
 */

import type { Dataset } from '../state/types';
import { personRows } from './flight';
import { ANY_MATCH, byMatch, matchIdsOf } from './matchRows';
import { rowReader } from './packed';

/** When somebody is hidden in a match (`matchRows.ts`): from when to when, seconds, pairs; the last may run to Infinity. */
interface Hidden {
  match: number;
  spans: number[];
}

const cache = new WeakMap<Dataset, Map<number, Hidden[]> | null>();

/** Per person hidden for a while, in which match and when; null for none. */
export function hiddenSpans(d: Dataset): Map<number, Hidden[]> | null {
  if (cache.has(d)) return cache.get(d)!;
  let out: Map<number, Hidden[]> | null = null;
  const a = d.attrs.find((x) => x.kind === 'number' && x.name === 'Visible');
  const idx = a && d.time && !(a.min >= 0.5) ? personRows(d) : null;
  if (a && idx && d.time) {
    const v = rowReader(a);
    const time = d.time;
    const matchAt = matchIdsOf(d).at;
    for (let p = 0; p + 1 < idx.start.length; p++) {
      for (const rows of byMatch(d, idx.rows.subarray(idx.start[p], idx.start[p + 1]))) {
        const spans: number[] = [];
        for (const r of rows) {
          const hidden = v(r) < 0.5;
          if (hidden === (spans.length % 2 === 0)) spans.push(time[r]);
        }
        if (spans.length % 2) spans.push(Infinity);
        if (!spans.length) continue;
        const of = (out ??= new Map()).get(p);
        const h = { match: matchAt(rows[0]), spans };
        if (of) of.push(h);
        else out.set(p, [h]);
      }
    }
  }
  cache.set(d, out);
  return out;
}

/** Whether the recording of `match` hides person `p` at `t` (Visible 0). */
export function hiddenAt(d: Dataset, p: number, t: number, match = ANY_MATCH): boolean {
  for (const h of hiddenSpans(d)?.get(p) ?? []) {
    if (match !== ANY_MATCH && h.match !== match) continue;
    for (let k = 0; k < h.spans.length; k += 2) if (t >= h.spans[k] && t < h.spans[k + 1]) return true;
  }
  return false;
}
