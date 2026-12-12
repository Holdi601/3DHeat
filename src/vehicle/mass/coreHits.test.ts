/**
 * The native app's hit store (docs/vehicle-hits.md#in-the-app): the core holds the hits, the page only the vehicle
 * shown. Held here:
 * - the wire format and the core's answers, by the shared vector `native/vectors/hits/expected.json` (the core is
 *   held to the same in `native/crates/core/tests/hit_vectors.rs`):
 *     UPDATE_VECTORS=1 npx vitest run src/vehicle/mass/coreHits.test.ts
 * - the analysis worker with its hits in a core (a stand-in speaking the protocol, `hitsFixture.ts`) answers every
 *   question exactly as with its hits in the page: lists, plates, views, comparisons, charts, marks, a hit's card,
 *   the dashboards' table; and keeps none of the load's hits itself;
 * - the load's ceiling in the app is the machine's (`limitOf` 'machine'), and stops there; a core that refuses
 *   (memory full) stops it too; an older core leaves the hits in the page.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { create } from '@bufbuild/protobuf';
import { EnvelopeSchema, ProtocolVersion } from '../../data/native/gen/heat3d/v1/heat3d_pb';
import { HitStore } from './store';
import { CORE_BYTES_PER_HIT, CORE_SCHEMA, packHits, unpackRows } from './coreHits';
import { COUNTED, countsOf } from './queries';
import { COLUMN_NAMES, type HitBlock } from './types';
import { fakeCore, frameOf, PayloadWriter, syntheticBlocks } from './hitsFixture';
import { FlightCache, shellFor } from './ballistics';
import type { Facets, HitDetail, HitRows, LoadStats, ViewResult } from './hitWorker';

const dir = join(__dirname, '..', '..', '..', 'native', 'vectors', 'hits');
const expectedPath = join(dir, 'expected.json');
const update = !!process.env.UPDATE_VECTORS;

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

/** The vector's hits: four made-up matches on the load's codes, flights worked out (as the worker stages them). */
function vectorStore(): HitStore {
  const lists = new HitStore();
  const st = new HitStore(lists);
  for (const b of syntheticBlocks(11, 4, 30)) {
    st.add(b);
    st.deriveFlights();
  }
  return st;
}

function arraysOf(st: HitStore): ArrayBufferView[] {
  return [...COLUMN_NAMES.map((k) => st.cols[k] as ArrayBufferView), st.speed, st.speedSrc, st.descent, st.descentSrc];
}

/** What the core's selection reply carries: the hits' indices, then each column's values at them. */
function selectPayload(st: HitStore, idx: number[]): { payload: Uint8Array; index: { offset: bigint; length: bigint }; columns: { offset: bigint; length: bigint }[] } {
  const w = new PayloadWriter();
  const index = w.push(new Uint8Array(Uint32Array.from(idx).buffer));
  const columns = arraysOf(st).map((a, k) => {
    const width = CORE_SCHEMA[k].width;
    const g = new Uint8Array(idx.length * width);
    idx.forEach((i, r) => g.set(new Uint8Array(a.buffer, a.byteOffset + i * width, width), r * width));
    return w.push(g);
  });
  return { payload: w.done(), index, columns };
}

const trim = (a: ArrayLike<number>) => {
  const out = Array.from(a);
  while (out.length && out[out.length - 1] === 0) out.pop();
  return out;
};

