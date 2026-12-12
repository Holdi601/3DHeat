/**
 * The dataset build's shared vectors (`native/vectors/build`): what the web
 * app's own build makes of each case, written down in `expected.json`. The
 * native core's build is held to the same file
 * (`native/crates/core/tests/build_vectors.rs`), so the two cannot drift apart.
 *
 * The `blocks` cases are loads the page parses itself (CSV, ISO-8601 times,
 * Tacview, OCAP, a mix): in the app the core builds them of the page's blocks
 * (`blocks.ts`). For those the requests the page sends the core are written
 * down too (`blocks.json`: the blocks, each CSV file's scan, the derived
 * columns' plan), and the core must build the same dataset of them.
 *
 *   UPDATE_VECTORS=1 npx vitest run src/data/native/buildVectors.test.ts
 *
 * rewrites `expected.json` and `blocks.json` after a deliberate change to the
 * build; without it the test checks the web build still makes exactly what the
 * files say.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ingestFiles, streamFiles } from '../ingestFiles';
import { ingestCsv } from '../ingest';
import { deriveProbe, type DeriveProbe } from '../builder';
import { deriveHold, derivePlan, deriveSets, derives, type DeriveMeta } from '../derivePlan';
import { applyHints } from '../automap';
import { detectFormat, previewSource } from '../sourcePreview';
import { emptyColumnMapping, type ColumnMapping, type Dataset } from '../../state/types';
import { describeBuilt } from './build';
import { CoreBlockSink, coreCsvBlock } from './blocks';
import { BlockAppendedSchema, BuildBegunSchema, ClosedSchema, CsvBlockScannedSchema, EnvelopeSchema, ProtocolVersion, type Envelope } from './gen/heat3d/v1/heat3d_pb';
import type { CoreEndpoint } from './core';

const dir = join(__dirname, '..', '..', '..', 'native', 'vectors', 'build');
interface Case {
  name: string;
  files: string[];
  mapping: Partial<ColumnMapping> | 'hints';
  stride: number;
  blocks?: boolean;
}
// The text files (CSV, Tacview) are kept in texts.json: written out next to the others when missing.
for (const [name, text] of Object.entries(JSON.parse(readFileSync(join(dir, 'texts.json'), 'utf8')) as Record<string, string>))
  if (!existsSync(join(dir, name))) writeFileSync(join(dir, name), text);
const cases = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8')) as Case[];
const expectedPath = join(dir, 'expected.json');
const blocksPath = join(dir, 'blocks.json');
const update = !!process.env.UPDATE_VECTORS;

afterEach(() => {
  deriveProbe.on = null;
  vi.unstubAllGlobals();
});

const fileOf = (f: string) => new File([readFileSync(join(dir, f))], f);

/** A case's mapping, and the header the CSV reader needs: the files' own reading instructions where it says so. */
async function setupOf(c: Case): Promise<{ files: File[]; mapping: ColumnMapping; columns: string[] }> {
  const files = c.files.map(fileOf);
  const firstText = files.find((f) => detectFormat(f.name) === 'csv');
  const columns = firstText ? (await previewSource(firstText)).columns : [];
  if (c.mapping === 'hints') {
    const p = await previewSource(files[0]);
    return { files, mapping: applyHints(emptyColumnMapping(), p.hints!, p.columns, p.numeric, p.constant ?? []), columns };
  }
  return { files, mapping: { ...emptyColumnMapping(), ...c.mapping } as ColumnMapping, columns };
}

/** A case's dataset as the web app builds it, in the form both tests compare, and what its added columns came from. */
async function webBuild(c: Case) {
  const { files, mapping, columns } = await setupOf(c);
  let probe: DeriveProbe | null = null;
  deriveProbe.on = (p) => (probe = p);
  const { dataset, failures } = await ingestFiles({ files, mapping, columns, name: 'vectors', stride: c.stride });
  deriveProbe.on = null;
  return { described: describeBuilt(dataset as Dataset, failures.map((f) => f.file)), probe: probe as DeriveProbe | null, failed: failures.map((f) => f.file) };
}

// ---------------------------------------------------------------- the requests the page sends the core

const fakeCore: CoreEndpoint = { url: 'http://core.test/v1', key: '' };

function replyFrame(id: bigint, body: Envelope['body']): ArrayBuffer {
  const bytes = toBinary(EnvelopeSchema, create(EnvelopeSchema, { protocol: ProtocolVersion.CURRENT, replyTo: id, body }));
  const out = new Uint8Array(Math.ceil((4 + bytes.length) / 8) * 8);
  new DataView(out.buffer).setUint32(0, bytes.length, true);
  out.set(bytes, 4);
  return out.buffer;
}

/** Stands in for the core: each request frame written down, answered as the core would in kind. */
function recordRequests(answer: (env: Envelope) => Envelope['body']): Uint8Array[] {
  const sent: Uint8Array[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: { body: Uint8Array }) => {
    const req = new Uint8Array(init.body);
    sent.push(req);
    const len = new DataView(req.buffer, req.byteOffset).getUint32(0, true);
    const env = fromBinary(EnvelopeSchema, req.subarray(4, 4 + len));
    return { ok: true, status: 200, arrayBuffer: async () => replyFrame(env.id, answer(env)) };
  });
  return sent;
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');

