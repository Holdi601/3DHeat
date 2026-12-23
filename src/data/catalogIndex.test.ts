import { describe, expect, it } from 'vitest';
import { GAME_IDS, gameOfKind } from './gameIds';
import { byGame, catalogIndexFrom, classify, fingerprint, glbExtras, levelFor, levelForMap, linkLayouts, onlyLevelOf, type CatalogItem } from './catalogIndex';

const item = (path: string): CatalogItem => ({ path, ...classify(path)!, bytes: 1, mtime: 1, sha256: null, extractor: null, gameBuild: null });

describe("the app's plain list of the folder's files", () => {
  it('is told apart as the development server tells it', () => {
    const files = ['warthunder/test_map/test_map.glb', 'warthunder/test_map/test_map.layouts.json', 'warthunder/test_map/test_map_tankmap.png', 'warthunder/notes.txt.json.bak', 'model-packs/warthunder/units/a.glb'];
    const ix = catalogIndexFrom({ version: 1, root: 'L', files: files.map((path) => ({ path, bytes: 10, mtime: 5 })) })!;
    const lv = ix.items.find((i) => i.kind === 'level')!;
    expect(lv).toMatchObject({ path: 'warthunder/test_map/test_map.glb', game: 'warthunder', name: 'test_map', layouts: 'warthunder/test_map/test_map.layouts.json', thumb: 'warthunder/test_map/test_map_tankmap.png', sha256: null, bytes: 10 });
    expect(ix.items.some((i) => i.path.startsWith('model-packs/'))).toBe(false);
    expect(levelForMap(ix.items, 'test_map', 'warthunder')?.path).toBe(lv.path);
    expect(ix.pending).toBe(0);
  });

  it("passes the development server's index through, and nothing else", () => {
    const dev = { version: 1, root: 'L', items: [item('cs2/de_x.glb')], pending: 0 };
    expect(catalogIndexFrom(dev)).toBe(dev);
    expect(catalogIndexFrom(null)).toBeNull();
    expect(catalogIndexFrom('<html>')).toBeNull();
    expect(catalogIndexFrom({ version: 1 })).toBeNull();
  });
});

