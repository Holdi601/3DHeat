/**
 * Datasets built by the native core (Stage 2c, `docs/native-app.md`).
 *
 * In the app the core reads a Parquet selection and does everything the page's
 * own build does after reading (`ingestFiles`, `DatasetBuilder.finish`): the
 * merge, the time base, the sort, the extent, the roster, the sessions, the
 * lifetimes. The page then takes the finished columns and the engine the
 * finished GPU chunks, so nothing is built twice. This file holds the page's
 * side: whether a load may be built there, the request, and the dataset made of
 * the answer. `describeBuilt` writes a dataset down in the form the shared
 * vectors compare (`native/vectors/build`).
 */

import { readShort, rowsKnown } from '../shortfall';
import type { ColumnMapping, Dataset, GeoReference, NativeChunk, NativeDatasetInfo } from '../../state/types';
import { emptyBounds } from '../../state/types';
import { keptColumn, type Form, type Values } from '../packed';
import { MAX_VALUES } from '../values';
import { MAX_GROUPS } from '../../render/types';
import { onDemandOf } from '../columnSource';
import { cutsStarts } from '../startRows';
import { deriveHold, derivePlan, derives, deriveSets, type DeriveCat, type DeriveMeta } from '../derivePlan';
import { detectFormat } from '../sourcePreview';
import { geoOfHints, parseHints } from '../automap';
import { mergeGeo } from '../builder';
import { activeClauses } from '../rowFilter';
import { NATIVE_PAGE_ROWS } from '../memory';
import { msg, MsgError, say, sayDataset, type Msg } from '../msg';
import type { LoaderProgress } from '../loader';
import { call, coreEndpoint, NativeError, view, type CoreEndpoint } from './core';
import { teamMapOf } from '../teamSides';
import { clauseOf } from './readers';
import type { NativeFileRef } from './files';
import { holdShared, prepareShared, releaseOwned, releaseShared, sharedAvailable, takeShared } from './shared';
import { ChunkPart, ErrorCode, type DatasetBuilt, type DatasetColumn } from './gen/heat3d/v1/heat3d_pb';
import { datasetMappingOf } from './mapping';
import type { StreamedLoad } from './blocks';

type Typed = Float32Array | Float64Array | Uint32Array | Uint16Array | Uint8Array;

