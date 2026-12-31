/** "Get this map" while it was just written (2026-12-31, a walk through the real app): put under the match, not made a second time. */

import { beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => vi.stubGlobal('window', { setTimeout, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true }));
const items = vi.hoisted(() => [] as object[]);
const getMap = vi.hoisted(() => vi.fn(async () => false));
vi.mock('../../data/catalogIndex', async (real) => ({ ...(await real<object>()), fetchCatalogIndex: async () => ({ items }) }));
vi.mock('../../plugins/getMap', async (real) => ({ ...(await real<object>()), getMap }));

import { fetchMap, noteWantedLevel, useAutoLevel } from './autoLevel';

beforeEach(() => {
  items.length = 0;
  getMap.mockClear();
  noteWantedLevel('warthunder', 'avg_made_up');
});

it('a map that is there is loaded', async () => {
  items.push({ kind: 'level', game: 'warthunder', name: 'avg_made_up', path: 'warthunder/avg_made_up/avg_made_up.glb', bytes: 1 });
  await fetchMap('warthunder', 'avg_made_up');
  expect(getMap).not.toHaveBeenCalled();
  expect(useAutoLevel.getState().label).toBe('avg_made_up');
});

it('one that is not is fetched', async () => {
  await fetchMap('warthunder', 'avg_made_up');
  expect(getMap).toHaveBeenCalledWith('warthunder', 'avg_made_up');
});
