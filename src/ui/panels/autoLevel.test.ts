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
const folder: CatalogItem[] = [];
vi.mock('../../data/catalogIndex', async (real) => ({ ...(await real<object>()), fetchCatalogIndex: async () => ({ items: folder }) }));
vi.mock('../../data/modelLoader', async (real) => ({ ...(await real<object>()), modelLoader: { load: async () => (whileLoading(), {}) } }));

import { useStore } from '../../state/store';
import { currentLevelId, notePickedLevel } from '../../state/catalogSelection';
import { loadCatalogLevel, pickLevel, useAutoLevel } from './autoLevel';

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

it('takes the map of its own game where two games have one of the same name', async () => {
  const [one, two] = [item({ game: 'one', path: 'one/North.glb' }), item({ game: 'two', path: 'two/North.glb' })];
  folder.push(one, two);
  const data = { name: 'made-up', count: 0, attrs: [], bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 } } as never;
  useStore.setState({ dataset: data });
  const open = async (game: string) => {
    useAutoLevel.setState({ status: 'idle', wanted: { game, map: 'North' }, replaces: shown() ? { level: shown()!, from: null } : null });
    await pickLevel(data);
    return currentLevelId();
  };
  expect(await open('one')).toBe('one/North.glb');
  let read = 0;
  whileLoading = () => read++;
  expect(await open('one')).toBe('one/North.glb');
  expect(read).toBe(0);
  expect(await open('two')).toBe('two/North.glb');
  expect(shown()).toBe('North.glb');
  // One the person picked stands.
  notePickedLevel(one);
  useAutoLevel.setState({ status: 'idle', wanted: { game: 'two', map: 'North' }, replaces: null });
  await pickLevel(data);
  expect(currentLevelId()).toBe('one/North.glb');
});
