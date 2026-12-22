import { describe, expect, it } from 'vitest';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { gameName, gameOfKind, pickIdentity, tableIdentity } from './pickIdentity';
import { noteWantedLevel, useAutoLevel } from '../ui/panels/autoLevel';
import { estimateLoadSeconds } from './memory';
import { tacticsGameFor } from '../tactics/games';
import { levelForMap, type CatalogItem } from './catalogIndex';

const item = (game: string, name: string): CatalogItem => ({
  path: `${game}/${name}/${name}.glb`,
  game,
  kind: 'level',
  name,
  bytes: 1,
  mtime: 0,
  sha256: null,
  extractor: null,
  gameBuild: null,
});

describe('what a pick is', () => {
  it('names the games by their own names, and keeps an unknown id as it is', () => {
    expect(gameName('warthunder')).toBe('War Thunder');
    expect(gameName('cs2')).toBe('Counter-Strike 2');
    expect(gameName('somegame')).toBe('somegame');
    expect(gameName(null)).toBeNull();
  });

  it('takes a folder of Tacview recordings as one game, the theatre left to where they fly', () => {
    const f = (name: string) => ({ file: new File(['x'], name), relativePath: name });
    const who = pickIdentity([f('a.acmi'), f('b.acmi')], [f('a.acmi'), f('b.acmi')]);
    expect(who).toMatchObject({ gameId: 'tacview', map: null, matches: 2 });
  });

  it('knows neither game nor map of plain tables', () => {
    const f = (name: string) => ({ file: new File(['x'], name), relativePath: name });
    expect(pickIdentity([f('a.parquet')], [f('a.parquet')])).toEqual({ gameId: null, game: null, map: null, matches: 1 });
  });
});

/** A synthetic converted CS2 table: `heat3d` hints naming its kind, the map only in a `map` column. */
function table(name: string, map: string | null, kind: string | null, hintsMap?: string): File {
  const columnData = [
    { name: 'x', data: Float64Array.from([1, 2, 3]) },
    { name: 'y', data: Float64Array.from([4, 5, 6]) },
    ...(map ? [{ name: 'map', data: [map, map, map], type: 'STRING' as const }] : []),
    // A hero's level, as a converted Dota table has it: a number, never a map's name.
    ...(hintsMap ? [{ name: 'level', data: Int32Array.from([1, 2, 3]) }] : []),
  ];
  const kvMetadata = kind
    ? [{ key: 'heat3d', value: JSON.stringify({ version: 1, kind, ...(hintsMap ? { map: hintsMap } : {}), columns: { x: 'x', y: 'y' } }) }]
    : undefined;
  return new File([parquetWriteBuffer({ columnData, kvMetadata })], name);
}