function base64(a: Typed): string {
  const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** A typed array as its type and little-endian bytes, or null. */
function packed(a: Typed | null | undefined): { type: string; b64: string } | null {
  if (!a) return null;
  const type =
    a instanceof Float32Array ? 'f32' : a instanceof Float64Array ? 'f64' : a instanceof Uint32Array ? 'u32' : a instanceof Uint16Array ? 'u16' : 'u8';
  return { type, b64: base64(a) };
}

/** What the vectors compare of a built dataset: every column and every fact the build decides. */
export function describeBuilt(ds: Dataset, failedFiles: string[]) {
  return {
    count: ds.count,
    failed: failedFiles,
    px: packed(ds.px),
    py: packed(ds.py),
    pz: packed(ds.pz),
    time: packed(ds.time),
    epochMs: ds.epochMs,
    timeOrigin: ds.timeOrigin,
    timeRange: ds.timeRange,
    yaw: packed(ds.yaw),
    pitch: packed(ds.pitch),
    personId: packed(ds.personId),
    personLabels: ds.personLabels,
    teamId: packed(ds.teamId),
    teamLabels: ds.teamLabels,
    sessionId: packed(ds.sessionId),
    sessionLabels: ds.sessionLabels,
    sessionRows: packed(ds.sessionRows),
    sessionStart: packed(ds.sessionStart),
    sessionEnd: packed(ds.sessionEnd),
    personTeam: packed(ds.personTeam),
    personSlot: packed(ds.personSlot),
    teamSizes: packed(ds.teamSizes),
    lifetime: packed(ds.lifetime),
    maxLifetimeGap: ds.maxLifetimeGap,
    personShared: packed(ds.personShared),
    // Category ids as 32 bits whatever they are held in (the app's core holds them in 16): the ids are the build's, the width is storage.
    attrs: ds.attrs.map((a) => ({ name: a.name, kind: a.kind, min: a.min, max: a.max, categories: a.categories ?? null, data: packed(a.data instanceof Uint16Array || a.data instanceof Uint8Array ? Uint32Array.from(a.data) : (a.data as Typed)) })),
    bounds: ds.bounds,
    recordingsAligned: ds.recordingsAligned ?? 0,
    series: ds.series ?? null,
    warnings: (ds.said?.warnings ?? []).map((w) => (typeof w === 'string' ? w : { key: w.key, values: w.values ?? {} })),
    notes: (ds.said?.notes ?? []).map((w) => (typeof w === 'string' ? w : { key: w.key, values: w.values ?? {} })),
  };
}

// ---------------------------------------------------------------- the load

/**
 * The most rows the page keeps of a load the core built (`memory.ts`). 200
 * million rows are about 6 GB of columns, well inside what a page can hold, and
 * each column stays under the 2 GiB a single buffer may have.
 */
export { NATIVE_PAGE_ROWS };

/**
 * Why the core does not build this load, or null when it does. The core builds
 * a selection of Parquet tables named to it; the columns the page's build adds
 * on top (Event type, Player or AI, Vehicle class, Target class, the value
 * columns) the core works out too, by the page's plan (`derivePlan.ts`, FB12-D1).
 */
export function nativeBuildRefusal(files: File[], refs: Array<NativeFileRef | null>, mapping: ColumnMapping): string | null {
  if (files.length === 0) return 'no files';
  if (refs.some((r) => !r)) return 'a file the core cannot open';
  if (files.some((f) => detectFormat(f.name) !== 'parquet')) return 'not all Parquet';
  if (mapping.time && mapping.timeUnit === 'iso8601') return 'ISO-8601 times';
  return null;
}

/**
 * Where a load in the app is built: `core` (the core reads the Parquet tables
 * itself), `blocks` (the worker parses, the core merges and finishes, FB12-D1)
 * or `page` (switched off for comparing). Both core paths are judged against the
 * machine, never the tab (`buildsInCore`).
 */
export type BuildPath = 'core' | 'blocks' | 'page';

export function buildPath(
  files: File[],
  refs: Array<NativeFileRef | null>,
  mapping: ColumnMapping,
  off: { native?: boolean; blocks?: boolean } = {},
): { path: BuildPath; why: string | null } {
  if (off.native) return { path: 'page', why: 'switched off' };
  const why = nativeBuildRefusal(files, refs, mapping);
  if (!why) return { path: 'core', why };
  return { path: off.blocks || files.length === 0 ? 'page' : 'blocks', why };
}

/** One step of `DeriveColumns`, its JSON answer and the columns it added. */
async function deriveStep(core: CoreEndpoint, handle: bigint, step: 'inputs' | 'apply', json: unknown) {
  const r = await call(core, { case: 'deriveColumns', value: { handle, step, json: JSON.stringify(json) } }, 'columnsDerived');
  return r.body;
}

/**
 * The columns the page's build adds, worked out by the core over every row it
 * holds (`derivePlan.ts`): the attributes it added, in the page's order. Every
 * load gets its plan; a failure here is an error, never a refusal (`afterBuild`).
 */
async function deriveInCore(core: CoreEndpoint, built: DatasetBuilt): Promise<{ attrs: DatasetBuilt['attrs']; ms: number }> {
  const t0 = performance.now();
  const first = JSON.parse((await deriveStep(core, built.handle, 'inputs', { sets: [] })).json) as { cats: DeriveCat[] };
  const meta: DeriveMeta = {
    rows: Number(built.rows),
    cats: first.cats,
    nums: built.attrs.filter((a) => a.numeric).map((a) => a.name),
    time: built.columns.includes('@time'),
    person: built.columns.includes('@person'),
    session: built.columns.includes('@session'),
    personLabels: built.personLabels,
  };
  const sets = deriveSets(meta);
  const combos = sets.length ? (JSON.parse((await deriveStep(core, built.handle, 'inputs', { sets })).json) as { combos: number[][][] }).combos : [];
  const got = derivePlan(meta, combos);
  const r = await deriveStep(core, built.handle, 'apply', got.plan);
  return { attrs: r.attrs, ms: performance.now() - t0 };
}

type Ctor = Float32ArrayConstructor | Uint32ArrayConstructor | Uint16ArrayConstructor | Uint8ArrayConstructor;
const CTORS: Record<string, Ctor> = { f32: Float32Array, u32: Uint32Array, u16: Uint16Array, u8: Uint8Array };

/** What a reply brings a column in: its frame, and the shared buffers of it taken so far (columns may name the same one). */
interface Reply {
  frame: ArrayBuffer;
  payloadAt: number;
  taken: Map<bigint, Promise<ArrayBuffer>>;
}

/** `count` elements of a reply: from shared memory (`id`), or a view over the frame it came in. */
async function elements(C: Ctor, at: Parameters<typeof view>[1], id: bigint, count: number, reply: Reply, handle: bigint): Promise<Typed> {
  if (!id) return view(reply, at, C as unknown as Float32ArrayConstructor) as unknown as Typed;
  let got = reply.taken.get(id);
  if (!got) {
    got = takeShared(Number(id)).then((buf) => {
      // Given back with the dataset (`closeNative`), not when the collector gets to it.
      holdShared(Number(handle), buf);
      return buf;
    });
    reply.taken.set(id, got);
  }
  // A shared buffer is at least 8 bytes: the column is its first `count` elements.
  return new C(await got, 0, count);
}

/** One column of a reply, as it is kept (`packed.ts`; the core's side is packed.rs). */
async function formOf(c: DatasetColumn, reply: Reply, handle: bigint): Promise<Form> {
  if (c.form === 'same') return { kind: 'same', value: c.rest };
  const C = CTORS[c.element] ?? Float32Array;
  if (c.form !== 'sparse') return { kind: 'dense', data: (await elements(C, c.values, c.sharedId, Number(c.count), reply, handle)) as Values };
  const words = Math.ceil(Number(c.count) / 32);
  const [at, values] = await Promise.all([elements(Uint32Array, c.presence, c.presenceId, words * 2, reply, handle), elements(C, c.values, c.sharedId, Number(c.filled), reply, handle)]);
  return { kind: 'sparse', rest: c.rest, at: { bits: at.subarray(0, words) as Uint32Array, before: at.subarray(words) as Uint32Array }, values: values as Values };
}

/**
 * Columns of a built dataset (the page's copy), shared when the window can take them. `packed`: the attributes in the
 * bytes their values need; the roles are a value a row always.
 */
async function readForms(core: CoreEndpoint, handle: bigint, names: string[], packed: boolean): Promise<Map<string, { form: Form; info: DatasetColumn }>> {
  const out = new Map<string, { form: Form; info: DatasetColumn }>();
  const shared = sharedAvailable();
  if (shared) prepareShared();
  // Without shared memory one column a request: each frame is then one column's buffers, viewed in place.
  for (const ask of shared ? [names] : names.map((n) => [n])) {
    const r = await call(core, { case: 'readDatasetColumns', value: { handle, names: ask, shared, packed } }, 'datasetColumns');
    const reply: Reply = { frame: r.frame, payloadAt: r.payloadAt, taken: new Map() };
    const got = await Promise.all(r.body.columns.map((c) => formOf(c, reply, handle)));
    r.body.columns.forEach((c, i) => out.set(c.name, { form: got[i], info: c }));
  }
  return out;
}

/** One chunk part, packed by the core, and how to give its bytes back once they are on the GPU. */
export async function readChunk(core: CoreEndpoint, info: NativeDatasetInfo, index: number, part: 'positions' | 'times', teamMap = 0): Promise<{ words: Uint32Array; done: () => void }> {
  const shared = info.shared && sharedAvailable();
  const r = await call(
    core,
    { case: 'readChunk', value: { handle: BigInt(info.handle), index, part: part === 'positions' ? ChunkPart.POSITIONS : ChunkPart.TIMES, shared, teamMap } },
    'chunkData',
  );
  if (r.body.sharedId) {
    const buf = await takeShared(Number(r.body.sharedId));
    return { words: new Uint32Array(buf), done: () => releaseShared(buf) };
  }
  return { words: view(r, r.body.data, Uint32Array), done: () => {} };
}

let teamMapIds = 0;

/** `localStorage['heat3d.coreTeamMap'] = 'off'`: the core packs the data's own teams (probes: what it did before). */
function teamMapOff(): boolean {
  try {
    return globalThis.localStorage?.getItem('heat3d.coreTeamMap') === 'off';
  } catch {
    return false;
  }
}
const coreTeamMaps = new WeakMap<Dataset, Promise<number>>();
/**
 * How long the core may take to take a team map: past it the data's own teams are packed (said on the console and
 * as a problem report), and the next call asks again. Without it a core that never answered held the dataset's
 * chunks (and the view waiting on them) for good.
 */
export const TEAM_MAP_TIMEOUT_MS = 15_000;

/**
 * The core's id for the team map of a core-built dataset whose sides the page lined up (`data/teamSides.ts`
 * `teamMapOf`): sent once (`SetTeamMap`), so the chunks the core packs carry the teams the page shows. 0 where
 * there is none (the data's own teams), where the core could not take it, and where it did not answer within
 * `TEAM_MAP_TIMEOUT_MS` (said on the console).
 */
export function coreTeamMap(ds: Dataset, timeoutMs = TEAM_MAP_TIMEOUT_MS): Promise<number> {
  const info = ds.native;
  const spec = info ? teamMapOf(ds) : undefined;
  if (!info || !spec || teamMapOff()) return Promise.resolve(0);
  let got = coreTeamMaps.get(ds);
  if (!got) {
    const id = ++teamMapIds;
    const asked = coreEndpoint()
      .then((core) =>
        call(
          core,
          {
            case: 'setTeamMap',
            value: { handle: BigInt(info.handle), id, roundColumn: spec.roundColumn ?? '', parts: spec.parts.map((p) => ({ session: p.session, round: BigInt(p.round), teams: p.teams })), fallback: spec.fallback },
          },
          'teamMapSet',
        ),
      )
      .then(() => id)
      .catch((e: unknown) => {
        console.warn(`[3dheat native] the core packs the data's own teams: ${e instanceof Error ? e.message : String(e)}`);
        return 0;
      });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<number>((resolve) => {
      timer = setTimeout(() => {
        // Asked again next time: a core that was only busy takes it then.
        if (coreTeamMaps.get(ds) === got) coreTeamMaps.delete(ds);
        console.warn(`[3dheat native] the core did not take the team map within ${Math.round(timeoutMs / 1000)} s: the data's own teams are packed`);
        void import('../../crash/capture')
          .then((m) => m.reportProblem('error', 'warning', 'the core did not answer the team map in time', { name: 'CoreTimeout', message: `setTeamMap took longer than ${timeoutMs} ms` }))
          .catch(() => {});
        resolve(0);
      }, timeoutMs);
    });
    got = Promise.race([asked.finally(() => clearTimeout(timer)), late]);
    coreTeamMaps.set(ds, got);
  }
  return got;
}

/** One chunk's rows of a column, as the GPU's filter columns take them; null when there is no such column. */
export async function readChunkColumn(core: CoreEndpoint, info: NativeDatasetInfo, index: number, column: string): Promise<{ values: Float32Array; done: () => void } | null> {
  const shared = info.shared && sharedAvailable();
  const r = await call(core, { case: 'readDatasetColumns', value: { handle: BigInt(info.handle), names: [column], byChunk: true, chunk: index, shared } }, 'datasetColumns');
  const c = r.body.columns[0];
  if (!c) return null;
  if (c.sharedId) {
    const buf = await takeShared(Number(c.sharedId));
    return { values: new Float32Array(buf, 0, Number(c.count)), done: () => releaseShared(buf) };
  }
  return { values: view(r, c.values, Float32Array), done: () => {} };
}

/** A column the core read from the files when asked: the page's rows of it, as an attribute. */
export async function readOnDemand(core: CoreEndpoint, handle: number, name: string): Promise<Dataset['attrs'][number] | null> {
  const got = (await readForms(core, BigInt(handle), [name], true)).get(name);
  if (!got) return null;
  const { info: i, form } = got;
  return keptColumn(i.numeric ? { name, kind: 'number', min: i.min, max: i.max } : { name, kind: 'category', min: i.min, max: i.max, categories: i.categories }, Number(i.count), form);
}

/** How long after a dataset is given back its shared columns are released in the page. */
export const RELEASE_AFTER_MS = 5000;

/** Gives the core's copy back, and the page's shared columns of it. */
export function closeNative(core: CoreEndpoint, handle: number, releaseAfterMs = RELEASE_AFTER_MS): void {
  void call(core, { case: 'closeDataset', value: { handle: BigInt(handle) } }, 'closed').catch(() => {});
  // The page's columns of it, a moment later: a frame or a panel still finishing with the old dataset
  // reads them meanwhile (a released buffer reads as empty).
  setTimeout(() => releaseOwned(handle), releaseAfterMs);
}

function failureMsg(f: DatasetBuilt['files'][number], file: string): Msg | string {
  if (f.failureKey) return msg(f.failureKey, { file, ...f.failureParams });
  return f.failureText || 'unreadable';
}

export interface NativeBuildOptions {
  core: CoreEndpoint;
  files: File[];
  refs: NativeFileRef[];
  mapping: ColumnMapping;
  name: string;
  stride: number;
  expectedRows: number;
  onProgress?: (p: LoaderProgress) => void;
  /** The most rows the page keeps (`NATIVE_PAGE_ROWS`). */
  pageRows?: number;
  /** Bytes the page has for them: past `pageRows` it still keeps every row where they fit (`BuildDataset.page_room`). */
  pageRoom?: number;
}

/** Timings of the last native build, for the app's probes. */
export const nativeBuildStats: { last: Record<string, number> | null } = { last: null };

const ROLES_PER_ROW = ['@px', '@py', '@pz', '@time', '@lifetime', '@yaw', '@pitch', '@person', '@team', '@session'];

/**
 * A Parquet selection built by the core into the dataset the page's own build
 * would make (`ingestFiles`), the columns taken over without a copy where the
 * window allows. Throws `NativeError` UNSUPPORTED when the core turns the load
 * down; the caller then builds it in the page.
 */
export async function nativeBuild(o: NativeBuildOptions): Promise<Dataset> {
  const t0 = performance.now();
  const { core, files, mapping } = o;
  const report = (m: Msg, fraction: number | null, rows = 0) => o.onProgress?.({ label: say(m), fraction, rows });
  const later = onDemandOf(mapping);
  const token = `b${Date.now()}-${Math.random().toString(36).slice(2)}`;
  // The columns the page's build adds are worked out by the core too (FB12-D1).
  const derive = derives(mapping);
  const reading = msg('data.native.reading', { count: files.length });
  report(reading, null);
  const poll = pollProgress(core, token, reading, report);
  let built: DatasetBuilt;
  try {
    const r = await call(
      core,
      {
        case: 'buildDataset',
        value: {
          files: o.refs.map((ref) => ({ source: { case: 'token' as const, value: ref.token }, member: ref.member })),
          names: files.map((f) => f.name),
          mapping: datasetMappingOf(mapping, later),
          filter: activeClauses(mapping.rowFilter).map(clauseOf),
          stride: Math.max(1, Math.floor(o.stride)),
          pageRows: BigInt(o.pageRows ?? NATIVE_PAGE_ROWS),
          pageRoom: BigInt(Math.floor(o.pageRoom ?? 0)),
          progressToken: token,
          derive,
          hold: derive ? deriveHold(mapping) : [],
          byHand: mapping.byHand ?? [],
        },
      },
      'datasetBuilt',
    );
    built = r.body;
  } finally {
    clearInterval(poll);
  }
  const t1 = performance.now();
  const failures = built.files.flatMap((f, i) => (f.failureKey || f.failureText ? [{ file: files[i].name, at: i, why: failureMsg(f, files[i].name) }] : []));
  // The files' place on the earth and their time label, merged as the page's build merges them.
  let geo: GeoReference | null | undefined = undefined;
  let timeLabel: string | null | undefined = undefined;
  for (const f of built.files) {
    if (Number(f.rows) === 0) continue;
    const hints = parseHints(f.hintsJson || undefined);
    geo = mergeGeo(geo, geoOfHints(hints, mapping));
    const tl = hints?.columns?.timeLabel;
    const own = typeof tl === 'string' && tl.trim() && mapping.time && mapping.time === hints?.columns?.time && !f.timeAbsolute ? tl.trim().slice(0, 60) : null;
    timeLabel = timeLabel === undefined ? own : timeLabel === own ? timeLabel : null;
  }
  const filtered = { files: 0, rows: 0, kept: 0, groups: 0, groupsSkipped: 0 };
  for (const f of built.files) {
    if (!f.filtered || f.failureKey || f.failureText) continue;
    filtered.files++;
    filtered.rows += Number(f.filtered.rows);
    filtered.kept += Number(f.filtered.kept);
    filtered.groups += Number(f.filtered.groups);
    filtered.groupsSkipped += Number(f.filtered.groupsSkipped);
  }
  return datasetOfBuilt(o, built, { t0, t1, failures, geo, timeLabel, filtered, derive });
}

/** The phases a core build reports (`BuildProgress`), said as the page's build says them, polled until stopped. */
function pollProgress(core: CoreEndpoint, token: string, reading: Msg, report: (m: Msg, fraction: number | null) => void): ReturnType<typeof setInterval> {
  const phases: Record<string, Msg> = {
    count: reading,
    read: reading,
    time: msg('data.builder.phase.sort'),
    sort: msg('data.builder.phase.sort'),
    extent: msg('data.builder.phase.extent'),
    roster: msg('data.builder.phase.roster'),
    sessions: msg('data.builder.phase.sessions'),
    lifetimes: msg('data.builder.phase.lifetimes'),
    chunks: msg('data.native.packing'),
  };
  return setInterval(() => {
    void call(core, { case: 'buildProgress', value: { token } }, 'buildProgressReply')
      .then((r) => {
        const m = phases[r.body.phase];
        if (m) report(m, r.body.phase === 'read' ? r.body.fraction : null);
      })
      .catch(() => {});
  }, 250);
}

export interface FinishBlockOptions {
  core: CoreEndpoint;
  files: File[];
  /** What the page's worker made of the files (`streamFiles`). */
  load: StreamedLoad;
  mapping: ColumnMapping;
  name: string;
  stride: number;
  expectedRows: number;
  onProgress?: (p: LoaderProgress) => void;
  pageRows?: number;
  pageRoom?: number;
  /** The page's copy chosen by the keys, not every k-th row of each unit (`PageByKeys`: the figure overlay's). */
  pageByKeys?: { units: number; events: string; own: string[] };
}

/**
 * A load the core built of the page's blocks (`blocks.ts`): finished there
 * (`FinishBuild`, what `DatasetBuilder.finish` does) and taken over as a
 * Parquet load the core built is (`nativeBuild`).
 */
export async function finishBlockBuild(o: FinishBlockOptions): Promise<Dataset> {
  const t0 = performance.now();
  const { core, mapping, load } = o;
  const report = (m: Msg, fraction: number | null, rows = 0) => o.onProgress?.({ label: say(m), fraction, rows });
  const progressToken = `f${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const derive = derives(mapping);
  const sorting = msg('data.builder.phase.sort');
  report(sorting, null, load.rows);
  const poll = pollProgress(core, progressToken, sorting, report);
  let built: DatasetBuilt;
  try {
    const r = await call(
      core,
      {
        case: 'finishBuild',
        value: {
          token: load.token,
          pageRows: BigInt(o.pageRows ?? NATIVE_PAGE_ROWS),
          pageRoom: BigInt(Math.floor(o.pageRoom ?? 0)),
          progressToken,
          derive,
          hold: derive ? deriveHold(mapping) : [],
          ...(o.pageByKeys ? { pageByKeys: o.pageByKeys } : {}),
        },
      },
      'datasetBuilt',
    );
    built = r.body;
  } finally {
    clearInterval(poll);
  }
  const t1 = performance.now();
  // A file that failed alone fails the load, as in the page's build (`ingestFiles`).
  const failures = load.failures.map((f) => ({ file: f.file, at: f.at, why: f.why }));
  return datasetOfBuilt({ ...o, refs: [] }, built, { t0, t1, failures, geo: load.geo, timeLabel: load.timeLabel, filtered: load.filtered, derive });
}

/**
 * Blocks the page made itself, not of files (the figure overlay, `match/overlayBuild.ts`), finished
 * by the core as a load's are (`finishBlockBuild`): nothing worked out from names (no plan), no file
 * said. The caller puts its own axes, sizes and place on the dataset.
 */
export async function finishMadeBlocks(o: {
  core: CoreEndpoint;
  token: string;
  rows: number;
  name: string;
  pageRows: number;
  pageByKeys?: FinishBlockOptions['pageByKeys'];
  onProgress?: (p: LoaderProgress) => void;
}): Promise<Dataset> {
  const mapping = { x: null, y: null, z: null, time: null, personId: null, teamId: null, sessionId: null, extra: [], extraNumeric: {}, axes: undefined } as unknown as ColumnMapping;
  const load: StreamedLoad = { token: o.token, rows: o.rows, sources: 1, failures: [], filtered: { files: 0, rows: 0, kept: 0, groups: 0, groupsSkipped: 0 }, geo: undefined, timeLabel: undefined };
  return finishBlockBuild({ core: o.core, files: [], load, mapping, name: o.name, stride: 1, expectedRows: 0, onProgress: o.onProgress, pageRows: o.pageRows, pageByKeys: o.pageByKeys });
}

interface BuiltContext {
  t0: number;
  t1: number;
  failures: Array<{ file: string; at: number; why: Msg | string }>;
  geo: GeoReference | null | undefined;
  timeLabel: string | null | undefined;
  filtered: { files: number; rows: number; kept: number; groups: number; groupsSkipped: number };
  derive: boolean;
}

/** The dataset of a core build's answer: the columns taken over, and what the load says of itself (`ingestFiles`). */
async function datasetOfBuilt(o: Omit<NativeBuildOptions, 'refs'> & { refs: NativeFileRef[]; pageByKeys?: FinishBlockOptions['pageByKeys'] }, built: DatasetBuilt, ctx: BuiltContext): Promise<Dataset> {
  const { core, files, mapping } = o;
  const { t0, t1, failures, geo, timeLabel, filtered, derive } = ctx;
  const report = (m: Msg, fraction: number | null, rows = 0) => o.onProgress?.({ label: say(m), fraction, rows });
  const extraNumeric = (c: string) => mapping.extraNumeric[c] ?? true;
  const n = Number(built.rows);
  if (n === 0) {
    if (files.length === 1 && failures.length) {
      const why = failures[0].why;
      throw typeof why === 'string' ? new Error(why) : new MsgError(why);
    }
    const detail = failures.map((f) => msg('data.ingestFiles.fileFailed', { file: f.file, reason: f.why }));
    throw new MsgError(detail.length ? msg('data.ingestFiles.noRowsBecause', { files: { each: detail, between: '\n' } }) : msg('data.ingestFiles.noRows'));
  }

  let deriveMs = 0;
  if (derive) {
    report(msg('data.native.deriving'), null, n);
    try {
      const d = await deriveInCore(core, built);
      built.attrs.push(...d.attrs);
      built.columns.push(...d.attrs.map((a) => a.name));
      deriveMs = d.ms;
    } catch (e) {
      closeNative(core, Number(built.handle));
      throw afterBuild(e);
    }
  }
  report(msg('data.native.taking'), null, n);
  const cols = await readForms(core, built.handle, built.columns, true);
  const t2 = performance.now();
  const col = <T extends Typed>(k: string) => {
    const f = cols.get(k)?.form;
    return f?.kind === 'dense' ? (f.data as T) : null;
  };
  const pageRows = Number(built.pageRows);
  const step = built.pageStep || 1;
  for (const k of ROLES_PER_ROW) {
    const c = col(k);
    if (c && c.length !== pageRows) throw new NativeError(ErrorCode.INTERNAL, `${k}: ${c.length} rows, not ${pageRows}`);
  }

  const attrs: Dataset['attrs'] = built.attrs.map((a) =>
    keptColumn({ name: a.name, kind: a.numeric ? 'number' : 'category', min: a.min, max: a.max, ...(a.numeric ? {} : { categories: a.categories }) }, pageRows, cols.get(a.name)!.form),
  );
  const time = col<Float32Array>('@time');
  const epochMs = built.epochMs ?? null;
  const aligned = Number(built.aligned);
  const series = built.seriesJson ? (JSON.parse(built.seriesJson) as Dataset['series']) : undefined;


  const b = built.bounds;
  const bounds = emptyBounds();
  if (b.length === 6) Object.assign(bounds, { minX: b[0], minY: b[1], minZ: b[2], maxX: b[3], maxY: b[4], maxZ: b[5] });
  const chunks: NativeChunk[] = built.chunks.map((c) => ({
    start: Number(c.start),
    rows: c.rows,
    aabbMin: [c.aabbMin[0], c.aabbMin[1], c.aabbMin[2]],
    aabbSize: [c.aabbSize[0], c.aabbSize[1], c.aabbSize[2]],
    timeMin: c.timeMin,
    timeScale: c.timeScale,
    lifeScale: c.lifeScale,
  }));
  const personLabels = built.personLabels;
  const geoRef = geo as GeoReference | null | undefined;
  const dataset: Dataset = {
    id: `ds-${Date.now()}-${n}`,
    name: o.name,
    count: pageRows,
    px: col<Float32Array>('@px')!,
    py: col<Float32Array>('@py')!,
    pz: col<Float32Array>('@pz')!,
    time,
    epochMs,
    timeOrigin: built.timeOrigin,
    yaw: col<Float32Array>('@yaw'),
    pitch: col<Float32Array>('@pitch'),
    personId: col<Uint32Array>('@person'),
    teamId: col<Uint16Array>('@team'),
    personLabels,
    teamLabels: built.teamLabels,
    sessionId: col<Uint32Array>('@session'),
    sessionLabels: built.sessionLabels,
    sessionRows: col<Uint32Array>('@sessionRows'),
    sessionStart: col<Float32Array>('@sessionStart'),
    sessionEnd: col<Float32Array>('@sessionEnd'),
    personTeam: col<Uint16Array>('@personTeam'),
    personSlot: col<Uint16Array>('@personSlot'),
    teamSizes: col<Uint32Array>('@teamSizes'),
    lifetime: col<Float32Array>('@lifetime'),
    maxLifetimeGap: step > 1 ? built.pageMaxLifetimeGap : built.maxLifetimeGap,
    personShared: col<Uint8Array>('@personShared'),
    personSession: col<Uint32Array>('@personSession'),
    personManySessions: col<Uint32Array>('@personManySessions'),
    attrs,
    warnings: [],
    bounds,
    timeRange: time ? [built.timeRange[0], built.timeRange[1]] : [0, 0],
    timeSorted: true,
    ...(geoRef ? { geo: { ...geoRef } } : {}),
    ...(aligned ? { recordingsAligned: aligned } : {}),
    ...(timeLabel && !aligned && epochMs === null ? { timeLabel: timeLabel as string } : {}),
    ...(series ? { series } : {}),
    native: {
      handle: Number(built.handle),
      rows: n,
      pageStep: step,
      ...(step > 1 && built.pageTolerance >= 0 && o.pageByKeys ? { pageTolerance: built.pageTolerance } : {}),
      ...(col<Uint32Array>('@coreRow') ? { coreRow: col<Uint32Array>('@coreRow')! } : {}),
      ...(col<Uint8Array>('@pageWhole') ? { whole: col<Uint8Array>('@pageWhole')! } : {}),
      chunks,
      shared: built.shared && sharedAvailable(),
      onDemand: built.onDemand.map((c) => ({ name: c, kind: extraNumeric(c) ? ('number' as const) : ('category' as const) })),
    },
  };

  // What the page's build says of a load (`DatasetBuilder.finish`), in its order.
  const warnings: Msg[] = [];
  // A column too many-valued to filter by is said only of one the person ticked (`ingestFiles`).
  const byHand = new Set(mapping.byHand ?? []);
  for (const d of built.droppedColumns) {
    const count = Number(d.count);
    if (d.overflowed) warnings.push(msg('data.builder.columnOverflowed', { column: d.name, shown: { int: count } }));
    else if (byHand.has(d.name)) warnings.push(msg('data.builder.columnDropped', { column: d.name, count, shown: { int: count }, max: { int: MAX_VALUES } }));
  }
  if (built.teamsDropped > 0n) {
    const count = Number(built.teamsDropped);
    warnings.push(msg('data.builder.groupsDropped', { count, shown: { int: count }, max: { int: MAX_GROUPS } }));
  }
  const shared = dataset.personShared;
  if (shared && built.sharedCount > 0n) {
    const examples: Array<string | Msg> = [];
    for (let p = 0; p < shared.length && examples.length < 3; p++) if (shared[p]) examples.push(personLabels[p] || msg('data.builder.blankName'));
    const count = Number(built.sharedCount);
    warnings.push(
      msg('data.builder.sharedNames', { shared: { int: count }, total: personLabels.length, examples: { each: examples, between: ', ' }, more: count > examples.length ? 'yes' : 'no' }),
    );
  }
  if (built.sessionsDropped > 0n) {
    const count = Number(built.sessionsDropped);
    warnings.push(msg('data.builder.sessionsDropped', { count, shown: { int: count }, max: { int: 100_000 } }));
  }
  const notes: Msg[] = [msg('data.builder.rows', { count: n })];
  if (built.sources > 1) notes.push(msg('data.builder.files', { count: built.sources }));
  if (built.rejected > 0n) notes.push(msg('data.builder.rejected', { count: Number(built.rejected) }));
  if (series) notes.push(msg('data.builder.seriesArranged', { count: aligned, campaign: series.campaign, seconds: series.breakSeconds }));
  else if (aligned) notes.push(msg('data.builder.recordingsAligned', { count: aligned }));
  if (step > 1) notes.push(msg('data.native.thinned', { step: { int: step }, ord: { ordinal: step }, rows: { int: pageRows }, total: { int: n } }));
  dataset.said = { name: o.name, notes, warnings };

  // What `ingestFiles` adds after the build.
  if (mapping.entitySize) dataset.entitySize = mapping.entitySize * (mapping.axes.scale || 1);
  // Scaled coordinates: a unit is that many times smaller.
  if (mapping.metresPerUnit) dataset.metresPerUnit = mapping.metresPerUnit / (mapping.axes.scale || 1);
  dataset.axes = { ...mapping.axes };
  const roleCols: NonNullable<Dataset['roleColumns']> = {};
  if (mapping.x) roleCols.x = mapping.x;
  if (mapping.y) roleCols.y = mapping.y;
  if (mapping.z) roleCols.z = mapping.z;
  if (mapping.time) roleCols.time = mapping.time;
  if (mapping.personId) roleCols.person = mapping.personId;
  if (mapping.teamId) roleCols.team = mapping.teamId;
  if (mapping.sessionId) roleCols.session = mapping.sessionId;
  dataset.roleColumns = roleCols;
  const stride = Math.max(1, Math.floor(o.stride));
  const expected = o.expectedRows ? Math.ceil(o.expectedRows / stride) : 0;
  if ((failures.length > 0 || rowsKnown(o.files)) && readShort({ expectedRows: o.expectedRows ?? 0, loaded: n, rejected: Number(built.rejected), stride, filteredRows: filtered.rows })) {
    const missing = expected - n;
    const values = { loaded: { int: n }, expected, missing, percent: { num: (missing / expected) * 100, digits: 0 }, count: failures.length };
    warnings.push(msg(failures.length > 0 ? 'data.ingestFiles.shortUnread' : 'data.ingestFiles.shortDropped', values));
  }
  if (filtered.files > 0) {
    notes.push(msg('data.ingestFiles.prefiltered', { kept: { int: filtered.kept }, rows: { int: filtered.rows }, groups: { int: filtered.groups }, skipped: { int: filtered.groupsSkipped } }));
  }
  if (cutsStarts(mapping, stride) || (step > 1 && !built.startsKept)) dataset.startsCut = true;
  if (stride > 1) notes.push(msg('data.ingestFiles.stride', { stride: { int: stride }, ord: { ordinal: stride } }));
  if (failures.length > 0) {
    notes.push(msg('data.ingestFiles.skipped', { count: failures.length }));
    const byReason = new Map<string, { why: Msg | string; count: number }>();
    for (const f of failures) {
      const k = say(f.why);
      const r = byReason.get(k) ?? { why: f.why, count: 0 };
      r.count++;
      byReason.set(k, r);
    }
    const summary = [...byReason.values()].sort((a, c) => c.count - a.count).map(({ why, count }) => (count > 1 ? msg('data.ingestWorker.filesBecause', { count, reason: why }) : why));
    report(msg('data.ingestWorker.skipped', { count: failures.length, total: files.length, reasons: { each: summary, between: ' · ' } }), 1, n);
  }
  sayDataset(dataset);
  nativeBuildStats.last = {
    rows: n,
    pageRows,
    buildMs: t1 - t0,
    columnsMs: t2 - t1,
    totalMs: performance.now() - t0,
    coreMs: built.timing?.totalMs ?? 0,
    coreReadMs: built.timing?.readMs ?? 0,
    coreSortMs: built.timing?.sortMs ?? 0,
    corePeakBytes: Number(built.peakMemoryBytes),
    deriveMs,
  };
  return dataset;
}

/**
 * An error once the core has built the load: never a refusal. The fit check judged a core-built
 * load against the machine (`buildsInCore`); building it in the page now would hold it to the
 * tab's 12 GB after the fact (FB12-D1). Which loads the page builds is decided before the fit check
 * (`nativeBuildRefusal`), from the files and the mapping alone.
 */
export function afterBuild(err: unknown): unknown {
  return isRefusal(err) ? new NativeError(ErrorCode.INTERNAL, `after the core built the load: ${(err as Error).message}`) : err;
}

/** Whether an error means the core turned the load down, so the page builds it instead. */
export function isRefusal(err: unknown): boolean {
  return err instanceof NativeError && (err.code === ErrorCode.UNSUPPORTED || err.code === ErrorCode.IO);
}
