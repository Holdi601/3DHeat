/** The way of the players worth a look into the findings, with the search as it runs. */
import { expect, it, vi } from 'vitest';
import { DEFAULT_SYNTH, generateSynthetic } from '../data/synth';
import { startSearch } from '../insights/search';
import { useInsights } from '../insights/store';
import type { InsightReport } from '../insights/types';
import { useStore } from '../state/store';
import { useSuspicion } from './client';
import type { MatchInfo } from './worker';
import type { Scored } from './score';

const place = { id: 'zones.hot:1', detector: 'zones' };
const made = (n: number) => ({ insights: Array(n).fill(place), detectors: [{ id: 'zones', ran: true, tests: 1, found: n, ms: 1 }] }) as unknown as InsightReport;

vi.mock('../insights/run', async (old) => ({
  ...(await old<object>()),
  runInsights: async (_d: unknown, _s: unknown, _l: unknown, o: { onPartial?: (r: InsightReport) => void }) => {
    await null;
    o.onPartial?.(made(1));
    await null;
    return made(2);
  },
}));

it('a search brings the players worth a look along, however often it is run again', async () => {
  const d = { ...generateSynthetic({ ...DEFAULT_SYNTH, rows: 5000 }), sessionLabels: ['made up #01', 'made up #02'] };
  useStore.getState().setDataset(d);
  useSuspicion.setState({
    dataset: d.id, running: false,
    scored: { players: [{ key: 'k', name: d.personLabels[1], matches: ['m'], likelihood: 0.83, range: [0.4, 0.9], moments: 20, llr: 2, top: [], signals: {} }], faults: [] } as unknown as Scored,
  });
  for (let k = 0; k < 2; k++) {
    await startSearch();
    const r = useInsights.getState().report!;
    expect(r.insights.map((i) => i.detector)).toEqual(['zones', 'zones', 'suspicion']);
    expect(r.detectors.some((x) => x.id === 'suspicion')).toBe(true);
  }
  // Loaded again, the data has another id and the same matches; other matches are not told of.
  const matches = (match: string) => [{ match }] as unknown as MatchInfo[];
  useSuspicion.setState({ dataset: 'before', results: matches('made up') });
  await startSearch();
  expect(useInsights.getState().report!.insights).toHaveLength(3);
  useSuspicion.setState({ results: matches('another match') });
  await startSearch();
  expect(useInsights.getState().report!.insights).toHaveLength(2);
}, 60_000);
