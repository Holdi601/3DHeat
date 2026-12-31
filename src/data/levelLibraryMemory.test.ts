import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The level library read without its levels (`levelDb.ts`): a list of names used to hold every kept level's geometry
 * and textures in memory at once, again after every map loaded and once for each panel that shows it. The databases
 * here are made up, and count what they hand out.
 */
type Rows = Map<string, Record<string, unknown>>;
const bases = new Map<string, Map<string, Rows>>();
/** Bytes of level geometry handed out, and the most by one request. */
let read = { all: 0, most: 0 };

const sizeOf = (v: unknown): number =>
  v instanceof ArrayBuffer ? v.byteLength : Array.isArray(v) ? v.reduce((n: number, x) => n + sizeOf(x), 0) : v && typeof v === 'object' ? Object.values(v).reduce((n: number, x) => n + sizeOf(x), 0) : 0;

function fakeIndexedDb() {
  const soon = (f: () => void) => setTimeout(f, 0);
  const store = (rows: Rows, over: () => void) => {
    const go = (f: () => unknown) => {
      const req = { result: undefined as unknown, error: null, onsuccess: null as (() => void) | null };
      soon(() => {
        req.result = f();
        const bytes = sizeOf(req.result);
        read = { all: read.all + bytes, most: Math.max(read.most, bytes) };
        req.onsuccess?.();
        soon(over);
      });
      return req;
    };
    return {
      get: (id: string) => go(() => structuredClone(rows.get(id))),
      getAll: () => go(() => [...rows.values()].map((r) => structuredClone(r))),
      getAllKeys: () => go(() => [...rows.keys()].sort()),
      put: (r: Record<string, unknown>) => go(() => void rows.set(r.id as string, structuredClone(r))),
      delete: (id: string) => go(() => void rows.delete(id)),
    };
  };
  return {
    open(name: string) {
      const isNew = !bases.has(name);
      if (isNew) bases.set(name, new Map());
      const stores = bases.get(name)!;
      const db = {
        objectStoreNames: { contains: (n: string) => stores.has(n) },
        createObjectStore: (n: string) => void stores.set(n, new Map()),
        transaction(n: string) {
          const t = { oncomplete: null as (() => void) | null, objectStore: () => store(stores.get(n)!, () => t.oncomplete?.()) };
          return t;
        },
        close() {},
      };
      const req = { result: db, onupgradeneeded: null as (() => void) | null, onsuccess: null as (() => void) | null };
      soon(() => {
        if (isNew) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

const LEVEL_BYTES = 1 << 20;
const level = (name: string) => ({
  vertices: new Float32Array(LEVEL_BYTES / 4),
  indices: new Uint32Array([0, 1, 2]),
  structureIndices: new Uint32Array(0),
  structureEdges: new Uint32Array(0),
  triangles: name.length,
  sourceTriangles: 1,
  game: `made:${name}`,
});

let lib: typeof import('./levelLibrary');
beforeEach(async () => {
  bases.clear();
  read = { all: 0, most: 0 };
  vi.stubGlobal('indexedDB', fakeIndexedDb());
  vi.stubGlobal('Worker', undefined);
  vi.resetModules();
  lib = await import('./levelLibrary');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the level library while maps are switched', () => {
  it('lists its levels without reading one of them, however many are kept', async () => {
    for (let n = 1; n <= 6; n++) await lib.saveModelLevel('x'.repeat(n), level('x'.repeat(n)));
    const all = await lib.listLevels();
    expect(all.map((m) => m.name).sort()).toEqual([1, 2, 3, 4, 5, 6].map((n) => 'x'.repeat(n)));
    expect(all[0].bytes).toBeGreaterThan(LEVEL_BYTES);
    expect(all[0]).not.toHaveProperty('vertices');
    expect(read.all).toBe(0);
  });

  it('reads levels kept by an older 3DHeat once, one at a time', async () => {
    for (const n of ['a', 'bb', 'ccc']) await lib.saveModelLevel(n, level(n));
    bases.delete('3dheat-level-list');
    expect((await lib.listLevels()).length).toBe(3);
    expect(read.all).toBeGreaterThanOrEqual(3 * LEVEL_BYTES);
    expect(read.most).toBeLessThan(2 * LEVEL_BYTES);
    const before = read.all;
    expect((await lib.listLevels()).map((m) => m.game).sort()).toEqual(['made:a', 'made:bb', 'made:ccc']);
    expect(read.all).toBe(before);
  });

  it('still lists the levels where their list cannot be kept', async () => {
    await lib.saveModelLevel('a', level('a'));
    const whole = fakeIndexedDb();
    vi.stubGlobal('indexedDB', { open: (n: string) => { if (n !== '3dheat') throw new Error('no room'); return whole.open(n); } });
    expect((await lib.listLevels()).map((m) => m.name)).toEqual(['a']);
  });

  it('leaves out a level deleted, and has one just written', async () => {
    const id = await lib.saveModelLevel('a', level('a'));
    const early = lib.listLevels();
    await lib.saveModelLevel('bb', level('bb'));
    expect((await lib.listLevels()).length).toBe(2);
    await early;
    await lib.deleteLevel(id);
    expect((await lib.listLevels()).map((m) => m.name)).toEqual(['bb']);
    expect(bases.get('3dheat-level-list')!.get('metas')!.size).toBe(1);
  });

  it('asks its worker once for everyone who wants the list, and ends it when it has nothing to do', async () => {
    vi.useFakeTimers();
    const made: { asked: { id: number; op: string }[]; ended: boolean; onmessage?: (e: unknown) => void; onerror?: (e: unknown) => void }[] = [];
    vi.stubGlobal('Worker', class {
      asked: { id: number; op: string }[] = [];
      ended = false;
      constructor() { made.push(this as never); }
      postMessage(m: { id: number; op: string }) { this.asked.push(m); }
      terminate() { this.ended = true; }
    });
    const three = Promise.all([lib.listLevels(), lib.listLevels(), lib.listLevels()]);
    expect(made[0].asked.length).toBe(1);
    made[0].onmessage!({ data: { id: made[0].asked[0].id, metas: [{ id: 'a', createdAt: 1 }] } });
    expect((await three).map((l) => l.length)).toEqual([1, 1, 1]);
    expect(made[0].ended).toBe(false);
    vi.advanceTimersByTime(5000);
    expect(made[0].ended).toBe(true);
    // The next one has a worker of its own; if that breaks, whoever waits is told.
    const next = lib.listLevels();
    expect(made.length).toBe(2);
    made[1].onerror!({ message: 'out of memory' });
    await expect(next).rejects.toThrow('out of memory');
    expect(made[1].ended).toBe(true);
  });
});
