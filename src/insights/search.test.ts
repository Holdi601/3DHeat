import { beforeEach, expect, it, vi } from 'vitest';

vi.stubGlobal('window', globalThis);

import { useStore } from '../state/store';
import type { Dataset } from '../state/types';
import './search';
import { useInsights } from './store';
import type { InsightReport } from './types';

const data = (id: string) => ({ id, name: id, count: 0, attrs: [] }) as unknown as Dataset;
const report = { insights: [{ id: 'made up' }] } as unknown as InsightReport;

beforeEach(() => {
  useStore.setState({ dataset: data('a') });
  useInsights.getState().set({ report, key: 'a|all', selected: 'made up', before: [], running: false });
});

it('forgets the findings once other data is there, whether or not their list is open', () => {
  useStore.setState({ dataset: null });
  useStore.setState({ dataset: data('b') });
  const s = useInsights.getState();
  expect([s.report, s.key, s.selected, s.before]).toEqual([null, null, null, null]);
});

it('keeps them while the same data only gets a new object', () => {
  useStore.setState({ dataset: data('a') });
  expect(useInsights.getState().report).toBe(report);
});