describe('the core hit store, shared vectors', () => {
  const st = vectorStore();
  const code = (v: string) => st.vehicles.get(v)!;
  const selections = [
    { column: 'victim', codes: [code('tank_a')], offset: 0, limit: 0 },
    { column: 'victim', codes: [code('tank_b'), code('tank_c')], offset: 3, limit: 5 },
    { column: 'victim', codes: [], offset: 0, limit: 0 },
    { column: 'ammoType', codes: [1, 3], offset: 0, limit: 7 },
    { column: 'victimTeam', codes: [2], offset: 10, limit: 0 },
  ];
  const cols = st.cols as unknown as Record<string, ArrayLike<number>>;
  const made = {
    schema: CORE_SCHEMA,
    rows: st.n,
    batches: [
      { rows: 37, payload: hex(packHits(st.cols, st.derivedOf(0, st.n), 0, 37)) },
      { rows: st.n - 37, payload: hex(packHits(st.cols, st.derivedOf(0, st.n), 37, st.n)) },
    ],
    counts: Object.fromEntries(COUNTED.map((k) => [k, trim(countsOf(st)[k])])),
    selections: selections.map((q) => {
      const all: number[] = [];
      for (let i = 0; i < st.n; i++) if (q.codes.includes(cols[q.column][i])) all.push(i);
      const idx = all.slice(q.offset, q.limit ? q.offset + q.limit : undefined);
      return { ...q, total: all.length, index: idx, payload: hex(selectPayload(st, idx).payload) };
    }),
  };

  it('matches the vector (UPDATE_VECTORS=1 writes it)', () => {
    if (update) writeFileSync(expectedPath, JSON.stringify(made, null, 1) + '\n');
    expect(existsSync(expectedPath)).toBe(true);
    const want = JSON.parse(readFileSync(expectedPath, 'utf8'));
    expect(made).toEqual(want);
    expect(made.rows).toBeGreaterThan(100);
    expect(made.selections[0].total).toBeGreaterThan(5);
  });

  it('reads a selection page back into the same hits', () => {
    const q = made.selections[0];
    const sel = selectPayload(st, q.index);
    const env = create(EnvelopeSchema, { protocol: ProtocolVersion.CURRENT, body: { case: 'hitStoreRows', value: { total: BigInt(q.total), rows: BigInt(q.index.length), index: sel.index, columns: sel.columns } } });
    const frame = frameOf(env, sel.payload);
    const len = new DataView(frame.buffer).getUint32(0, true);
    const page = unpackRows(frame.buffer as ArrayBuffer, Math.ceil((4 + len) / 8) * 8, { total: BigInt(q.total), rows: BigInt(q.index.length), index: sel.index, columns: sel.columns });
    expect(Array.from(page.index)).toEqual(q.index);
    const sub = new HitStore(st);
    sub.appendRows(page.cols, page.derived);
    expect(sub.n).toBe(q.index.length);
    expect(sub.derived).toBe(sub.n);
    q.index.forEach((i, r) => {
      for (const k of COLUMN_NAMES) expect((sub.cols[k] as Uint8Array)[r]).toBe((st.cols[k] as Uint8Array)[i]);
      expect([sub.speed[r], sub.speedSrc[r], sub.descent[r], sub.descentSrc[r]]).toEqual([st.speed[i], st.speedSrc[i], st.descent[i], st.descentSrc[i]]);
    });
  });

  it('packs each column at an 8-byte boundary, in the schema order', () => {
    const p = packHits(st.cols, st.derivedOf(0, st.n), 0, 3);
    let size = 0;
    for (const c of CORE_SCHEMA) size += Math.ceil((3 * c.width) / 8) * 8;
    expect(p.length).toBe(size);
    expect(CORE_BYTES_PER_HIT).toBe(CORE_SCHEMA.reduce((a, c) => a + c.width, 0));
    expect(new Float32Array(p.buffer, 8 * Math.ceil(12 / 8), 3)[0]).toBe(st.cols.time[0]);
  });
});

describe('flights worked out', () => {
  it('give the same flight for a key whichever hit asked first (a vehicle alone matches the whole load)', () => {
    const shell = shellFor('APFSDS', 120, 1650)!;
    const a = new FlightCache(), b = new FlightCache();
    const ranges: [number, number][] = [[1000, 3], [1001.4, 2.6], [1002.2, 3.4], [998.7, 2.9]];
    const first = ranges.map(([r, h]) => a.solve(shell, r, h));
    const second = [...ranges].reverse().map(([r, h]) => b.solve(shell, r, h)).reverse();
    expect(second).toEqual(first);
  });
});

// ---------------------------------------------------------------- the worker, hits in the page vs in a core

type Reply = { type: string; id?: number; value?: unknown; message?: string; stats?: LoadStats };

interface Run {
  replies: Reply[];
  ask<T>(q: Record<string, unknown>): Promise<T>;
  stats(): LoadStats;
  mod: typeof import('./hitWorker');
  core: ReturnType<typeof fakeCore> | null;
}

const PLATES = [
  { name: 'front', part: 'hull', mm: 100, tris: new Float32Array([3, 0, -1, 3, 2, -1, 3, 0, 1, 3, 2, -1, 3, 2, 1, 3, 0, 1]) },
  { name: 'side', part: 'hull', mm: 30, tris: new Float32Array([-3, 0, 1, 3, 0, 1, -3, 2, 1, 3, 0, 1, 3, 2, 1, -3, 2, 1]) },
  { name: 'turret_front', part: 'turret', mm: 200, tris: new Float32Array([1, 2, -1, 1, 3, -1, 1, 2, 1]) },
];
const NAMES = ['front', 'side', 'turret_front'];

