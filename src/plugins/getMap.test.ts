/** The map of the match on the screen, fetched on its own and first (2026-12-31, the first hour of a new user). */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allMapsCost, getMap, mapOfPlugin, pluginOfGame, POLL, roughTime, stopMap, useMapGet } from './getMap';
import { gameLine, withNews } from './gameLine';
import { useGames } from './gamesStore';
import type { Plugin, PluginsState } from './plugins';

const counts = (o: object) => ({ new: 0, changed: 0, outdated: 0, current: 0, missing: 0, ...o });
const map = (id: string, state = 'new', title = id) => ({ id, title, state, extractedVersion: null });
const plugin = (over: Partial<Plugin> = {}, games: Array<{ game: string; label: string; found?: boolean; maps: ReturnType<typeof map>[] }> = []): Plugin =>
  ({
    id: 'warthunder', name: 'War Thunder', kind: 'game', games: [{ id: 'warthunder', name: 'War Thunder' }], available: true, installed: true, partial: false, detected: 'D:/WT', caps: ['maps'],
    main: 'heat3d-warthunder', programs: [], updates: [], setup: null,
    maps: {
      program: 'heat3d-warthunder', manual: false, extract: null, counts: counts({ new: games.flatMap((g) => g.maps).filter((m) => m.state === 'new').length }),
      status: { version: '1', levels: null, error: null, at: 1, games: games.map((g) => ({ found: true, build: null, ...g, counts: counts({ new: g.maps.filter((m) => m.state === 'new').length }) })) },
    },
    ...over,
  }) as unknown as Plugin;
const state = (...plugins: Plugin[]) => ({ format: '3dheat-plugins-state', platform: 'windows-x64', data: '', levels: '', free: null, settings: { autoUpdate: false, skip: {} }, plugins }) as unknown as PluginsState;
const wt = () => plugin({}, [{ game: 'warthunder', label: 'War Thunder', maps: [map('air_x'), map('avg_made_up', 'new', 'Made Up')] }]);

describe('the map a match names', () => {
  it('is found in its own game, however game and map are written', () => {
    const s = state(wt(), plugin({ id: 'r6', name: 'Rainbow Six Siege', games: [{ id: 'r6', name: 'Rainbow Six Siege' }] }, [{ game: 'r6', label: 'Rainbow Six Siege', maps: [map('r6_House')] }]));
    expect(pluginOfGame(s, 'war-thunder')?.id).toBe('warthunder');
    expect(pluginOfGame(s, 'r6siege')?.id).toBe('r6');
    expect(pluginOfGame(s, 'chess')).toBe(null);
    expect(mapOfPlugin(s.plugins[0], 'warthunder', 'AVG_Made_Up')?.id).toBe('avg_made_up');
    expect(mapOfPlugin(s.plugins[0], 'warthunder', 'spaces/Made Up')?.id).toBe('avg_made_up');
    expect(mapOfPlugin(s.plugins[1], 'r6siege', 'House')?.id).toBe('r6_House');
    expect(mapOfPlugin(s.plugins[0], 'warthunder', 'nowhere')).toBe(null);
  });

  it('is looked for in the right game of a family', () => {
    const p = plugin({}, [{ game: 'battlefield-1', label: 'Battlefield 1', maps: [map('MP_One', 'new', 'In 1')] }, { game: 'battlefield-6', label: 'Battlefield 6', maps: [map('MP_One', 'new', 'In 6')] }]);
    expect(mapOfPlugin(p, 'battlefield-6', 'mp_one')?.title).toBe('In 6');
  });
});

// The keys and names the tools and the converters really use (2026-12-31).
describe('names as the games have them', () => {
  const one = (game: string, id: string, title = id) => plugin({}, [{ game, label: game, maps: [map('other'), map(id, 'new', title)] }]);
  it.each([
    ['dcs', 'GermanyColdWar', 'dcs', 'GermanyCW'],
    ['dcs', 'MarianasWWII', 'dcs', 'MarianaIslandsWWII'],
    ['wows', '41_Conquest', 'wows', 'spaces/41_Conquest'],
    ['ac', 'ks_made_up@layout_gp', 'assetto-corsa', 'ks_made_up'],
    ['ac', 'ks_made_up@layout_gp', 'assetto-corsa', 'ks_made_up layout_gp'],
    ['r6siege', 'r6_Made-Up', 'r6siege', 'Made-Up'],
  ])('%s: %s', (game, id, played, name) => expect(mapOfPlugin(one(game, id, id.replace('r6_', '')), played, name)?.id).toBe(id));

  it('the cost of all maps is that of the game, not the usual one', () => {
    const cost = (game: string) => allMapsCost(plugin({}, [{ game, label: game, maps: [map('a')] }])).bytes / 1e6;
    expect([cost('ac'), cost('acc'), cost('acevo'), cost('acrally'), cost('bf6'), cost('bf4'), cost('dcs'), cost('warthunder'), cost('arma-reforger'), cost('il2')]).toEqual([101, 83, 199, 197, 792, 127, 3274, 205, 174, 714]);
    expect(cost('chess')).toBe(200);
  });
});

