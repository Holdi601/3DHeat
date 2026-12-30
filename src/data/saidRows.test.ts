import { describe, expect, it } from 'vitest';
import type { AttributeColumn } from '../state/types';
import { saidRowsSteps } from './saidRows';

const table = (rows: [person: number, name: string][]) => {
  const cats = [...new Set(rows.map((r) => r[1]))];
  const col = { name: 'figure', kind: 'category', data: Uint32Array.from(rows, (r) => cats.indexOf(r[1])), categories: cats } as unknown as AttributeColumn;
  const g = saidRowsSteps({ count: rows.length, personId: Uint32Array.from(rows, (r) => r[0]), personLabels: ['a', 'b', 'c'] }, [col]);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value && Array.from(r.value);
  }
};

describe('rows that name nothing', () => {
  it("are read as the same person's last row with a name, before the first as that one", () => {
    expect(table([[0, ''], [0, 'officer'], [1, 'suspect'], [0, ''], [1, ''], [0, 'officer'], [2, '']])).toEqual([1, 1, 2, 1, 2, 5, 6]);
  });
  it('are none where every row has a name, or nobody ever has one', () => {
    expect(table([[0, 'officer'], [1, 'suspect']])).toBeNull();
    expect(table([[0, ''], [1, '']])).toBeNull();
  });
});
