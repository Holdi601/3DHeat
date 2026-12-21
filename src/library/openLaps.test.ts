import { beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => {
  vi.stubGlobal('window', Object.assign(globalThis, { addEventListener: () => {} }));
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  return { files: [] as object[], took: vi.fn(), marks: vi.fn(), laps: vi.fn((_f: unknown, after: () => void) => Promise.resolve(after())) };
});
vi.mock('./api', async (real) => ({
  ...(await real<typeof import('./api')>()),
  lib: { open: () => Promise.resolve({ files: m.files, skipped: [] }) },
  fetchFiles: (list: { name: string }[]) => Promise.resolve(list.map((f) => new File(['x'], f.name))),
}));
vi.mock('../race/marks', () => ({ marksFromLibrary: m.marks }));
vi.mock('../ui/race/actions', async (real) => ({ ...(await real<typeof import('../ui/race/actions')>()), loadLapFiles: m.laps }));
vi.mock('../ui/panels/OpenData', () => ({ takeFiles: m.took }));

import { useRaceStore } from '../state/raceStore';
import { openHere } from './open';

beforeEach(() => {
  vi.clearAllMocks();
  useRaceStore.setState({ tab: 'heat' });
});

it('laps go to the race tab, each with the lap file beside it, and bring their bookmarks', async () => {
  m.files = [
    { id: 3, name: 'lap_0001.json.tele.gz', size: 1, kind: 'recording', format: 'lap', lapFile: true },
    { id: 4, name: 'lap_0001.json.tele.gz', size: 1, kind: 'recording', format: 'lap', lapFile: false },
    { id: 5, name: 'oval.ibt', size: 1, kind: 'recording', format: 'ibt' },
  ];
  await openHere([3, 4, 5], 'view');
  const picked = m.laps.mock.calls[0][0] as { relativePath: string }[];
  // Two laps of the same name stay two.
  expect(picked.map((f) => f.relativePath)).toEqual(['3/lap_0001.json.tele.gz', '3/lap_0001.json', '4/lap_0001.json.tele.gz', '5/oval.ibt']);
  expect(m.marks).toHaveBeenCalledWith([3, 4, 5]);
  expect(useRaceStore.getState().tab).toBe('race');
  expect(m.took).not.toHaveBeenCalled();
});

it('everything else goes to the Source panel as before', async () => {
  m.files = [{ id: 9, name: 'match.3dheat', size: 1, kind: 'match', format: '3dheat' }];
  await openHere([9], 'view');
  expect(m.took).toHaveBeenCalledTimes(1);
  expect(m.laps).not.toHaveBeenCalled();
  expect(useRaceStore.getState().tab).toBe('heat');
});