/** Each set's distinct label combinations, as the core gives them (`deriveVectors.test.ts`). */
function combosOf(p: DeriveProbe, set: string[]): number[][] {
  const cols = set.map((n) => p.cats.find((c) => c.name === n)!);
  const seen = new Map<string, number[]>();
  for (let r = 0; r < p.n; r++) {
    const k = cols.map((c) => Math.min(c.data[r], c.labels.length));
    seen.set(k.join(','), k);
  }
  return [...seen.values()];
}

/** What the page sends the core for a `blocks` case: the build of its blocks, and each CSV file's scan. */
async function blocksOf(c: Case, web: Awaited<ReturnType<typeof webBuild>>) {
  const { files, mapping, columns } = await setupOf(c);
  let rows = 0n;
  const frames = recordRequests((env) => {
    if (env.body.case === 'beginBuild') return { case: 'buildBegun', value: create(BuildBegunSchema) };
    if (env.body.case === 'appendBlock') {
      rows += env.body.value.rows;
      return { case: 'blockAppended', value: create(BlockAppendedSchema, { rows }) };
    }
    return { case: 'closed', value: create(ClosedSchema) };
  });
  await streamFiles({ files, mapping, columns, name: 'vectors', stride: c.stride, sink: new CoreBlockSink(fakeCore, 'vectors') });
  vi.unstubAllGlobals();

  // Each CSV file as the app's core reads it (`ScanCsvBlock`): the scan request, and every time label's seconds.
  const scans: Record<number, string> = {};
  const isoSeconds: Record<string, number | null> = {};
  for (let i = 0; i < files.length; i++) {
    if (detectFormat(files[i].name) !== 'csv') continue;
    const sent = recordRequests(() => ({ case: 'csvBlockScanned', value: create(CsvBlockScannedSchema, { rows: 1n, timeLabels: ['2000-01-01T00:00:00Z'] }) }));
    await ingestCsv(files[i], mapping, columns, () => {}, c.stride, undefined, coreCsvBlock(fakeCore, { token: files[i].name, member: '' }, 'vectors', i));
    vi.unstubAllGlobals();
    scans[i] = b64(sent[0]);
    if (mapping.timeUnit === 'iso8601' && mapping.time) {
      const text = readFileSync(join(dir, files[i].name), 'utf8').split('\n');
      const col = text[0].split(',').indexOf(mapping.time);
      for (const line of text.slice(1)) {
        if (!line) continue;
        const label = line.split(',')[col] ?? '';
        const t = Date.parse(label);
        isoSeconds[label] = Number.isNaN(t) ? null : t / 1000;
      }
    }
  }

  // The added columns' plan, as the page works it out of the core's answer (`deriveInCore`).
  const derive = derives(mapping);
  let plan: unknown = null;
  let sets: string[][] = [];
  let cats: DeriveMeta['cats'] = [];
  if (derive && web.probe) {
    const p = web.probe;
    const meta: DeriveMeta = { rows: p.n, cats: p.cats.map((x) => ({ name: x.name, labels: x.labels })), nums: p.nums, time: !!p.time, person: !!p.person, session: !!p.session, personLabels: p.personLabels };
    sets = deriveSets(meta);
    plan = derivePlan(meta, sets.map((s) => combosOf(p, s))).plan;
    cats = meta.cats;
  }
  // The files whose blocks the frames hold, in order: every file that did not fail.
  const blockFiles = c.files.map((f, i) => (web.failed.includes(f) ? -1 : i)).filter((i) => i >= 0);
  return { frames: frames.map(b64), blockFiles, names: c.files, scans, isoSeconds, derive, hold: derive ? deriveHold(mapping) : [], sets, cats, plan };
}

/** The vector files a case needs that are not on disk (they are committed; `make-build-vectors.mjs` makes them again). */
const missing = cases.flatMap((c) => c.files).filter((f) => !existsSync(join(dir, f)));

describe('the dataset build vectors', () => {
  it('are on disk', () => {
    expect(missing, `missing build vectors - run: node native/vectors/make-build-vectors.mjs`).toEqual([]);
  });

  it.skipIf(missing.length > 0)('are what the web build makes', async () => {
    const got: Record<string, unknown> = {};
    const blocks: Record<string, unknown> = {};
    for (const c of cases) {
      const web = await webBuild(c);
      got[c.name] = web.described;
      if (c.blocks) blocks[c.name] = await blocksOf(c, web);
    }
    if (update || !existsSync(expectedPath) || !existsSync(blocksPath)) {
      writeFileSync(expectedPath, JSON.stringify(got, null, 1) + '\n');
      writeFileSync(blocksPath, JSON.stringify(blocks, null, 1) + '\n');
      return;
    }
    const expected = JSON.parse(readFileSync(expectedPath, 'utf8')) as Record<string, unknown>;
    expect(JSON.parse(JSON.stringify(got))).toEqual(expected);
    const wrote = JSON.parse(readFileSync(blocksPath, 'utf8')) as Record<string, unknown>;
    expect(JSON.parse(JSON.stringify(blocks))).toEqual(wrote);
  }, 120_000);

  it('cover every format the page parses for the core', () => {
    const formats = new Set(cases.filter((c) => c.blocks).flatMap((c) => c.files.map((f) => detectFormat(f))));
    expect([...formats].sort()).toEqual(['acmi', 'csv', 'ocap', 'parquet']);
    expect(cases.some((c) => c.blocks && typeof c.mapping === 'object' && c.mapping.timeUnit === 'iso8601' && c.files.some((f) => f.endsWith('.csv')))).toBe(true);
    expect(cases.some((c) => c.blocks && new Set(c.files.map((f) => detectFormat(f))).size > 1)).toBe(true);
  });
});
