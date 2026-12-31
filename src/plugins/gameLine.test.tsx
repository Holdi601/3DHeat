/** "Your games" in the docks: every state of a game in words with its next step, the order, the fold, the single maps. */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => vi.stubGlobal('location', { search: '?layout=docks' }));

import type { CatalogItem } from '../data/catalogIndex';
import type { MapGame } from '../extractors/manager';
import { foldLines, gameLine, LINES, mapLines, mapsHeld, orderLines, withNews } from './gameLine';
import { GameLines, getInTurn, stateWords } from './GameLines';
import { FolderOf, takeFolder, whyNot } from './GameFolder';
import { useGames } from './gamesStore';
import type { Plugin, PluginsState } from './plugins';

const counts = (c: Partial<Record<'new' | 'changed' | 'outdated' | 'current' | 'missing', number>>) => ({ new: 0, changed: 0, outdated: 0, current: 0, missing: 0, ...c });
const game = (over: Partial<Plugin>, c?: Parameters<typeof counts>[0], found = true): Plugin => ({
  id: 'x',
  name: 'Tank game',
  kind: 'game',
  what: 'Its maps',
  games: [],
  platforms: [],
  available: true,
  caps: ['maps'],
  main: 'x-maps',
  icon: false,
  detected: 'D:/Games/Tank',
  replayFolders: [],
  installed: true,
  partial: false,
  version: '1.0.0',
  programs: [],
  needed: [],
  missing: [],
  updates: [],
  retired: [],
  maps: c
    ? {
        program: 'x-maps',
        manual: false,
        counts: counts(c),
        extract: null,
        status: { version: '1', levels: null, error: null, at: Date.now() / 1000, games: [{ game: 'tank', label: 'Tank', found, build: null, maps: [], counts: counts(c) } as MapGame] },
      }
    : null,
  setup: null,
  replays: null,
  ...over,
});
const state = (plugins: Plugin[]): PluginsState => ({ format: '3dheat-plugins-state', platform: 'windows-x64', data: '', levels: '', free: null, settings: { autoUpdate: true, skip: {} }, plugins });

afterEach(() => useGames.setState({ route: null, state: null, queue: [] }));