describe('catalogue folder index', () => {
  it('tells the extracts apart by where they sit', () => {
    expect(classify('battlefield-4/MP_Prison.glb')).toEqual({ game: 'battlefield-4', kind: 'level', name: 'MP_Prison' });
    expect(classify('battlefield-4/MP_Prison.layouts.json')).toEqual({ game: 'battlefield-4', kind: 'layouts', name: 'MP_Prison' });
    expect(classify('forza/courses/cedar_run.glb')?.kind).toBe('course');
    expect(classify('warthunder/ranges.json')?.kind).toBe('ranges');
    expect(classify('figure-packs/local-pack/figures-r39i.json')).toEqual({ game: '', kind: 'figure-pack', name: 'local-pack' });
    expect(classify('model-packs/warthunder/model-pack.json')).toEqual({ game: 'warthunder', kind: 'model-pack', name: 'warthunder' });
    expect(classify('model-packs/warthunder/us_m1a2_sep.glb')).toBeNull();
    expect(classify('model-packs/warthunder/hit-parts.json')).toBeNull();
    expect(classify('warthunder/catalog.json')).toEqual({ game: 'warthunder', kind: 'catalog', name: 'warthunder' });
    expect(classify('figure-packs/local-pack/decisions.tsv')).toBeNull();
    expect(classify('r6/export.log')).toBeNull();
    expect(classify('.3dheat-index.json')).toBeNull();
  });

  it('joins a level to its layouts and finds the level for a map', () => {
    const items = linkLayouts(['battlefield-4/MP_Naval.glb', 'battlefield-1/MP_Naval.glb', 'cs2/de_dust2.glb', 'cs2/de_dust2.layouts.json'].map(item));
    expect(items.find((i) => i.name === 'de_dust2' && i.kind === 'level')?.layouts).toBe('cs2/de_dust2.layouts.json');
    expect(levelFor(items, 'DE_DUST2')?.path).toBe('cs2/de_dust2.glb');
    // Two games' levels of one name: none picked by itself, unless the game says.
    expect(levelFor(items, 'MP_Naval')).toBeNull();
    expect(levelFor(items, 'MP_Naval', 'battlefield-1')?.path).toBe('battlefield-1/MP_Naval.glb');
    // A map named with its folder: found by its last part.
    const wows = [...items, item('wows/44_Path_warrior/44_Path_warrior.glb')];
    expect(levelFor(wows, 'spaces/44_Path_warrior')?.path).toBe('wows/44_Path_warrior/44_Path_warrior.glb');
    expect(levelForMap(wows, 'spaces/44_Path_warrior', 'wows')?.path).toBe('wows/44_Path_warrior/44_Path_warrior.glb');
    expect(levelFor(wows, 'spaces/45_Zigzag')).toBeNull();
    expect(byGame(items).map((g) => g.game)).toEqual(['battlefield-1', 'battlefield-4', 'cs2']);
  });

  it('finds a Ready or Not level by game and map, though another game has a map of that name', () => {
    const items = [item('readyornot/RoN_Alpha.glb'), item('other-game/RoN_Alpha.glb')];
    // The converter's hints: kind `readyornot-replay`, game `Ready or Not`.
    expect(gameOfKind('readyornot-replay')).toBe('readyornot');
    expect(GAME_IDS['ready or not']).toBe('readyornot');
    expect(levelForMap(items, 'RoN_Alpha', null)).toBeNull();
    expect(levelForMap(items, 'RoN_Alpha', gameOfKind('readyornot-replay'))?.path).toBe('readyornot/RoN_Alpha.glb');
  });

  it('finds a level its extractor named with the game first, under the id the matches give (Siege)', () => {
    const r6 = [item('r6/r6_Testhouse.glb'), item('r6/r6_Testbank.glb'), item('cs2/de_x.glb')];
    expect(levelForMap(r6, 'Testhouse', 'r6siege')?.path).toBe('r6/r6_Testhouse.glb');
    expect(levelForMap(r6, 'Elsewhere', 'r6siege')).toBeNull();
  });

  it('takes the only level of a game played on one map when the match names none, and of no other game', () => {
    const all = [item('dota/dota.glb'), item('cs2/de_x.glb')];
    expect(onlyLevelOf(all, 'dota2')?.path).toBe('dota/dota.glb');
    expect(onlyLevelOf(all, 'cs2')).toBeNull();
    expect(onlyLevelOf([...all, item('dota/dota_old.glb')], 'dota2')).toBeNull();
    expect(onlyLevelOf(all, null)).toBeNull();
  });

  it('joins a level to its movement map beside it', () => {
    expect(classify('cs2/de_dust2.movemap.bin')).toEqual({ game: 'cs2', kind: 'movemap', name: 'de_dust2' });
    expect(classify('cs2/de_dust2.bin')).toBeNull();
    const items = linkLayouts(['cs2/de_dust2.glb', 'cs2/de_dust2.movemap.bin', 'cs2/de_mirage.glb'].map(item));
    expect(items.find((i) => i.name === 'de_dust2' && i.kind === 'level')?.movemap).toBe('cs2/de_dust2.movemap.bin');
    expect(items.find((i) => i.name === 'de_mirage')?.movemap).toBeUndefined();
  });

  it("joins a level to its surface maps beside it, for any game, and never lists them as a level", () => {
    expect(classify('r6/r6_Clubhouse.surfaces.glb')).toEqual({ game: 'r6', kind: 'surfaces', name: 'r6_Clubhouse' });
    expect(classify('cs2/de_dust2.surfaces.glb')).toEqual({ game: 'cs2', kind: 'surfaces', name: 'de_dust2' });
    const items = linkLayouts(['r6/r6_Clubhouse.glb', 'r6/r6_Clubhouse.surfaces.glb', 'r6/r6_Bank.glb', 'cs2/de_dust2.surfaces.glb'].map(item));
    expect(items.filter((i) => i.kind === 'level').map((i) => i.name).sort()).toEqual(['r6_Bank', 'r6_Clubhouse']);
    expect(items.find((i) => i.name === 'r6_Clubhouse' && i.kind === 'level')?.surfaces).toBe('r6/r6_Clubhouse.surfaces.glb');
    expect(items.find((i) => i.name === 'r6_Bank')?.surfaces).toBeUndefined();
  });

  it('fingerprints by content, extractor and build', () => {
    expect(fingerprint({ sha256: null, extractor: 'x', gameBuild: null })).toBeNull();
    expect(fingerprint({ sha256: 'ab', extractor: 'heat3d-cs2 1.0.4', gameBuild: '14100' })).toBe('sha256:ab|heat3d-cs2 1.0.4|14100');
    const json = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0', extras: { source: 'heat3d-battlefield-maps', version: '0.2.1' } } }));
    const head = new Uint8Array(20 + json.length);
    const dv = new DataView(head.buffer);
    dv.setUint32(0, 0x46546c67, true);
    dv.setUint32(12, json.length, true);
    dv.setUint32(16, 0x4e4f534a, true);
    head.set(json, 20);
    expect(glbExtras(head)).toEqual({ extractor: 'heat3d-battlefield-maps 0.2.1', gameBuild: null });
  });
});
