import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../../state/types';
import { bindPredicate } from '../../versus/expr';
import { buildSchema } from '../../versus/run';
import { filtersFor } from './VersusPanel';

const num = (name: string, data: number[]): AttributeColumn => ({ name, kind: 'number', data: Float32Array.from(data), min: Math.min(...data), max: Math.max(...data) }) as AttributeColumn;
const ds = {
  name: 'made up', count: 8, attrs: [num('round', [1, 2, 3, 4, 5, 6, 7, 8]), num('speed', [1, 2, 3, 4, 5, 6, 7, 8])],
  teamLabels: ['A', 'B'], personLabels: ['Ann', 'Bo'], team: null, personId: null, positions: new Float32Array(24), time: new Float32Array(8),
} as unknown as Dataset;

/** The view filters a click on a group with this filter sets. */
function shown(filter: string) {
  const prep = { req: { groups: [{ filter: bindPredicate(filter, buildSchema(ds)) }] } };
  return filtersFor(ds, prep as never, 0, []);
}

describe('a click on a group shows its rows in the view', () => {
  it('takes single rounds as the filter panel does', () => {
    expect(shown('round in [3, 7]')).toEqual([{ kind: 'categories', column: 'round', allowed: [3, 7] }]);
    expect(shown('round >= 3 and round <= 5')).toHaveLength(2);
  });

  it('says it cannot where the view has no such filter, instead of showing everything', () => {
    expect(shown('speed in [3, 7]')).toBeNull();
  });
});
