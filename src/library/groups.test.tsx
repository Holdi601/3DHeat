/**
 * Matches that open together (`groups.ts`, `LibraryGroups.tsx`), against a stand-in of the catalogue's routes
 * (native/crates/library/tests/words.rs checks the real ones). Every match here is made up.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../i18n';
import { answerConfirm } from '../ui/shell/kit';
import type { Group } from './api';
import { byMap, groupFilter, openTogether } from './groups';
import { MapSection } from './LibraryGroups';
import { idsForAddress, idsFromAddress } from './open';
import { useLibrary } from './store';

const group = (map: string | null, mode: string | null, type: string | null, count: number, extra: Partial<Group> = {}): Group => ({ game: 'cs2', map, mode, type, count, bytes: count * 1000, seconds: count * 60, ...extra });

let groups: Group[];
let ids: number[];
let asked: URL[];
let opened: number[];

beforeEach(() => {
  groups = [group('de_alpha', 'Competitive', 'Premier', 2)];
  ids = [7, 8];
  asked = [];
  opened = [];
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://127.0.0.1');
    asked.push(url);
    if (url.pathname.endsWith('/groups')) return Response.json({ groups });
    if (url.pathname.endsWith('/ids')) return Response.json({ ids });
    if (url.pathname.endsWith('/open')) {
      opened = (JSON.parse(String(init?.body)) as { ids: number[] }).ids;
      return Response.json({ files: [], skipped: [] });
    }
    return Response.json({});
  }) as typeof fetch);
  useLibrary.setState({ filter: {}, layout: 'grid', standalone: false });
});
afterEach(() => vi.unstubAllGlobals());

const query = (route: string) => asked.find((u) => u.pathname.endsWith(route))?.searchParams;

describe('matches that open together', () => {
  it('names a group exactly, and what nobody told as "none"', () => {
    expect(groupFilter({ q: 'x', map: ['other'] }, group('de_alpha', 'Competitive', null, 1))).toEqual({ q: 'x', game: ['cs2'], map: ['de_alpha'], mode: ['Competitive'], type: [''] });
    // A whole map: every mode and type of it.
    expect(groupFilter({}, { game: 'cs2', map: 'de_alpha' })).toEqual({ game: ['cs2'], map: ['de_alpha'] });
  });

  it('puts the groups under their map and mode', () => {
    const m = byMap([group('a', 'M', 'T', 2), group('a', 'M', null, 1), group('a', 'N', null, 4), group('b', 'M', 'T', 5), group('b', 'M', 'T', 1, { game: 'dcs' })]);
    expect(m.map((x) => [x.game, x.map, x.count, ...x.modes.map((y) => [y.mode, y.count, y.groups.length])])).toEqual([
      ['cs2', 'a', 7, ['M', 3, 2], ['N', 4, 1]],
      ['cs2', 'b', 5, ['M', 5, 1]],
      ['dcs', 'b', 1, ['M', 1, 1]],
    ]);
  });

  it('opens a whole group in one go, matches and recordings only', async () => {
    await openTogether(groupFilter({}, groups[0]));
    expect(opened).toEqual([7, 8]);
    expect(query('/ids')?.getAll('kind')).toEqual(['match', 'recording']);
    expect(query('/ids')?.get('type')).toBe('Premier');
    expect(query('/ids')?.get('missing')).toBe('0');
  });

  it('does not lay two games with one map name over each other', async () => {
    groups = [group('Normandy', 'M', null, 2), group('Normandy', 'M', null, 1, { game: 'dcs' })];
    await openTogether({ map: ['Normandy'] });
    expect(opened).toEqual([]);
    expect(useLibrary.getState().layout).toBe('groups');
    expect(useLibrary.getState().filter).toEqual({ map: ['Normandy'] });
  });

  it('asks before a very large load, and opens nothing where there is nothing', async () => {
    groups = [group('de_alpha', 'M', 'T', 900, { bytes: 9e9 })];
    const run = openTogether({ map: ['de_alpha'] });
    await vi.waitFor(() => expect(answerConfirm(false)).toBe(true));
    await run;
    groups = [];
    await openTogether({ map: ['nowhere'] });
    expect(opened).toEqual([]);
  });

  it('has a line and a button for the map, each mode and each type, none that opens the same twice', () => {
    const names = (g: Group[]) => {
      const html = renderToStaticMarkup(<MapSection m={byMap(g)[0]} />);
      const lines = [...html.matchAll(/lib-group-row (\w+)".*?lib-group-name"[^>]*>([^<]+)</g)].map((x) => `${x[1]}: ${x[2]}`);
      expect(html.split('class="lib-link"').length - 1).toBe(lines.length);
      return lines;
    };
    expect(names([group('Alpha', 'Conquest', 'Premier', 2), group('Alpha', 'Conquest', null, 1), group('Alpha', 'Race', 'Pro', 3)])).toEqual([
      'map: Alpha',
      'mode: Alpha › Conquest',
      'type: Premier',
      `type: ${t('library.group.noType')}`,
      'mode: Alpha › Race › Pro',
    ]);
    expect(names([group('Alpha', 'Conquest', 'Pro', 1), group('Alpha', 'Conquest', 'Ranked', 4)])).toEqual(['mode: Alpha › Conquest', 'type: Pro', 'type: Ranked']);
    expect(names([group('Alpha', 'Conquest', 'Pro', 4)])).toEqual(['mode: Alpha › Conquest › Pro']);
  });

  it('mixes the types of a mode and the modes of a map', () => {
    expect(groupFilter({}, { game: 'cs2', map: 'Alpha', mode: 'Conquest' })).toEqual({ game: ['cs2'], map: ['Alpha'], mode: ['Conquest'] });
    // A type picked on the left still narrows it.
    expect(groupFilter({ type: ['Pro', 'Premier'] }, { game: 'cs2', map: 'Alpha' })).toEqual({ game: ['cs2'], map: ['Alpha'], type: ['Pro', 'Premier'] });
  });

  it('opens on the Heatmap tab, also from a window of the Library', async () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);
    useLibrary.setState({ standalone: true });
    await openTogether(groupFilter({}, groups[0]));
    expect(open).toHaveBeenCalledWith('/?libraryOpen=7,8&how=heat', '_blank');
  });

  it('hands any number of matches to a viewer window', () => {
    expect(idsFromAddress(idsForAddress([1, 2, 3]))).toEqual([1, 2, 3]);
    const many = Array.from({ length: 5000 }, (_, i) => i + 1);
    const address = idsForAddress(many);
    expect(address.length).toBeLessThan(2000);
    expect(idsFromAddress(address)).toEqual(many);
    // Once: a reload does not load them again.
    expect(idsFromAddress(address)).toEqual([]);
    expect(idsFromAddress(null)).toEqual([]);
  });
});
