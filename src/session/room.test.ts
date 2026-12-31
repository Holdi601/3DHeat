import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CATALOG, FIGURES } from '../figures/catalog';
import { installFigurePackIndex, removeFigurePack } from '../figures/figurepack';
import { useRaceStore } from '../state/raceStore';
import { useStore } from '../state/store';
import { useShareIndex, type CatalogEntry } from './assets';
import { useLacks, setMyLacks, myLacks } from './lacks';
import * as lapShare from './lapShare';
import { sameLevel } from './levelRequest';
import { isLevelOf } from './needIds';
import { usePackListings } from './neededModels';
import { hostRoom, needId, needName, needSource, offerCovers, packPlans, publishRoom, unsharedLacks, updateHostAsk, useHostAsk, useRoom } from './room';
import { useSessionStore } from './store';

const item = (path: string, kind: CatalogEntry['kind'], game: string, name: string, size = 1000, extra: Partial<CatalogEntry> = {}): CatalogEntry => ({
  path,
  kind,
  game,
  name,
  size,
  total: size * 2,
  extracted: kind === 'model-pack',
  confidential: false,
  ...extra,
});

const items = [
  item('wt/berlin/berlin.glb', 'level', 'wt', 'berlin'),
  item('wt/catalog.json', 'catalog', 'wt', 'wt'),
  item('model-packs/wt/model-pack.json', 'model-pack', 'wt', 'wt'),
  item('cs2/dust.glb', 'level', 'cs2', 'dust'),
];

function loadLevel(name: string | null) {
  useStore.setState({ level: name ? ({ kind: 'model', name } as never) : null });
}