async function runWorker(blocks: HitBlock[], o: { core?: ReturnType<typeof fakeCore> | null; coreBudget?: number | null; budget?: number; appendBytes?: number } = {}): Promise<Run> {
  const replies: Reply[] = [];
  const waiters = new Map<number, (r: Reply) => void>();
  class FakeScan {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: unknown = null;
    postMessage(m: { type: string; index?: number }) {
      if (m.type !== 'scan') return;
      const b = blocks[m.index!];
      setTimeout(() => this.onmessage?.({ data: { type: 'block', index: m.index, block: b.cols.n ? structuredClone(b) : null, cached: false } }), 0);
    }
    terminate() {}
  }
  const self = {
    location: { origin: 'http://localhost' },
    postMessage: (m: Reply) => {
      replies.push(m);
      if (m.id !== undefined) waiters.get(m.id)?.(m);
    },
    onmessage: null as null | ((e: { data: unknown }) => void),
  };
  vi.stubGlobal('self', self);
  vi.stubGlobal('Worker', FakeScan);
  const core = o.core ?? null;
  vi.stubGlobal('fetch', async (url: unknown, init?: { body?: Uint8Array }) => (core && String(url).startsWith('http://core/') ? core.fetch(url, init) : { ok: false, status: 404 }));
  vi.resetModules();
  const mod = await import('./hitWorker');
  if (o.appendBytes) mod._appendBytes(o.appendBytes);
  const send = (data: unknown) => self.onmessage!({ data });
  const files = blocks.map((_, i) => new File(['x'], `m${i}.3dheat`));
  send({ type: 'load', files, total: files.length, tokens: null, core: core ? { url: 'http://core/v1', key: '' } : null, partNames: null, pose: false, cache: false, budget: o.budget ?? 1e12, coreBudget: core ? (o.coreBudget === undefined ? 1e12 : o.coreBudget) : null, jobs: 1, add: false });
  const last = () => [...replies].reverse().find((r) => r.type === 'progress')?.stats;
  // Until the load ends: every file read, or the rest left unread at the ceiling.
  for (let k = 0; k < 2000 && !(last() && !last()!.running && last()!.done + last()!.stopped >= files.length); k++) await new Promise((r) => setTimeout(r, 1));
  let id = 1;
  const ask = <T,>(q: Record<string, unknown>) =>
    new Promise<T>((resolve, reject) => {
      const n = id++;
      waiters.set(n, (r) => (r.type === 'answer' ? resolve(r.value as T) : reject(new Error(r.message))));
      send({ ...q, id: n });
    });
  // The catalogue's entries: tank_a and tank_b one family.
  send({ type: 'meta', meta: { tank_a: { name: 'A', cls: 'medium_tank', nation: 'x', br: { rb: 7 }, key: 'tank_a', family: 'fam' }, tank_b: { name: 'B', cls: 'medium_tank', nation: 'y', br: { rb: 8 }, key: 'tank_b', family: 'fam' }, tank_c: { name: 'C', cls: 'light_tank', nation: 'x', br: {}, key: 'tank_c', family: 'tank_c' } } });
  return { replies, ask, stats: () => last()!, mod, core };
}

afterEach(() => vi.unstubAllGlobals());

/** A view's result without its timing, its marks' indices (into the store it ran on) given as their hits' cards. */
async function comparable(run: Run, r: ViewResult, platesKey: string) {
  const cards: Omit<HitDetail, 'index'>[] = [];
  for (const i of Array.from(r.marks.index)) {
    const d = await run.ask<HitDetail>({ type: 'hit', index: i, platesKey });
    const { index: _drop, ...rest } = d;
    void _drop;
    cards.push(rest);
  }
  return { ...r, ms: 0, marks: { ...r.marks, index: null }, cards };
}