describe('fetching it', () => {
  const asked: Array<[string, unknown]> = [];
  let answers: PluginsState[] = [];
  beforeEach(() => {
    POLL.ms = 1;
    asked.length = 0;
    useMapGet.setState({ now: null });
    useGames.setState({
      state: answers[0] ?? null,
      reload: async () => {
        const s = answers.length > 1 ? answers.shift()! : answers[0];
        useGames.setState({ state: s });
        return s;
      },
      act: async (_m, path, json) => (asked.push([path, json]), null),
    });
  });
  afterEach(() => vi.restoreAllMocks());
  const during = (extract: object, st = 'new') => {
    const p = wt();
    p.maps!.extract = extract as never;
    p.maps!.status!.games[0].maps[1].state = st as never;
    return state(p);
  };

  it('asks for that map alone and before all others, and is done when it is there', async () => {
    answers = [state(wt()), during({ running: true, maps: [], error: null }), during({ running: false, maps: [{ id: 'avg_made_up', state: 'ok' }], error: null }, 'current')];
    useGames.setState({ state: answers[0] });
    expect(await getMap('warthunder', 'avg_made_up')).toBe(true);
    expect(asked).toEqual([['/extract/heat3d-warthunder', { game: 'warthunder', maps: ['avg_made_up'], first: true }]]);
    expect(useMapGet.getState().now).toBe(null);
  });

  it('says why it did not come', async () => {
    answers = [state(wt()), during({ running: true, maps: [{ id: 'avg_made_up', state: 'failed', detail: 'the disk is full' }], error: null })];
    useGames.setState({ state: answers[0] });
    expect(await getMap('warthunder', 'avg_made_up')).toBe(false);
    expect(useMapGet.getState().now).toMatchObject({ step: 'failed', error: 'the disk is full' });
    expect(await getMap('warthunder', 'nowhere')).toBe(false);
    expect(useMapGet.getState().now?.error).toMatch(/nowhere/);
  });

  it('adds the game first where it is not', async () => {
    const without = state(plugin({ installed: false }));
    answers = [without, without, during({ running: false, maps: [{ id: 'avg_made_up', state: 'ok' }], error: null }, 'current')];
    useGames.setState({ state: without });
    expect(await getMap('warthunder', 'avg_made_up')).toBe(true);
    expect(asked[0]).toEqual(['/plugins/setup', { plugins: ['warthunder'], extract: false }]);
  });

  it('can be stopped', async () => {
    answers = [during({ running: true, maps: [], error: null })];
    useGames.setState({ state: answers[0] });
    const got = getMap('warthunder', 'avg_made_up');
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await stopMap();
    expect(await got).toBe(false);
    expect(asked[1][0]).toBe('/cancel/heat3d-warthunder?first=1');
    expect(useMapGet.getState().now).toBe(null);
  });
});

describe('all maps of a game', () => {
  const big = plugin({}, [{ game: 'warthunder', label: 'War Thunder', maps: Array.from({ length: 158 }, (_, i) => map(`m${i}`)) }]);
  it('are not a thing to do: their line offers them, "Get everything new" leaves them', () => {
    expect(gameLine(big)).toEqual({ dot: 'good', step: 'allMaps' });
    expect(withNews([big])).toEqual([]);
    expect(gameLine(plugin({ maps: { ...big.maps!, counts: counts({ new: 6, current: 150 }) } }))).toEqual({ dot: 'todo', step: 'newMaps' });
  });
  it('are asked about with time and room', () => {
    const c = allMapsCost(big);
    expect(c.count).toBe(158);
    expect(c.bytes / 1e9).toBeCloseTo(32.4, 0);
    expect(roughTime(c.seconds)).toBe('about 2 hours');
    expect(roughTime(60)).toBe('about 5 minutes');
    expect(roughTime(3600)).toBe('about an hour');
  });
});