describe('the host room', () => {
  beforeEach(() => {
    useShareIndex.setState({ index: { available: true, items, blocked: 0, shared: [] }, at: 0 });
    useSessionStore.setState({ members: [], info: null });
    useLacks.setState({ by: {}, version: 0 });
    useHostAsk.setState({ ask: null, declined: new Set() });
    // A server without the pack's list of units: the whole pack, as before.
    usePackListings.setState({ by: { 'model-packs/wt/model-pack.json': 'failed' } });
    useStore.setState({ dataset: null });
    useRaceStore.setState({ laps: [], carPacks: [] });
    loadLevel(null);
  });

  it('says which map is loaded by its id, with its game catalogue and model pack, never a path', () => {
    loadLevel('berlin.glb');
    const r = hostRoom();
    expect(r.needs.map((n) => n.kind)).toEqual(['level', 'catalog', 'model-pack']);
    expect(r.level).toBe(needId('level', 'berlin'));
    expect(r.needs[0]).toMatchObject({ name: '?', game: 'wt', size: 2000 });
    expect(needName(r.needs[0])).toBe('berlin');
    expect(JSON.stringify(r)).not.toContain('/');
    // A map of another game takes that game's (none here).
    loadLevel('dust.glb');
    expect(hostRoom().needs.map((n) => n.kind)).toEqual(['level']);
  });

  it('says the name of a map only with the map; who has the map finds it by the id', () => {
    const told = () => (publishRoom(), hostRoom().needs.find((n) => n.kind === 'level')!.name);
    loadLevel('berlin.glb');
    expect(told()).toBe('?');
    expect(JSON.stringify(hostRoom())).not.toMatch(/berlin/i);
    const shared = { id: 'x1', kind: 'level' as const, game: 'wt', name: 'berlin', size: 2000, files: 3, manifest: 'a'.repeat(64), path: 'wt/berlin/berlin.glb' };
    useShareIndex.setState({ index: { available: true, items, blocked: 0, shared: [shared] }, at: 1 });
    expect(told()).toBe('berlin');
    // One opened by hand, which is in no folder to share from.
    loadLevel('My Town.obj');
    expect(told()).toBe('?');
    const id = hostRoom().level;
    expect(isLevelOf(id, { name: 'my town.obj' })).toBe(true);
    expect(isLevelOf(id, { name: 'x', path: 'towns/My Town.obj' })).toBe(true);
    expect(isLevelOf(id, { name: 'other' })).toBe(false);
    expect(isLevelOf(needId('level', 'dust.png'), { name: 'Dust' })).toBe(true);
    // Nothing is a level without a name.
    expect(sameLevel('', { name: 'any' })).toBe(false);
  });

  it('ids are short and safe to travel in presence', () => {
    for (const k of ['level', 'catalog', 'model-pack', 'cars', 'figure-pack', 'data'] as const) expect(needId(k, 'Some Map Name With Spaces')).toMatch(/^[a-z0-9_-]{1,24}$/);
    expect(needId('level', 'a')).not.toBe(needId('level', 'b'));
    setMyLacks(['lvabc', 'BAD ID', 'ct1']);
    expect(myLacks()).toBe('lvabc,ct1');
    setMyLacks([]);
  });

  it('shared items answer their need and the host is asked only for what members lack', () => {
    loadLevel('berlin.glb');
    publishRoom();
    const lv = needId('level', 'berlin');
    const mp = needId('model-pack', 'wt');
    useSessionStore.setState({
      members: [
        { id: 1, name: 'Host', role: 'host', muted: false, mutedUntil: 0, connected: true },
        { id: 2, name: 'Alice', role: 'viewer', muted: false, mutedUntil: 0, connected: true },
        { id: 3, name: 'Bob', role: 'viewer', muted: false, mutedUntil: 0, connected: true },
      ],
    });
    useLacks.setState({ by: { 2: [lv, mp], 3: [mp] }, version: 1 });
    expect([...unsharedLacks().entries()]).toEqual([
      [lv, ['Alice']],
      [mp, ['Alice', 'Bob']],
    ]);
    updateHostAsk();
    const ask = useHostAsk.getState().ask!;
    expect(ask.members).toEqual(['Alice', 'Bob']);
    expect(ask.who[mp]).toEqual(['Alice', 'Bob']);
    // The level is shared: it is offered, and no longer asked about.
    useShareIndex.setState({
      index: { available: true, items, blocked: 0, shared: [{ id: 'x1', kind: 'level', game: 'wt', name: 'berlin', size: 2000, files: 3, manifest: 'a'.repeat(64), path: 'wt/berlin/berlin.glb' }] },
      at: 1,
    });
    publishRoom();
    expect(useRoom.getState().doc.offers).toMatchObject([{ id: 'x1', need: lv }]);
    expect([...unsharedLacks().keys()]).toEqual([mp]);
  });

  it('a model pack: only the models the loaded data needs, more after new data, members asked again', () => {
    // A synthetic pack list (three units, two share a file) and data that names two of them.
    usePackListings.setState({
      by: {
        'model-packs/wt/model-pack.json': {
          game: 'wt',
          base: 500,
          total: 500 + 100 + 200 + 4000,
          files: 3,
          units: [
            { id: 't_80ud', file: 't_80ud.glb', size: 100, name: 'T-80UD' },
            { id: 't_80ud_twin', file: 't_80ud.glb', size: 100 },
            { id: 'm1a2', file: 'm1a2.glb', size: 200, aliases: ['m1a2_sep'] },
            { id: 'leopard', file: 'big.glb', size: 4000 },
          ],
        },
      },
    });
    const dataset = (names: string[]) =>
      ({ attrs: [{ name: 'vehicle', kind: 'category', categories: names, data: new Uint32Array(names.length), min: 0, max: names.length - 1 }], count: names.length, personLabels: [], teamLabels: [], bounds: { minX: 0, maxX: 1, minY: 0, maxY: 1, minZ: 0, maxZ: 1, minT: 0, maxT: 1 } }) as never;
    loadLevel('berlin.glb');
    useStore.setState({ dataset: dataset(['T-80UD', 'unknown']) });
    const mp = needId('model-pack', 'wt');
    let r = hostRoom();
    const need = r.needs.find((n) => n.kind === 'model-pack')!;
    // Its size is the pack's own files and the one model file, not the whole pack.
    expect(need).toMatchObject({ id: mp, units: 1, size: 600 });
    expect(needSource(mp)).toMatchObject({ units: ['t_80ud'], total: 600, path: 'model-packs/wt/model-pack.json' });
    expect(packPlans()[0]).toMatchObject({ needed: ['t_80ud'], missing: ['t_80ud'], shared: [] });
    expect(JSON.stringify(r)).not.toContain('/');
    // Shared: the offer answers the need.
    const shared = (unitIds: string[], manifest: string) =>
      useShareIndex.setState({
        index: { available: true, items, blocked: 0, shared: [{ id: manifest.slice(0, 4), kind: 'model-pack', game: 'wt', name: 'wt', size: 600, files: 2, manifest, path: 'model-packs/wt/model-pack.json', units: unitIds.length, of: 4, unitIds }] },
        at: 2,
      });
    shared(['t_80ud'], 'b'.repeat(64));
    r = hostRoom();
    expect(r.offers).toMatchObject([{ need: mp, units: 1, of: 4 }]);
    expect(offerCovers(r.offers[0], r.needs.find((n) => n.id === mp)!)).toBe(true);
    // New data needs one more model: the need grows past the shared item, and the host is asked again.
    useStore.setState({ dataset: dataset(['T-80UD', 'M1A2_SEP']) });
    publishRoom();
    r = useRoom.getState().doc;
    const grown = r.needs.find((n) => n.id === mp)!;
    expect(grown.units).toBe(2);
    expect(offerCovers(r.offers[0], grown)).toBe(false);
    expect(packPlans()[0]).toMatchObject({ missing: ['m1a2'] });
    expect(needSource(mp)?.units).toEqual(['m1a2', 't_80ud']);
    useSessionStore.setState({ members: [{ id: 2, name: 'Alice', role: 'viewer', muted: false, mutedUntil: 0, connected: true }] });
    useLacks.setState({ by: { 2: [mp] }, version: 2 });
    expect([...unsharedLacks().keys()]).toEqual([mp]);
    // Both shared: covered.
    shared(['m1a2', 't_80ud'], 'c'.repeat(64));
    publishRoom();
    expect([...unsharedLacks().keys()]).toEqual([]);
    // No data: no model pack need (the level and its catalogue only).
    useStore.setState({ dataset: null });
    useShareIndex.setState({ index: { available: true, items, blocked: 0, shared: [] }, at: 3 });
    expect(hostRoom().needs.map((n) => n.kind)).toEqual(['level', 'catalog']);
  });

  it("the cars of the host's laps, from the file of their game, with more after new laps", () => {
    const files = [item('racer/racer.h3dcars', 'cars', 'racer', 'racer', 9e6), item('other/other.h3dcars', 'cars', 'other', 'other', 9e6), item('figure-packs/mine/figures.json', 'figure-pack', '', 'mine')];
    const show = (shared: object[]) => useShareIndex.setState({ index: { available: true, items: files, blocked: 0, shared: shared as never }, at: 5 });
    const listed = (game: string, ids: string[]) => ({ game, base: 100, total: 9e6, files: ids.length, units: ids.map((id, i) => ({ id, file: `cars/${i}.h3dcar`, size: 1000 * (i + 1), name: id })) });
    // The game's name in the car file is not its folder's.
    usePackListings.setState({ by: { 'racer/racer.h3dcars': listed('racer-horizon', ['one', 'two', 'three']), 'other/other.h3dcars': listed('other', ['x']) } });
    const car = (key: string, ordinal: number) => ({ key, ordinals: [ordinal], make: 'Synthetic', model: key, year: 2020, height: 1.4, length: 4, wheels: [], lights: [] });
    const lap = (ordinal: number) => ({ id: String(ordinal), game: 'Racer-Horizon', car: { ordinal }, count: 0, seconds: 0, channels: {} }) as never;
    // The laps themselves are a need of their own (`lapShare.test.ts`).
    const cars = (r = hostRoom()) => r.needs.filter((n) => n.kind !== 'laps');
    show([]);
    // Laps without a car file of this machine: drawn as the viewer's own cars, nothing to share, named as such.
    useRaceStore.setState({ laps: [lap(2)], carPacks: [] });
    expect(cars()).toEqual([]);
    // Which cars, once the laps are shared.
    expect(hostRoom().standIns).toBeUndefined();
    const shared = vi.spyOn(lapShare, 'publishedLaps').mockImplementation(() => ({ tag: lapShare.lapsTag(useRaceStore.getState().laps), manifest: 'e'.repeat(64), files: 1, size: 1 }));
    expect(hostRoom().standIns).toHaveLength(1);
    shared.mockRestore();
    useRaceStore.setState({ carPacks: [{ game: 'Racer-Horizon', source: '', cars: [car('ONE', 1), car('Two', 2), car('Three', 3)], data: new ArrayBuffer(0) }] });
    const id = needId('cars', 'Racer-Horizon');
    let r = hostRoom();
    expect(cars(r)).toEqual([{ id, kind: 'cars', name: 'racer', game: 'Racer-Horizon', size: 2100, units: 1 }]);
    expect(r.standIns).toBeUndefined();
    expect(needSource(id)).toMatchObject({ path: 'racer/racer.h3dcars', units: ['two'], total: 2100 });
    // Shared; then a lap of another car: one more is offered, and members lack it until it is.
    show([{ id: 'c1', kind: 'cars', game: 'racer', name: 'racer', size: 2100, files: 2, manifest: 'c'.repeat(64), path: 'racer/racer.h3dcars', units: 1, of: 3, unitIds: ['two'] }]);
    useRaceStore.setState({ laps: [lap(2), lap(3)] });
    r = hostRoom();
    expect(r.offers).toMatchObject([{ need: id, kind: 'cars', units: 1, of: 3 }]);
    expect(offerCovers(r.offers[0], cars(r)[0])).toBe(false);
    expect(packPlans()).toMatchObject([{ needed: ['three', 'two'], shared: ['two'], missing: ['three'] }]);
    // What travels names no file or folder of the host's.
    expect(JSON.stringify(r)).not.toContain('h3dcars');
    // The laps gone: what is shared stays shared, nothing more is asked for.
    useRaceStore.setState({ laps: [] });
    expect(packPlans().length && hostRoom().needs).toMatchObject([{ id, units: 1 }]);
    expect(packPlans()).toMatchObject([{ needed: [], missing: [] }]);
  });

  it('the figure pack: only the figures drawn, of the pack that has them all', () => {
    const files = [item('figure-packs/mine/figures-old.json', 'figure-pack', '', 'mine'), item('figure-packs/mine/figures.json', 'figure-pack', '', 'mine')];
    useShareIndex.setState({ index: { available: true, items: files, blocked: 0, shared: [] }, at: 6 });
    const listed = (ids: string[]) => ({ game: '', base: 10, total: 1e6, files: ids.length, units: ids.map((id) => ({ id, file: `figures/${id}.json`, size: 50 })) });
    usePackListings.setState({ by: { 'figure-packs/mine/figures.json': listed(['tiger-i-e', 't-72b3']), 'figure-packs/mine/figures-old.json': listed(['tiger-i-e']) } });
    const d = { attrs: [{ name: 'vehicle', kind: 'category', categories: ['tiger-i-e', 'jeep'], data: Uint32Array.from([0, 1]), min: 0, max: 1 }], count: 2, personLabels: [], teamLabels: [], bounds: { minX: 0, maxX: 1, minY: 0, maxY: 1, minZ: 0, maxZ: 1, minT: 0, maxT: 1 } } as never;
    useStore.setState({ dataset: d });
    // No pack in use on the host's page: nothing of it is drawn, nothing is offered.
    expect(hostRoom().needs).toEqual([]);
    installFigurePackIndex(CATALOG, { version: 1, figures: { 'tiger-i-e': 'a', 't-72b3': 'b' } }, FIGURES);
    try {
      const id = needId('figure-pack', 'figures');
      expect(hostRoom().needs).toEqual([{ id, kind: 'figure-pack', name: 'mine', game: '', size: 60, units: 1 }]);
      expect(needSource(id)).toMatchObject({ path: 'figure-packs/mine/figures.json', units: ['tiger-i-e'] });
    } finally {
      removeFigurePack(CATALOG, FIGURES);
    }
  });
});
