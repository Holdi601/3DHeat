import { beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '../state/store';
import { useShareIndex, type CatalogEntry } from './assets';
import { useLacks, setMyLacks, myLacks } from './lacks';
import { usePackListings } from './neededModels';
import { hostRoom, needId, needSource, offerCovers, packPlans, publishRoom, unsharedLacks, updateHostAsk, useHostAsk, useRoom } from './room';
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
    loadLevel(null);
  });

  it('names the loaded map with its game catalogue and model pack, never a path', () => {
    loadLevel('berlin.glb');
    const r = hostRoom();
    expect(r.needs.map((n) => n.kind)).toEqual(['level', 'catalog', 'model-pack']);
    expect(r.level).toBe(needId('level', 'berlin'));
    expect(r.needs[0]).toMatchObject({ name: 'berlin', game: 'wt', size: 2000 });
    expect(JSON.stringify(r)).not.toContain('/');
    // A map of another game takes that game's (none here).
    loadLevel('dust.glb');
    expect(hostRoom().needs.map((n) => n.kind)).toEqual(['level']);
  });

  it('ids are short and safe to travel in presence', () => {
    for (const k of ['level', 'catalog', 'model-pack', 'data'] as const) expect(needId(k, 'Some Map Name With Spaces')).toMatch(/^[a-z0-9_-]{1,24}$/);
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
});