describe('a game’s line', () => {
  it.each([
    ['all there', game({}, { current: 14 }), 'good', 'check', /up to date · checked today/],
    ['new maps', game({}, { current: 7, new: 2 }), 'todo', 'newMaps', /^2 new maps since the game's last update$/],
    ['changed maps', game({}, { current: 7, changed: 1 }), 'todo', 'changedMaps', /^1 map changed in the game$/],
    ['a newer tool', game({ updates: [{ id: 'x-maps', from: '1', to: '1.1', notes: null, published: null }] }, { current: 1 }), 'todo', 'update', /update \(1\.1\)/],
    ['here, nothing fetched', game({ installed: false }), 'todo', 'add', /nothing fetched yet/],
    ['not here', game({ installed: false, detected: null }), 'off', 'add', /not found on this computer/],
    ['its tool is here, the game is not', game({ detected: null }, { missing: 3 }, false), 'off', 'where', /not found on this computer/],
    ['not for this system', game({ available: false, installed: false }), 'off', null, /no version/],
    ['half added', game({ installed: false, partial: true }), 'todo', 'finish', /Not finished/],
    ['failed', game({ installed: false, setup: { phase: 'failed', error: 'no net', extract: true } }), 'bad', 'retry', /no net/],
  ] as const)('%s', (_, p, dot, step, words) => {
    expect(gameLine(p)).toEqual({ dot, step });
    expect(stateWords(p)).toMatch(words);
  });

  it('while maps are fetched: how many, and Cancel', () => {
    const p = game({}, { current: 1, new: 10 });
    p.maps!.extract = { running: true, total: 11, ok: 3, failed: 0, maps: [], error: null, finished: false };
    expect(gameLine(p)).toEqual({ dot: 'busy', step: 'cancel' });
    expect(stateWords(p)).toMatch(/3 of 11/);
  });

  it('counts the maps held of those the game has', () => {
    expect(mapsHeld(game({}, { current: 7, new: 2, missing: 4 }))).toEqual({ held: 7, all: 9 });
    expect(mapsHeld(game({}))).toBeNull();
  });
});

describe('with many games', () => {
  const many = [
    ...Array.from({ length: 13 }, (_, i) => game({ id: `ok${i}`, name: `Current ${i}` }, { current: 1 })),
    ...Array.from({ length: 8 }, (_, i) => game({ id: `off${i}`, name: `Absent ${i}`, installed: false, detected: null })),
    ...Array.from({ length: 3 }, (_, i) => game({ id: `new${i}`, name: `News ${i}` }, { new: 2, current: 1 })),
  ];

  it('what needs something comes first, and the quiet rest is one line', () => {
    const ordered = orderLines(many);
    expect(ordered.slice(0, 3).map((p) => p.id)).toEqual(['new0', 'new1', 'new2']);
    const { shown, rest } = foldLines(ordered);
    expect(shown).toHaveLength(LINES);
    expect(shown.length + rest.length).toBe(many.length);
    // Never folded away: a game that needs something.
    expect(foldLines(ordered, 1).shown).toHaveLength(3);
    const html = renderToStaticMarkup(<GameLines state={state(many)} words="" />);
    expect(html).toMatch(/16 games found · 3 have something new · 8 not on this computer/);
    expect(html).toMatch(/14 more games: 6 up to date, 8 not on this computer/);
    expect(html.match(/class="game-row"/g)).toHaveLength(LINES);
  });

  it('the search narrows the page, and finds what is folded', () => {
    const html = renderToStaticMarkup(<GameLines state={state(many)} words="absent 7" />);
    expect(html.match(/class="game-row"/g)).toHaveLength(1);
    expect(html).toContain('Absent 7');
  });

  it('gets everything new one game after the other', async () => {
    const running = new Set<string>();
    let most = 0;
    const asked: string[] = [];
    const left = new Map(many.map((p) => [p.id, p]));
    const now = () => state([...left.values()]);
    useGames.setState({
      state: now(),
      act: async (_m, path) => {
        const id = decodeURIComponent(path.split('/').pop()!);
        asked.push(id);
        running.add(id);
        most = Math.max(most, running.size);
        const p = left.get(id)!;
        left.set(id, { ...p, maps: { ...p.maps!, extract: { running: true, total: 2, ok: 0, failed: 0, maps: [], error: null, finished: false } } });
        return null;
      },
      reload: async () => {
        const s = now();
        useGames.setState({ state: s });
        // Each reading later the one under way is through.
        for (const id of running) left.set(id, game({ id, name: id }, { current: 3 }));
        running.clear();
        return s;
      },
    });
    for (const p of left.values()) if (p.maps) p.maps.program = p.id;
    await getInTurn(withNews([...left.values()]).map((p) => p.id), 0);
    expect(asked).toEqual(['new0', 'new1', 'new2']);
    expect(most).toBe(1);
    expect(useGames.getState().queue).toEqual([]);
  });
});

describe('without internet', () => {
  const lacks = (latestError: string) => game({ installed: false, programs: [{ id: 'x-maps', needed: true, installed: null, latestError }] as unknown as Plugin['programs'] });
  const button = (p: Plugin) => /<button[^>]*games-step-x[^>]*>/.exec(renderToStaticMarkup(<GameLines state={state([p])} words="" />))![0];
  it('Add stays, a tool that is not out yet cannot be added', () => {
    expect(button(lacks('GitHub could not be reached (dns error)'))).not.toMatch(/disabled=""|GitHub/);
    expect(button(lacks('no release published yet'))).toMatch(/disabled=""/);
  });
});

describe('single maps', () => {
  const item = (g: string, name: string, bytes: number): CatalogItem => ({ path: `${g}/${name}.glb`, game: g, kind: 'level', name, bytes, mtime: 0, sha256: null, extractor: null, gameBuild: null });
  it('have the file of their own game and name, and no other: only those can be removed', () => {
    const maps = ['Mill', 'farm', 'hill'].map((id) => ({ id, title: id, state: 'current' as const, extractedVersion: null }));
    const lines = mapLines([{ game: 'tank', label: '', found: true, build: null, maps, counts: counts({ current: 3 }) }], [item('tank', 'mill', 5), item('other', 'farm', 7), item('tank', 'hill_old', 9)]);
    expect(lines.map((l) => l.path)).toEqual(['tank/mill.glb', null, null]);
    expect(lines[0].bytes).toBe(5);
  });
});

describe('a game folder shown by hand', () => {
  beforeEach(() => {
    vi.stubGlobal('window', globalThis);
    // The tests above put their own reload in.
    useGames.setState(useGames.getInitialState(), true);
  });
  const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response;

  it('is sent to the manager for the game asked for, and the maps are looked up anew', async () => {
    const asked: [string, unknown][] = [];
    const now = state([game({ id: 'tank', givenFolders: ['D:/odd/Tank'], detected: 'D:/odd/Tank' }, { new: 2 })]);
    vi.stubGlobal('fetch', async (url: string, o: RequestInit) => {
      asked.push([url, o.body ? JSON.parse(o.body as string) : null]);
      return answer(200, url.endsWith('/plugins') ? now : { added: [{ plugin: 'tank', name: 'Tank game', path: 'D:/odd/Tank' }] });
    });
    useGames.setState({ route: { base: '', headers: {} } as never });
    expect(await takeFolder('D:/odd', { id: 'tank', name: 'Tank game' })).toBe(true);
    expect(asked[0]).toEqual(['/plugins/folder', { path: 'D:/odd', plugin: 'tank' }]);
    expect(asked.map((a) => a[0])).toContain('/status/x-maps?fresh=1');
    const html = renderToStaticMarkup(<FolderOf p={now.plugins[0]} />);
    expect(html).toContain('In the folder you chose: D:\\odd\\Tank');
    expect(html).toContain('Find it by itself again');
    expect(renderToStaticMarkup(<FolderOf p={game({})} />)).not.toContain('by itself again');
  });

  it('is refused in words that say why', async () => {
    const of = { id: 'tank', name: 'Tank game' };
    vi.stubGlobal('fetch', async () => answer(422, { error: 'no', code: 'otherGame' }));
    useGames.setState({ route: { base: '', headers: {} } as never });
    expect(await takeFolder('D:/x', of)).toBe(false);
    expect(whyNot({ code: 'otherGame' }, of)).toBe('Tank game is not in this folder.');
    const native = readFileSync(join(__dirname, '../../native/crates/extractors/src/folders.rs'), 'utf8');
    const codes = [...native.matchAll(/Refused::\w+ => "(\w+)",/g)].map((m) => m[1]);
    expect(codes).toHaveLength(6);
    for (const code of codes) expect(whyNot({ code }, of), code).not.toMatch(/^games\.|object/);
    expect(whyNot(new Error('something else'), of)).toBe('something else');
  });
});