describe('the analysis worker with its hits in the core', () => {
  const blocks = syntheticBlocks(5, 24, 60);

  it('answers every question as with its hits in the page, and keeps none of them itself', async () => {
    const local = await runWorker(blocks);
    const page: Record<string, unknown> = {};
    const views = [
      { vehicle: 'tank_a', grouping: 'model', filter: {}, compare: null, plate: -1 },
      { vehicle: 'tank_a', grouping: 'family', filter: { calibre: [100, null] }, compare: null, plate: 0 },
      { vehicle: 'tank_b', grouping: 'model', filter: { results: ['penetration', 'kill'] }, compare: { field: 'kind', a: ['APFSDS'], b: ['HE', 'APHE'] }, plate: -1 },
      { vehicle: 'tank_c', grouping: 'model', filter: { maps: ['map_one', 'map_two'], won: 'won' }, compare: { field: 'map', a: ['map_one'], b: ['map_two'] }, plate: 1 },
    ];
    const run = async (w: Run) => {
      const out: Record<string, unknown> = { facets: await w.ask<Facets>({ type: 'facets' }) };
      for (const [k, v] of views.entries()) {
        const key = `k${k}`;
        out[`plates${k}`] = await w.ask({ type: 'plates', key, vehicle: v.vehicle, grouping: v.grouping, plates: PLATES, names: NAMES, turret: [0, 2, 0], gun: [1, 2.5, 0] });
        const r = await w.ask<ViewResult>({ type: 'view', vehicle: v.vehicle, grouping: v.grouping, platesKey: key, filter: v.filter, metric: 'rate', metricAuto: true, minHits: 3, centre: 'overall', compare: v.compare, marks: 40, markBy: 'result', charts: [{ field: 'angle', kind: 'rate', split: 'kind' }, { field: 'speed', kind: 'rate', split: 'kind' }, { field: 'distance', kind: 'rate', split: 'none' }, { field: 'calibre', kind: 'histogram', split: 'none' }], top: ['attacker', 'ammoName', 'kind', 'map'], plate: v.plate });
        out[`view${k}`] = await comparable(w, r, key);
        out[`rows${k}`] = await w.ask<HitRows>({ type: 'rows', vehicle: v.vehicle, grouping: v.grouping, filter: v.filter, platesKey: key, plateNames: NAMES, limit: 25 });
      }
      return out;
    };
    Object.assign(page, await run(local));
    expect(local.stats().limitOf).toBe('tab');
    expect(local.stats().core).toBe(0);
    const total = local.mod._store().n;
    expect(total).toBeGreaterThan(1000);

    const core = fakeCore();
    const remote = await runWorker(blocks, { core });
    const inCore = await run(remote);
    expect(inCore).toEqual(page);
    // The marks are real: the views drew some.
    expect((page.view0 as { cards: unknown[] }).cards.length).toBeGreaterThan(10);
    // The core holds every hit; the page's store none, the vehicle shown's alone.
    const st = remote.stats();
    expect(st.hits).toBe(total);
    expect(st.limitOf).toBe('machine');
    expect(st.core).toBeGreaterThan(0);
    expect([...core.stores.values()][0].rows).toBe(total);
    expect(remote.mod._store().n).toBe(0);
    const shown = await remote.mod._shown()!;
    expect(shown.n).toBe((page.facets as Facets).vehicles.find((v) => v.id === 'tank_c')!.hits);
    expect(shown.n).toBeLessThan(total / 2);
  });

  it('counts each hit once while batches go to the core in parts', async () => {
    // Batches of about 50 hits, each sent in appends of at most 50: a block of 60 makes a batch of two appends.
    const core = fakeCore();
    const run = await runWorker(blocks, { core, appendBytes: 50 * CORE_BYTES_PER_HIT });
    const total = [...core.stores.values()][0].rows;
    const seen = run.replies.filter((r) => r.type === 'progress').map((r) => r.stats!.hits);
    expect(core.calls.filter((c) => c === 'hitStoreAppend').length).toBeGreaterThan(blocks.length);
    expect(Math.max(...seen)).toBe(total);
    expect(run.stats().hits).toBe(total);
    for (let k = 1; k < seen.length; k++) expect(seen[k]).toBeGreaterThanOrEqual(seen[k - 1]);
  });

  it('stops at the machine figure, and says so', async () => {
    const core = fakeCore();
    const budget = 5 * 60 * CORE_BYTES_PER_HIT;
    const run = await runWorker(blocks, { core, coreBudget: budget });
    const st = run.stats();
    expect(st.limitOf).toBe('machine');
    expect(st.limit).toBe(budget);
    expect(st.stopped).toBeGreaterThan(0);
    expect(st.hits).toBe([...core.stores.values()][0].rows);
  });

  it('stops when the core says the machine is full, its hits counted as they are', async () => {
    const core = fakeCore({ refuseAfter: 700 });
    const run = await runWorker(blocks, { core });
    const st = run.stats();
    expect(st.stopped).toBeGreaterThan(0);
    expect(st.hits).toBe([...core.stores.values()][0].rows);
    expect(st.hits).toBeLessThanOrEqual(700);
    // Its lists still answer.
    const f = await run.ask<Facets>({ type: 'facets' });
    expect(f.vehicles.reduce((a, v) => a + v.hits, 0)).toBe(st.hits);
  });

  it('stops when the machine has less free than the reserve', async () => {
    const core = fakeCore({ available: 3 * 1024 ** 3, reserve: 3 * 1024 ** 3 - 400 * CORE_BYTES_PER_HIT });
    const run = await runWorker(blocks, { core });
    expect(run.stats().stopped).toBeGreaterThan(0);
  });

  it('keeps the hits in the page when the core has no hit store (an older core)', async () => {
    const core = fakeCore();
    const old = { ...core, fetch: async () => ({ ok: false, status: 500, arrayBuffer: async () => new ArrayBuffer(0) }) } as unknown as ReturnType<typeof fakeCore>;
    const run = await runWorker(blocks, { core: old, budget: 1e12 });
    const st = run.stats();
    expect(st.limitOf).toBe('tab');
    expect(st.core).toBe(0);
    expect(run.mod._store().n).toBe(st.hits);
    expect(st.hits).toBeGreaterThan(1000);
  });
});
