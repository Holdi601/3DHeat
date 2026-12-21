/**
 * What a session's host shared lives in the guest's page only while the host shares it: the files are held in memory
 * and nowhere else, and when the host stops, or the session ends, they go together with the map on screen, its
 * layouts, the models, the cars and the names they gave. What was this machine's own stays.
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALIASES } from '../figures/catalog';
import { sharedAt, sharedBytes } from '../figures/sharedFigure';
import { useRaceStore } from '../state/raceStore';
import { useStore } from '../state/store';
import { layoutsDoc, putBackLayouts, useLevelLayouts } from '../state/levelLayoutsStore';
import { fetchShared, isHeld, type SharedItem } from './assets';
import { clearOldAssets, dropTaken, heldBytes, heldFile, heldUrl, isHostLevel, noteHostLevel, takenItems } from './sessionFiles';
import { installSharedPack, sharedGames } from './sharedPacks';

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const bytes = (s: string) => new TextEncoder().encode(s);

/** The host's files by hash; empty once it stopped. */
const served = new Map<string, Uint8Array>();
let asked: { url: string; cache?: string }[] = [];
const opened: string[] = [];
const real = globalThis.fetch;

function share(kind: SharedItem['kind'], game: string, files: Record<string, string>): SharedItem {
  const list = Object.entries(files).map(([path, text]) => {
    const b = bytes(text);
    served.set(sha(b), b);
    return { path, hash: sha(b), size: b.length };
  });
  const m = bytes(JSON.stringify({ format: '3dheat-share', version: 1, kind, game, name: game, files: list }));
  served.set(sha(m), m);
  return { id: kind, kind, game, name: game, size: 1, files: list.length, manifest: sha(m) };
}

beforeEach(() => {
  asked = [];
  vi.stubGlobal('location', new URL('http://127.0.0.1:1/'));
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (String(url).startsWith('blob:')) return real(url);
    asked.push({ url: String(url), cache: init?.cache });
    const b = served.get(String(url).split('/').pop()!);
    return b ? new Response(b as Uint8Array<ArrayBuffer>) : new Response(null, { status: 404 });
  });
  vi.stubGlobal('caches', { open: async (n: string) => (opened.push(n), { match: async () => undefined, put: async () => opened.push('put') }), delete: async (n: string) => opened.push(`delete ${n}`) });
});
afterEach(async () => {
  await dropTaken();
  served.clear();
  opened.length = 0;
  vi.unstubAllGlobals();
  useStore.setState({ level: null });
  useRaceStore.setState({ carPacks: [] });
});

const CATALOG = JSON.stringify({ format: '3dheat-catalog', version: 1, game: 'synth', items: [{ id: 'one', name: 'Synthetic one' }] });

describe("a host's maps and models on a guest's side", () => {
  it('are held in memory by hash, fetched past the browser\'s caches, and gone when the host stops', async () => {
    const item = share('model-pack', 'synth', { 'a.glb': 'first', 'b.glb': 'second' });
    const { files } = await fetchShared(item);
    expect(files.map((f) => f.name)).toEqual(['a.glb', 'b.glb']);
    expect(asked.length).toBe(3);
    expect(asked.every((a) => a.cache === 'no-store')).toBe(true);
    expect(opened).toEqual([]);
    expect(await isHeld(item)).toBe(true);
    expect(takenItems()).toEqual([{ manifest: item.manifest, kind: 'model-pack', game: 'synth' }]);
    // Asked for again in the same session: nothing is fetched.
    await fetchShared(item);
    expect(asked.length).toBe(3);
    // A figure worker reads a file by its address, and no longer once it is stopped.
    const h = sha(bytes('first'));
    const at = `shared:${h}:1:${heldUrl(h)}`;
    expect(sharedAt(at)).toMatchObject({ hash: h, scale: 1, figure: false });
    expect(new TextDecoder().decode((await sharedBytes(at))!)).toBe('first');
    expect(await dropTaken()).toEqual(['model-pack']);
    expect([heldBytes(), heldFile(h), heldUrl(h), await sharedBytes(at), await isHeld(item)]).toEqual([0, null, '', null, false]);
    await clearOldAssets();
    expect(opened).toEqual(['delete heat3d-assets-v1']);
  });

  it('a share that ends half way leaves nothing behind', async () => {
    const item = share('model-pack', 'synth', { 'a.glb': 'first', 'b.glb': 'second' });
    served.delete(sha(bytes('second')));
    await expect(fetchShared(item)).rejects.toThrow();
    expect(heldBytes()).toBeGreaterThan(0);
    await dropTaken();
    expect(heldBytes()).toBe(0);
  });

  it('what is still shared stays, files two items have in common too', async () => {
    const a = share('model-pack', 'synth', { 'a.glb': 'first', 'b.glb': 'both' });
    const b = share('model-pack', 'synth', { 'b.glb': 'both', 'c.glb': 'third' });
    await fetchShared(a);
    await fetchShared(b);
    // The same pack again, in its place: no kind went.
    expect(await dropTaken(new Set([b.manifest]))).toEqual([]);
    expect(heldFile(sha(bytes('first')))).toBeNull();
    expect(await isHeld(b)).toBe(true);
  });

  it("the host's map leaves the screen with its layouts; the guest's own stays", async () => {
    const own = { kind: 'model', name: 'mine.glb' } as never;
    useStore.setState({ level: own });
    const item = share('level', 'synth', { 'map.glb': 'x' });
    await fetchShared(item);
    await dropTaken();
    expect(useStore.getState().level).toBe(own);
    // The host's, with its brightness set by hand since: still the host's.
    await fetchShared(item);
    useStore.setState({ level: { kind: 'model', name: 'map.glb' } as never });
    const doc = { game: 'synth', level: 'map' } as never;
    const before = useLevelLayouts.getState().docs;
    useLevelLayouts.getState().add(doc);
    noteHostLevel(item.manifest, () => putBackLayouts(Object.keys(useLevelLayouts.getState().docs).filter((k) => !before[k]), before));
    useStore.getState().patchLevel({ brightness: 0.5 });
    expect(isHostLevel(useStore.getState().level)).toBe(true);
    expect(layoutsDoc('synth', 'map')).not.toBeNull();
    expect(await dropTaken()).toEqual(['level']);
    expect(useStore.getState().level).toBeNull();
    expect(layoutsDoc('synth', 'map')).toBeNull();
  });

  it("the names and cars the host gave go; the guest's own car file stays", async () => {
    const mine = { game: 'mine', source: '', cars: [], data: new ArrayBuffer(0) };
    useRaceStore.setState({ carPacks: [mine, { game: 'synth', source: '', cars: [], data: new ArrayBuffer(0), shared: true }] as never });
    const cars = share('cars', 'racer', { 'cars.json': '{}' });
    const names = share('catalog', 'synth', { 'synth.catalog.json': CATALOG });
    await fetchShared(cars);
    const { files } = await fetchShared(names);
    const aliases = { ...ALIASES };
    expect(await installSharedPack('catalog', 'synth', files)).toBe(true);
    expect([...sharedGames('catalog')]).toEqual(['synth']);
    expect((await dropTaken()).sort()).toEqual(['cars', 'catalog']);
    expect([...sharedGames('catalog')]).toEqual([]);
    expect(useRaceStore.getState().carPacks).toEqual([mine]);
    expect(ALIASES).toEqual(aliases);
  });
});
