import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { COST_SOURCE } from './cost';
import { ColumnPacker, expandStats, keptColumn } from './packed';
import { valueTotalSteps } from './valueTotals';

const N = 200_000;
const column = (name: string, at: (i: number) => number): AttributeColumn => {
  const data = Float32Array.from({ length: N }, (_, i) => at(i));
  return keptColumn({ name, kind: 'number', min: 0, max: 1 }, N, new ColumnPacker().pack(data, N, null));
};

describe('the value columns summed', () => {
  it('adds up every row that has a value, without a whole array of any column', () => {
    const attrs = [column('cost_usd', (i) => (i % 50 === 0 ? 3 : NaN)), column('earned', (i) => i % 7), column(COST_SOURCE, (i) => (i % 50 === 0 ? 1 + (i % 100 === 0 ? 1 : 0) : 0))];
    const made = expandStats.made;
    const run = valueTotalSteps({ attrs, count: N } as unknown as Dataset, ['cost_usd', 'earned'], 1 << 14);
    let steps = 0;
    let r = run.next();
    for (; !r.done; r = run.next()) steps++;
    let earned = 0;
    for (let i = 0; i < N; i++) earned += i % 7;
    expect(r.value).toEqual({ sums: [(N / 50) * 3, earned], estimated: 0.5 });
    expect(steps).toBeGreaterThan(30);
    expect(expandStats.made).toBe(made);
  });
});
