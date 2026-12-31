/** What stands out in the matches chosen: the button, the way there and the list, without the app behind them. */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { insightsSync } from '../insights/run';
import { ALL_PLANTS, synthMatches } from '../insights/standout.synth';
import { FULL_SCOPE } from '../volumes/stats';
import { cancelFindings, findIn, itemsOf, useFindings } from './findings';
import { FindButton, FindingsPanel } from './LibraryFindings';

const result = () => {
  const report = insightsSync(synthMatches({ matches: 8, seed: 5, plant: ALL_PLANTS }), FULL_SCOPE, null, { filters: [], session: -1 });
  return { report, searched: 8, same: 1, bare: 0, failed: 0, over: 3, recordingOf: (m: string) => Number(m.slice(1)) };
};

afterEach(() => {
  vi.unstubAllGlobals();
  useFindings.setState({ open: false, progress: null, result: null, ids: [], notReady: 0, error: null });
});

it('offers the search for several matches, in the app', () => {
  const button = (count: number) => renderToStaticMarkup(<FindButton ids={() => []} count={count} />);
  expect(button(1)).toBe('');
  expect(button(590)).toMatch(/disabled.*Only in the 3DHeat app.*590 matches/s);
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  expect(button(590)).not.toContain('disabled');
});

it('says how far it is, that it waits, and lets it be stopped', () => {
  useFindings.setState({ open: true, progress: { done: 12, of: 590, all: 0.155, search: null, waiting: true } });
  const html = renderToStaticMarkup(<FindingsPanel {...useFindings.getState()} />);
  expect(html).toMatch(/15%/);
  expect(html).toMatch(/Reading match 12 of 590.*A game is running/s);
  expect(html).toContain('lib-find-cancel');
  cancelFindings();
  expect(useFindings.getState()).toMatchObject({ progress: null, open: false });
});

it('lists the findings, and says what was left out', () => {
  const r = result();
  useFindings.setState({ open: true, result: r, ids: [70, 71, 72, 73, 74, 75, 76, 77], notReady: 2 });
  const html = renderToStaticMarkup(<FindingsPanel {...useFindings.getState()} />);
  expect(html.match(/class="ins-item"/g)).toHaveLength(r.report.insights.length);
  expect(html).toMatch(/2 are not converted yet.*1 shows a match that is among them already.*The last 3 were left out/s);
  // The matches a finding's kills are of open from it, each once.
  const told = r.report.insights.find((i) => i.moments?.length)!;
  const items = itemsOf(told);
  expect(items.length).toBeGreaterThan(0);
  expect(new Set(items).size).toBe(items.length);
  expect(items.every((i) => i >= 70 && i < 78)).toBe(true);
});

it('does nothing in a browser', async () => {
  await findIn([1, 2]);
  expect(useFindings.getState().open).toBe(false);
});
