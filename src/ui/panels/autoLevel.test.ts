/** Which level stands when one of the levels folder is loaded in place of another. */

import { beforeEach, expect, it, vi } from 'vitest';
import type { CatalogItem } from '../../data/catalogIndex';

const level = (name: string) => ({ kind: 'model', name, vertices: new Float32Array(0), bounds: { minX: 0, maxX: 1, minY: 0, maxY: 1, minZ: 0, maxZ: 1 } });
let whileLoading = () => {};

vi.mock('./CatalogSection', () => ({
  CATALOG_ROUTE: '/x',
  terrainObjectsOf: () => {},
  terrainLevelOf: async (it: CatalogItem) => {
    whileLoading();
    return level(it.name);
  },
}));
vi.mock('./LevelPanel', () => ({ modelLevelFrom: (name: string) => level(name), worldLevelFrom: () => null }));
vi.mock('../../data/modelLoader', async (real) => ({ ...(await real<object>()), modelLoader: { load: async () => (whileLoading(), {}) } }));

import { useStore } from '../../state/store';
import { loadCatalogLevel, useAutoLevel } from './autoLevel';

const item = (more: object = {}) => ({ kind: 'level', game: 'made-up', name: 'North', path: 'made-up/North.glb', ...more }) as unknown as CatalogItem;
const shown = () => useStore.getState().level?.name ?? null;
const put = (name: string) => useStore.setState({ level: level(name) as never });

beforeEach(() => {
  vi.stubGlobal('location', { href: 'http://localhost/' });
  whileLoading = () => {};
  useStore.setState({ level: null });
  useAutoLevel.setState({ status: 'idle', level: null, replaces: null });
});

it('puts the asked map in place of the one picked, with a tiled ground too', async () => {
  put('South');
  await loadCatalogLevel(item(), true);
  expect(shown()).toBe('North.glb');
  put('South');
  await loadCatalogLevel(item({ terrain: 'made-up/North.terrain.json' }), true);
  expect(shown()).toBe('North');
});

it('leaves a map the person picks while the next recording\'s own is read', async () => {
  for (const more of [{}, { terrain: 'made-up/North.terrain.json' }]) {
    put('Before');
    useAutoLevel.setState({ replaces: { level: 'Before', from: null } });
    whileLoading = () => put('Mine');
    await loadCatalogLevel(item(more));
    expect(shown()).toBe('Mine');
  }
});

it('leaves a map that was picked before', async () => {
  put('Mine');
  await loadCatalogLevel(item());
  expect(shown()).toBe('Mine');
});