describe('what plain tables say of themselves', () => {
  it('reads a CS2 table\'s game from its hints and its map from the map column', async () => {
    expect(await tableIdentity([table('a-vs-b-m1-test.parquet', 'de_test', 'cs2-demo')])).toEqual({ gameId: 'cs2', map: 'de_test' });
  });

  it('names a map given with its folder by its last part (World of Warships: spaces/44_Path_warrior)', async () => {
    expect(await tableIdentity([table('m.parquet', 'spaces/44_Path_warrior', 'wows-replay')])).toMatchObject({ map: '44_Path_warrior' });
    expect(await tableIdentity([table('m.parquet', '12345', 'wows-replay')])).toMatchObject({ map: null });
    expect(await tableIdentity([table('m.parquet', 'a/b/c/d/e_map', 'wows-replay')])).toMatchObject({ map: null });
  });

  it('reads the map the hints name (a converted Dota match: map "dota", a numeric hero level column)', async () => {
    expect(await tableIdentity([table('m.parquet', null, 'dota2-replay', 'dota')])).toEqual({ gameId: 'dota2', map: 'dota' });
    // Without it the game alone is known, and the level is the game's only one (`onlyLevelOf`).
    expect(await tableIdentity([table('m.parquet', null, 'dota2-replay')])).toEqual({ gameId: 'dota2', map: null });
  });

  it('names no map when tables disagree or have none, and no game without hints', async () => {
    expect(await tableIdentity([table('a.parquet', 'de_test', 'cs2-demo'), table('b.parquet', 'de_other', 'cs2-demo')])).toEqual({ gameId: 'cs2', map: null });
    expect(await tableIdentity([table('a.parquet', null, null)])).toEqual({ gameId: null, map: null });
    expect(await tableIdentity([new File(['not parquet'], 'broken.parquet')])).toEqual({ gameId: null, map: null });
  });

  it('turns a kind into a game id by its longest known lead', () => {
    expect(gameOfKind('cs2-demo')).toBe('cs2');
    expect(gameOfKind('battlefield-4-capture')).toBe('battlefield-4');
    expect(gameOfKind('deadlock-demo')).toBe('deadlock');
    expect(gameOfKind('deadlock-demo-units')).toBe('deadlock');
    expect(gameOfKind('telemetry')).toBeNull();
    expect(gameOfKind(7)).toBeNull();
  });

  it('the automatic level waits for the tables, then wants their map (was: map null for a plain CS2 table)', async () => {
    const more = tableIdentity([table('m.parquet', 'de_test', 'cs2-demo')]);
    noteWantedLevel(null, null, more);
    expect(useAutoLevel.getState().reading).toBe(true);
    await more;
    await new Promise((r) => setTimeout(r, 0));
    expect(useAutoLevel.getState()).toMatchObject({ reading: false, wanted: { game: 'cs2', map: 'de_test' }, status: 'idle' });
  });

  it('a newer pick is not overwritten by an older pick\'s late answer', async () => {
    let answer: (v: { gameId: string | null; map: string | null }) => void = () => undefined;
    noteWantedLevel(null, null, new Promise((r) => (answer = r)));
    noteWantedLevel('warthunder', 'test_map_a');
    answer({ gameId: 'cs2', map: 'de_test' });
    await new Promise((r) => setTimeout(r, 0));
    expect(useAutoLevel.getState()).toMatchObject({ reading: false, wanted: { game: 'warthunder', map: 'test_map_a' } });
  });
});

describe('the level for a map', () => {
  const items = [item('warthunder', 'test_map_a'), item('cs2', 'de_test'), item('battlefield-4', 'MP_Same'), item('battlefield-1', 'MP_Same')];

  it('finds the one level of that name, in the game named or else in any', () => {
    expect(levelForMap(items, 'test_map_a', 'warthunder')?.path).toBe('warthunder/test_map_a/test_map_a.glb');
    expect(levelForMap(items, 'de_test', 'counter-strike')?.game).toBe('cs2');
    // The Dota match's map, by the game's id as its table names it.
    expect(levelForMap([...items, item('dota', 'dota')], 'dota', 'dota2')?.game).toBe('dota');
  });

  it('picks none where the name is ambiguous or unknown', () => {
    expect(levelForMap(items, 'MP_Same', null)).toBeNull();
    expect(levelForMap(items, 'nowhere', 'warthunder')).toBeNull();
  });
});

describe('the tactics board for the data', () => {
  it('opens on the game of the data, where it has one', () => {
    expect(tacticsGameFor('warthunder')).toBe('air');
    expect(tacticsGameFor('tacview')).toBe('air');
    expect(tacticsGameFor('cs2')).toBe('cs2');
    expect(tacticsGameFor('battlefield-4')).toBe('battlefield');
    expect(tacticsGameFor('dota')).toBeNull();
    expect(tacticsGameFor(null)).toBeNull();
  });
});

describe('the load time projected', () => {
  it('counts what each row costs: a wide table takes far longer than a narrow one', () => {
    const narrow = estimateLoadSeconds(13_000_000, 6, 1);
    const wide = estimateLoadSeconds(13_000_000, 116, 1);
    expect(wide / narrow).toBeCloseTo(116 / 6, 5);
    // 45 converted matches keeping 110 columns: over a minute, not the 11 s once promised.
    expect(estimateLoadSeconds(13_400_000, 116, 30)).toBeGreaterThan(60);
  });
});
