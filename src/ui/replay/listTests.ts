/** The filters that narrow the event list as they narrow the heat: the round, and how a round and the match ended. */

import { outcomeKind, ROUND_NUMBER } from '../../data/outcome';
import { rowReader } from '../../data/packed';
import { filterIds, filterIsActive } from '../../render/filterTables';
import type { Dataset, FilterSpec } from '../../state/types';

/** Row tests for the filters on the round and on outcome columns (`data/outcome.ts`) that restrict anything. */
export function listTests(d: Dataset, filters: readonly FilterSpec[]): ((row: number) => boolean)[] {
  const out: ((row: number) => boolean)[] = [];
  for (const f of filters) {
    if (f.kind !== 'range' && f.kind !== 'categories') continue;
    const a = d.attrs.find((x) => x.name === f.column);
    if (!a || !(outcomeKind(a) || ROUND_NUMBER.test(a.name.trim())) || !filterIsActive(d, f)) continue;
    if (f.kind === 'range' && a.kind !== 'category') {
      const v = rowReader(a);
      out.push((r) => v(r) >= f.min && v(r) <= f.max);
    } else if (f.kind === 'categories' && filterIds(a) > 0) {
      // Single rounds of a number column (3 and 7) are their own ids.
      const ok = new Set(f.allowed);
      const v = rowReader(a);
      out.push((r) => ok.has(v(r)));
    }
  }
  return out;
}
