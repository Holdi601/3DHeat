import { describe, expect, it } from 'vitest';
import { steady } from './search';
import { toggledSelection } from './store';
import type { InsightReport } from './types';

describe('an insight row title', () => {
  it('opens a closed row and closes the open one', () => {
    expect(toggledSelection(null, 'a')).toBe('a');
    expect(toggledSelection('b', 'a')).toBe('a');
    expect(toggledSelection('a', 'a')).toBeNull();
  });
});

describe('the list while the search goes on', () => {
  const list = (...ids: string[]) => ({ insights: ids.map((id) => ({ id })) }) as unknown as InsightReport;
  const ids = (r: InsightReport) => r.insights.map((i) => i.id);

  it('leaves what is on show where it is and puts the new below', () => {
    expect(ids(steady(list('a', 'b', 'c'), list('new', 'c', 'a', 'late', 'b')))).toEqual(['a', 'b', 'c', 'new', 'late']);
  });
  it('drops what the next list no longer holds, and takes the first list as it comes', () => {
    expect(ids(steady(list('a', 'b'), list('b', 'new')))).toEqual(['b', 'new']);
    expect(ids(steady(null, list('z', 'a')))).toEqual(['z', 'a']);
  });
});
