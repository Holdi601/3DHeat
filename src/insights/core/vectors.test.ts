/**
 * The page's side and the core's side of the search pinned to the same written-down answers (`native/vectors/search`):
 * here the page asks what it asked then, and finds with the answers what it finds counting itself; the core's own test
 * (native/crates/search/tests/vectors.rs) gives those answers again. Written anew, after a change of what is counted, by
 *
 *   HEAT3D_SEARCH_SERVE=<serve.exe> HEAT3D_VECTORS=write npx vitest run src/insights/core/vectors.test.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Dataset } from '../../state/types';
import { FULL_SCOPE } from '../../volumes/stats';
import { searchAway } from '../away/run';
import { insightsSync } from '../run';
import { SEARCH_WORKERS, withThreads } from '../threads.testkit';
import type { InsightReport } from '../types';
import { BagReader, type Bag, type BagEntry } from './bag';
import type { CoreSearch } from './few';
import { messy, type Messy } from './messy.synth';
import { asNative, serve, written } from './serve.testkit';

const DIR = join(__dirname, '../../../native/vectors/search');
const WRITE = process.env.HEAT3D_VECTORS === 'write';
const CASES: Record<string, Messy> = {
  // With fights enough that how they were won is asked too.
  rounds: { seed: 21, by: 'match', matches: 2, said: 'alive', samples: 130 },
  air: { seed: 22, air: true, matches: 1, samples: 150 },
  sessions: { seed: 23, by: 'round', matches: 2, said: 'health', persons: 6, samples: 120 },
};

interface Ask {
  step: 'keep' | 'duels' | 'count';
  /** The plan. */
  json: object;
  head: BagEntry[];
  /** Base64. */
  bytes: string;
}
interface Vector {
  rows: number;
  /** Name, kind of value, base64. */
  columns: [string, string, string][];
  asks: Ask[];
}

const said = (r: InsightReport) => JSON.parse(JSON.stringify({ dataset: r.dataset, insights: r.insights, dropped: r.dropped, rejected: r.rejected, detectors: r.detectors.map(({ ms: _, ...d }) => d), lens: r.lens }));
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));

/** The steps, each answered by `answer`. */
const asking = (answer: (step: Ask['step'], json: object) => Promise<Bag>, gather: CoreSearch['gather'], close: () => void): CoreSearch => ({
  keep: (plan) => answer('keep', plan),
  gather,
  duels: (plan) => answer('duels', plan),
  count: (plan) => answer('count', plan),
  close,
});

/** `ds` as the core built it, of which the page holds every `step`-th row alone. */
function shareOf(ds: Dataset, step: number): Dataset {
  const rows = Uint32Array.from({ length: Math.ceil(ds.count / step) }, (_, i) => i * step);
  const at = <T>(a: T): T => (ArrayBuffer.isView(a) ? (a as unknown as Float32Array).constructor as unknown as { from(r: Uint32Array, f: (i: number) => number): T } : null)?.from(rows, (i) => (a as unknown as Float32Array)[i]) ?? a;
  const roles = Object.fromEntries((['px', 'py', 'pz', 'time', 'lifetime', 'yaw', 'pitch', 'personId', 'teamId', 'sessionId'] as const).map((k) => [k, at(ds[k])]));
  const whole = asNative(ds);
  return { ...whole, ...roles, count: rows.length, attrs: ds.attrs.map((a) => ({ ...a, data: at(a.data) })), native: { ...whole.native!, pageStep: step } } as Dataset;
}

function columnsOf(ds: Dataset): Vector['columns'] {
  const at = written(ds);
  const meta = JSON.parse(readFileSync(join(at.dir, 'meta.json'), 'utf8')) as { columns: [string, string, string][] };
  const out = meta.columns.map(([name, type, file]): [string, string, string] => [name, type, readFileSync(join(at.dir, file)).toString('base64')]);
  at.done();
  return out;
}

describe('the search as the core counts it, written down', () => {
  let undo = () => {};
  beforeAll(async () => {
    undo = await withThreads(SEARCH_WORKERS);
  });
  afterAll(() => undo());

  it.runIf(WRITE).each(Object.keys(CASES))('writes %s', async (name) => {
    const ds = messy(CASES[name]);
    const at = written(ds);
    const s = serve(at);
    const asks: Ask[] = [];
    await searchAway(
      asNative(ds),
      FULL_SCOPE,
      null,
      {},
      asking(async (step, json) => {
        const b = await s[step](json as never);
        asks.push({ step, json: plain(json), head: b.head, bytes: Buffer.from(b.bytes).toString('base64') });
        return b;
      }, s.gather, s.close),
    );
    at.done();
    mkdirSync(DIR, { recursive: true });
    writeFileSync(join(DIR, `${name}.json.gz`), gzipSync(JSON.stringify({ rows: ds.count, columns: columnsOf(ds), asks } satisfies Vector), { level: 9 }));
  });

  it.each(Object.keys(CASES).flatMap((name) => [[name, 1], [name, 7]] as const))('is asked the same and says the same: %s, the page holding every %d. row', async (name, step) => {
    const v = JSON.parse(gunzipSync(readFileSync(join(DIR, `${name}.json.gz`))).toString()) as Vector;
    const ds = messy(CASES[name]);
    expect(ds.count).toBe(v.rows);
    expect(columnsOf(ds)).toEqual(v.columns);
    const rows = { kept: new Uint32Array(0), added: new Uint32Array(0) };
    const r = await searchAway(
      shareOf(ds, step),
      FULL_SCOPE,
      null,
      {},
      asking(async (step, json) => {
        const q = plain(json);
        const a = v.asks.find((x) => x.step === step);
        expect(q).toEqual(a!.json);
        const b = Buffer.from(a!.bytes, 'base64');
        const bag: Bag = { head: a!.head, bytes: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer };
        if (step !== 'count') rows[step === 'keep' ? 'kept' : 'added'] = new BagReader(bag).get('rows', 'u32').slice();
        return bag;
      }, async (names, added) => {
        // Which columns are asked for depends on what earlier searches of the same page read: straight from the data.
        const at = added ? rows.added : rows.kept;
        const cols = names.map((n) => v.columns.find((c) => c[0] === n)!);
        const bytes = new ArrayBuffer(at.length * 8 * names.length);
        const head = cols.map(([n, type, b64], i): BagEntry => {
          const T = type === 'f32' ? Float32Array : type === 'u16' ? Uint16Array : Uint32Array;
          const raw = Buffer.from(b64, 'base64');
          const all = new T(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer);
          new T(bytes, i * at.length * 8, at.length).set(Array.from(at, (r) => all[r]));
          return [n, type as BagEntry[1], i * at.length * 8, at.length];
        });
        return { head, bytes };
      }, () => {}),
    );
    expect(said(r)).toEqual(said(insightsSync(ds, FULL_SCOPE, null, { filters: [], session: -1 })));
  });
});
