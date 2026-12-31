/** Which map of a member's own is the host's: its name does not say, where two games have one of the same name. */
import { beforeEach, expect, it, vi } from 'vitest';
import type { CatalogItem } from '../data/catalogIndex';
import { currentLevelId, notePickedLevel } from '../state/catalogSelection';
import { useStore } from '../state/store';
import { checkMemberRoom, needId, resetMemberRoom, useMemberRoom, useRoom } from './room';
import { useSessionStore } from './store';

const mine: CatalogItem[] = [];
const loaded: string[] = [];
const show = (item: CatalogItem) => {
  useStore.setState({ level: { kind: 'model', name: `${item.name}.glb` } as never });
  notePickedLevel(item);
};
vi.mock('../ui/panels/CatalogSection', () => ({ catalogLevel: async (same: (i: CatalogItem) => boolean) => mine.find(same) ?? null }));
vi.mock('../ui/panels/autoLevel', () => ({
  loadCatalogLevel: async (item: CatalogItem) => {
    loaded.push(item.path);
    show(item);
  },
}));

const map = (game: string) => ({ kind: 'level', game, name: 'north', path: `${game}/north.glb` }) as CatalogItem;
const id = needId('level', 'north');
const hostHas = async (game: string, name = 'north') => {
  useRoom.setState({ doc: { level: id, needs: [{ id, kind: 'level', name, game, size: 1 }], offers: [] } });
  checkMemberRoom();
  await vi.waitFor(() => expect(['have', 'missing']).toContain(useMemberRoom.getState().status[id]));
  await new Promise((r) => setTimeout(r, 20));
  return useMemberRoom.getState().status[id];
};

beforeEach(() => {
  mine.length = loaded.length = 0;
  useStore.setState({ level: null });
  useSessionStore.setState({ state: 'joined', info: null, members: [] });
  resetMemberRoom();
});

it('is the one of the same game, on the screen and in the levels folder', async () => {
  mine.push(map('one'), map('two'));
  show(mine[0]);
  expect(await hostHas('two')).toBe('have');
  expect(currentLevelId()).toBe('two/north.glb');
  expect(await hostHas('one')).toBe('have');
  expect(currentLevelId()).toBe('one/north.glb');
  expect(loaded).toEqual(['two/north.glb', 'one/north.glb']);
});

it('is missed where only another game has one of that name', async () => {
  mine.push(map('one'));
  expect(await hostHas('two')).toBe('missing');
  expect(loaded).toEqual([]);
  // The host says no game (an older version, or a map picked by hand): the name decides.
  expect(await hostHas('')).toBe('have');
});

it('is found by its id while the host has not said its name', async () => {
  mine.push({ ...map('one'), name: 'south', path: 'one/south.glb' }, map('one'));
  show(mine[0]);
  expect(await hostHas('one', '')).toBe('have');
  expect(loaded).toEqual(['one/north.glb']);
  mine.pop();
  resetMemberRoom();
  show(mine[0]);
  expect(await hostHas('one', '')).toBe('missing');
});
