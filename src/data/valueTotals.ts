import type { Dataset } from '../state/types';
import { COST_SOURCE } from './cost';
import { rowReader, rowsIn } from './packed';

/** Rows summed in one step: about 1.5 ms (2^18 took 6 ms a step in the app, FB12-D1). */
export const SUM_SLICE = 1 << 16;

/**
 * The sum of each of these value columns, and the share of priced rows that were estimated (null: none priced), a
 * slice of rows a step. By row, never as whole arrays: those were 4 bytes a row of every value column, for a sum.
 */
export function* valueTotalSteps(ds: Dataset, names: readonly string[], slice = SUM_SLICE): Generator<void, { sums: number[]; estimated: number | null }, void> {
  const sums: number[] = [];
  for (const name of names) {
    const col = ds.attrs.find((a) => a.name === name);
    let s = 0;
    if (col) {
      const at = rowReader(col);
      const n = rowsIn(col);
      for (let i = 0; i < n; ) {
        const end = Math.min(n, i + slice);
        for (; i < end; i++) {
          const v = at(i);
          if (v === v) s += v;
        }
        yield;
      }
    }
    sums.push(s);
  }
  let priced = 0;
  let rough = 0;
  const src = ds.attrs.find((a) => a.name === COST_SOURCE);
  if (src) {
    const at = rowReader(src);
    const n = rowsIn(src);
    for (let i = 0; i < n; ) {
      const end = Math.min(n, i + slice);
      for (; i < end; i++) {
        const v = at(i);
        if (v > 0) {
          priced++;
          if (v > 1) rough++;
        }
      }
      yield;
    }
  }
  return { sums, estimated: priced ? rough / priced : null };
}
