/**
 * The lean overlay on the page: how many keys this machine can hold, the load
 * worker driven with progress and cancel, and the tracks it hands back made
 * ready to draw - what each unit is drawn as, its colour, the deaths - and
 * registered for the dataset that stands for them (`registerGpuTrackStore`),
 * so the engine draws that dataset from the GPU tracks.
 *
 * A unit's own rows are not kept; when one is picked, `unitRows` reads them
 * from its file again (only the row groups it is in).
 */

import { unitsPerMetreOf } from '../../data/worldUnits';
import { parquetMetadataAsync } from 'hyparquet';
import type { Dataset } from '../../state/types';
import { FLAG_PERSON, keyTime, moreOf, registerGpuTrackStore, seatsOfRides, TRACK_U32, TrackFigures, wholeHere, type GpuTrackStore } from '../../render/gpuTracks/store';
import { LooksBuilder, type StoreLooks } from '../../render/gpuTracks/looks';
import { pointerWords, SOON, writeHeads } from '../../render/gpuTracks/moreWords';
import { ownPlaces, ridesSteps } from '../../render/gpuTracks/rides';
import { personRowsSteps } from '../../data/flight';
import { knownRiders } from '../../data/riders';
import { leanLooksOut, leanRiders } from './more';
import { WAIT, type SliceJob } from '../../data/slices';
import { matchIndexSteps } from '../../figures/match';
import { teamHeatColor, teamMemberColor } from '../../render/colors';
import { noteSides } from '../../data/sideColours';
import { restoreTrackStringsSteps, type LeanBuilt } from './assemble';
import { cameraTracksSteps } from '../../render/lookAids';
import type { BigKey, LoadProgress, LoadRequest, LoadResponse, PieceAck } from './loadWorker';
import { asyncBuffer, readColumns } from './columns';
import { MAX_TAB_ARRAY_BYTES } from '../../data/memory';
import { openColumns } from '../../data/packed';
import { cell } from '../../data/packed';

/** Bytes a key takes on the CPU and on the GPU alike: x, y, z, t in 8 bytes, the attitude in 4, a share of its chunk span's 32. */
export const KEY_BYTES = 12.5;

/**
 * Bytes a key holds in the page at the peak of a load: its keys twice (the
 * worker's, and the page's while the worker hands them over in pieces) and
 * its chunk span's share. Worker and page share one wall (`MAX_TAB_ARRAY_BYTES`).
 */
export const PEAK_KEY_BYTES = 2 * 12 + 0.5;
/** A person's key says how they hold themselves as well (`gpuTracks/personWord.ts`), in 4 bytes more. */
const PERSON_BYTES = 4;


/** What the load holds besides the keys at that peak: the decodes in flight, the units' records, the page's own. */
export const LOAD_HEADROOM = 4e9;

export interface LeanBudget {
  /** Most keys the load may keep. */
  maxKeys: number;
  /** The same for people, whose keys take more. */
  peopleKeys: number;
  /** What bounds it: the GPU's largest buffer, its memory, or the machine's. */
  limit: 'gpuBuffer' | 'gpuMemory' | 'ram';
  ramBytes: number;
  gpuBytes: number;
}

/**
 * The keys this machine holds: within what the GPU's key buffers hold (the
 * x, y, z, t keys go in up to two bindings, see the renderer's `gpuTracksMaxBytes`), within half its memory, and within the
 * RAM the page may take - half what is free when the host says, else what
 * the browser admits to (`navigator.deviceMemory`, capped at 8 GB), a quarter
 * of it - and never past the wall of typed arrays one tab holds, the keys
 * counted at their peak (`PEAK_KEY_BYTES`) beside the rest of the load.
 */
export function leanBudget(o: { gpuMaxBufferBytes: number; vramBytes: number | null; freeBytes: number | null; totalBytes: number | null; deviceMemoryGB: number | null }): LeanBudget {
  const gpuBuffer = o.gpuMaxBufferBytes > 0 ? Math.floor(o.gpuMaxBufferBytes / 8) : Infinity;
  const gpuMemory = o.vramBytes ? Math.floor((o.vramBytes * 0.5) / KEY_BYTES) : Infinity;
  const ram = o.freeBytes ? o.freeBytes * 0.5 : o.totalBytes ? o.totalBytes * 0.25 : (o.deviceMemoryGB ?? 4) * 1e9 * 0.25;
  const ramBytes = Math.min(ram, MAX_TAB_ARRAY_BYTES - LOAD_HEADROOM);
  const ramKeys = Math.floor(ramBytes / PEAK_KEY_BYTES);
  const maxKeys = Math.max(1, Math.min(gpuBuffer, gpuMemory, ramKeys));
  const peopleKeys = Math.max(1, Math.min(gpuBuffer, Math.floor((gpuMemory * KEY_BYTES) / (KEY_BYTES + PERSON_BYTES)), Math.floor(ramBytes / (PEAK_KEY_BYTES + 2 * PERSON_BYTES))));
  const limit = maxKeys === gpuBuffer ? 'gpuBuffer' : maxKeys === gpuMemory ? 'gpuMemory' : 'ram';
  return { maxKeys, peopleKeys, limit, ramBytes, gpuBytes: Number.isFinite(gpuMemory) ? gpuMemory * KEY_BYTES : o.gpuMaxBufferBytes };
}

export type LeanColour = 'team' | 'group';

/**
 * The match files among those picked: Parquet, without a converter's side
 * files (flight data, messages). Effects files (the ACMI converter's shells,
 * shrapnel and decoys) only when nothing else is picked: a folder loads its
 * units, and the effects when they are picked alone.
 */
export function overlayFiles(files: File[]): File[] {
  const parquet = files.filter((f) => /\.parquet$/i.test(f.name) && !/\.(flight|messages|events|chat|objectives)\.parquet$/i.test(f.name));
  const units = parquet.filter((f) => !/\.effects\.parquet$/i.test(f.name));
  return (units.length ? units : parquet).sort((a, b) => a.name.localeCompare(b.name));
}

/** A loaded lean overlay: what was read, the tracks, and where each came from. */
export interface LeanOverlay {
  built: LeanBuilt;
  store: GpuTrackStore;
  files: File[];
  skipped: string[];
  /** Load phases, ms. */
  ms: Record<string, number>;
  /** Wall time of the whole load, ms. */
  loadMs: number;
  budget: LeanBudget;
  colour: LeanColour;
}

const overlays = new WeakMap<Dataset, LeanOverlay>();

/** The lean overlay a dataset stands for, if it does. */
export function leanOverlayOf(d: Dataset | null): LeanOverlay | null {
  return d ? (overlays.get(d) ?? null) : null;
}

const WEAPON_WORD = /missile|rocket|bomb|torpedo|shell|projectile|bullet|grenade|weapon/i;

/** Each track's colour, figure and flags, and the deaths in team colours: the store the GPU draws, built whole. */
export function leanStore(b: LeanBuilt, colour: LeanColour, figures?: TrackFigures): GpuTrackStore {
  return wholeHere(leanStoreSteps(b, colour, figures));
}

/** Main-thread work a step of the many-match load may take before it lets a frame through, ms. */
const STEP_MS = 4;

/**
 * A job a few milliseconds at a time, waiting for the model worker where it
 * says so: the hand-over of a load never holds a frame.
 */
async function runSliced<T>(g: SliceJob<T>): Promise<T> {
  // Not in the task that took the worker's answer.
  await new Promise((res) => setTimeout(res, 0));
  for (;;) {
    const end = performance.now() + STEP_MS;
    for (;;) {
      const r = g.next();
      if (r.done) return r.value;
      // Waiting on the worker: let frames through until it answers.
      if (r.value === WAIT) {
        await new Promise((res) => setTimeout(res, 8));
        break;
      }
      if (performance.now() >= end) {
        await new Promise((res) => setTimeout(res, 0));
        break;
      }
    }
  }
}

function* leanStoreSteps(b: LeanBuilt, colour: LeanColour, figures = new TrackFigures(b.dataset)): SliceJob<GpuTrackStore> {
  const t0 = performance.now();
  const d = b.dataset;
  const T = b.tracks;
  figures.unplace();
  noteSides(d);
  // The catalogue's name index, which naming the first kind would otherwise build at once.
  yield* matchIndexSteps();
  const kinds = d.attrs.filter((a) => a.kind === 'category' && /^(kind|type|class|category)$/i.test(a.name.trim()));
  // What a unit is besides its first row (a player flies a helicopter, then walks), and who sits in what: their words
  // behind the tracks and their chunks, as a match loaded in full has them (`gpuTracks/moreWords.ts`).
  const riders = b.keysP.length ? yield* leanRiders(b) : null;
  if (riders) knownRiders(d, riders);
  const looks = b.changes ? yield* looksOfRows(d, figures) : null;
  const pointers = looks || riders?.byRider.size ? pointerWords(Math.max(1, T)) : 0;
  const trackData = pointers ? new Uint32Array(b.trackData.length + pointers + (looks?.builder.size ?? 0)) : b.trackData;
  if (pointers) {
    const own = Math.max(1, T) * TRACK_U32;
    trackData.set(b.trackData.subarray(0, own));
    trackData.set(b.trackData.subarray(own), own + pointers);
    for (let i = 0; i < T; i++) trackData[i * TRACK_U32 + 7] += pointers;
  }
  const f32 = new Float32Array(trackData.buffer, trackData.byteOffset, trackData.length);
  const other = looks?.builder.done(T, b.trackData.length + pointers) ?? null;
  /** The row a track's own words are for. */
  const rowOf = (i: number) => (other && other.baseRow[i] >= 0 ? other.baseRow[i] : b.trackRow[i]);
  // Every kind asked of the model worker first, so it builds them all while the tracks are placed.
  const kindOf: (string | null)[] = new Array(T);
  for (let i = 0; i < T; i++) {
    // A kind met for the first time is matched against the catalogue: well under a millisecond, a few hundred a step.
    if ((i & 127) === 127) yield;
    kindOf[i] = rowOf(i) >= 0 ? figures.kindAt(rowOf(i)) : null;
    figures.request(kindOf[i]);
  }
  for (const r of other?.row ?? []) figures.request(figures.kindAt(r));
  const personOf = new Int32Array(T);
  const trackOf = new Int32Array(T);
  const G = b.groups.length;
  for (let i = 0; i < T; i++) {
    if ((i & 255) === 255) yield;
    yield* figures.prepare(kindOf[i]);
    const row = rowOf(i);
    const weapon = row >= 0 && kinds.some((a) => WEAPON_WORD.test(a.categories![cell(a, row)] ?? ''));
    figures.place(trackData, f32, i * TRACK_U32, i, row, b.keysB.length > 0, colour === 'group' ? teamHeatColor(b.trackGroup[i], G) : null, weapon);
    // A figure with joints walks and takes the stances its keys say.
    if (b.keysP.length && figures.meshes[trackData[i * TRACK_U32 + 3] & 0xffff]?.person) trackData[i * TRACK_U32 + 5] |= FLAG_PERSON;
    personOf[i] = i;
    trackOf[i] = i;
  }
  for (let n = 0; other && n < other.row.length; n++) {
    if ((n & 255) === 255) yield;
    const row = other.row[n];
    const i = other.track[n];
    yield* figures.prepare(figures.kindAt(row));
    figures.place(trackData, f32, other.words[n], i, row, b.keysB.length > 0, colour === 'group' ? teamHeatColor(b.trackGroup[i], G) : null);
  }
  const M = b.markers.count;
  const mc = new Uint32Array(M);
  for (let i = 0; i < M; i++) {
    if ((i & 4095) === 4095) yield;
    const team = b.markers.team[i];
    const [r, g, bl] = team === 0xffff ? [1, 1, 1] : colour === 'group' ? teamHeatColor(b.markers.group[i], G) : teamMemberColor(team, 0, 1, b.dataset.teamLabels);
    const c = (x: number) => Math.round(Math.max(0, Math.min(1, x)) * 255);
    mc[i] = (c(r) | (c(g) << 8) | (c(bl) << 16) | (255 << 24)) >>> 0;
  }
  const alone: GpuTrackStore = {
    dataset: d,
    tracks: T,
    // The tracks with their chunk spans after them.
    trackData,
    keysA: b.keysA,
    keysB: b.keysB,
    keysAim: b.keysP.length ? b.keysP : null,
    keyRow: null,
    trackRow: b.trackRow,
    markers: { count: M, data: b.markers.data, colour: mc },
    keys: b.keys,
    meshes: figures.meshes,
    meshTracks: figures.meshTracks.slice(0, figures.meshes.length),
    personOf,
    trackOf,
    units: unitsPerMetreOf(d),
    tolerance: b.tolerance,
    samples: b.samples,
    bytes: trackData.byteLength + b.keysA.byteLength + b.keysB.byteLength + b.keysP.byteLength,
    buildMs: performance.now() - t0,
  };
  if (!pointers) return alone;
  if (other) keysOfChanges(alone, other, looks!.rows);
  const riding = yield* ridesSteps(d, alone, riders, trackData.length, leanLooksOut(b));
  if (!riding && !other) return alone;
  const heads = writeHeads(trackData, T, moreOf(alone, other, riding?.rides ?? null), trackData.length + (riding?.words.length ?? 0));
  const all = new Uint32Array(trackData.length + (riding?.words.length ?? 0) + heads.length);
  all.set(trackData);
  if (riding) all.set(riding.words, trackData.length);
  all.set(heads, all.length - heads.length);
  const store: GpuTrackStore = { ...alone, trackData: all, looks: other, rides: riding?.rides ?? null, bytes: alone.bytes + (all.length - trackData.length) * 4 };
  if (riding) yield* ownPlaces(store, riding.rides);
  yield* seatsOfRides(store, figures);
  return { ...store, buildMs: performance.now() - t0 };
}

/** What the units become, by the rows of the overlay's dataset: a unit's rows in time order. */
function* looksOfRows(d: Dataset, figures: TrackFigures): SliceJob<{ builder: LooksBuilder; rows: Uint32Array } | null> {
  const said = figures.lookRows();
  const idx = said && (yield* personRowsSteps(d));
  if (!said || !idx) return null;
  const builder = new LooksBuilder(said);
  for (let i = 0; i + 1 < idx.start.length; i++) {
    if ((i & 1023) === 1023) yield;
    if (idx.start[i + 1] - idx.start[i] > 2) yield* builder.add(i, idx.start[i], idx.start[i + 1], idx.rows);
  }
  return { builder, rows: idx.rows };
}

/** The changes of the looks from the rows they were found in (`rows`) to the tracks' keys: the first at or after the row's second. */
function keysOfChanges(s: GpuTrackStore, l: StoreLooks, rows: Uint32Array): void {
  for (let n = 0; n < l.changeKey.length; n++) {
    const o = l.changeTrack[n] * TRACK_U32;
    const t = s.dataset.time![rows[l.changeKey[n]]];
    let lo = s.trackData[o] - 1;
    let hi = s.trackData[o] + Math.max(1, s.trackData[o + 1]) - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (keyTime(s, o, mid) >= t - SOON) hi = mid;
      else lo = mid;
    }
    l.changeKey[n] = hi;
  }
}

const figuresOf = new WeakMap<LeanBuilt, TrackFigures>();

/** What the page makes of a load the worker handed over, in steps: the tracks' strings, the camera tracks, the store. */
function* handover(b: LeanBuilt): SliceJob<GpuTrackStore> {
  yield* restoreTrackStringsSteps(b);
  yield* cameraTracksSteps(b.dataset);
  const figures = new TrackFigures(b.dataset);
  figuresOf.set(b, figures);
  return yield* leanStoreSteps(b, 'team', figures);
}

/** Recolours a loaded overlay (team or group): a new store over the same keys, so the GPU takes it anew. */
export function recolour(o: LeanOverlay, colour: LeanColour): LeanOverlay {
  // The figures the load prepared: their models are made, only the colours change.
  const next = { ...o, colour, store: leanStore(o.built, colour, figuresOf.get(o.built)) };
  registerGpuTrackStore(o.built.dataset, next.store);
  overlays.set(o.built.dataset, next);
  return next;
}

export interface LeanLoadHandle {
  promise: Promise<LeanOverlay>;
  cancel: () => void;
}

/** Loads `files` as a lean overlay; `onProgress` as it goes, `cancel` to stop (the promise then rejects with 'cancelled'). */
export function loadLeanOverlay(files: File[], name: string, budget: LeanBudget, onProgress: (p: LoadProgress | { phase: 'planned'; samples: number; keys: number; level: number }) => void): LeanLoadHandle {
  const t0 = performance.now();
  const w = new Worker(new URL('./loadWorker.ts', import.meta.url), { type: 'module' });
  let reject: (e: Error) => void = () => {};
  let cancelled = false;
  // The arrays too big to come in one message, put together again from their pieces.
  const big = new Map<string, Uint8Array>();
  const promise = new Promise<LeanOverlay>((resolve, rej) => {
    reject = rej;
    w.onmessage = (ev: MessageEvent<LoadResponse>) => {
      const r = ev.data;
      if (r.kind === 'piece') {
        let whole = big.get(r.key);
        if (!whole) big.set(r.key, (whole = new Uint8Array(r.total)));
        whole.set(r.part, r.offset);
        // Taken in: the next piece may come, in a task of its own.
        // Its buffer goes back for the next piece.
        w.postMessage({ kind: 'ack', part: r.part.buffer as ArrayBuffer } satisfies PieceAck, [r.part.buffer as ArrayBuffer]);
      } else if (r.kind === 'progress') onProgress(r.progress);
      else if (r.kind === 'planned') onProgress({ phase: 'planned', samples: r.samples, keys: r.keys, level: r.level });
      else if (r.kind === 'error') {
        w.terminate();
        rej(Object.assign(new Error(r.reason), { detail: r.detail }));
      } else {
        w.terminate();
        for (const [key, whole] of big) r.built[key as BigKey] = new Uint32Array(whole.buffer);
        big.clear();
        // The rest a few milliseconds at a time: the figures' models alone took seconds of one frame.
        openColumns(r.built.dataset);
        void runSliced(handover(r.built)).then((store) => {
          if (cancelled) return;
          registerGpuTrackStore(r.built.dataset, store);
          const o: LeanOverlay = { built: r.built, store, files, skipped: r.skipped, ms: r.ms, loadMs: performance.now() - t0, budget, colour: 'team' };
          overlays.set(r.built.dataset, o);
          resolve(o);
        }, rej);
      }
    };
    w.onerror = (ev) => {
      ev.preventDefault();
      w.terminate();
      rej(new Error('failed'));
    };
  });
  const threads = Math.max(2, Math.min(8, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
  w.postMessage({ files, maxKeys: budget.maxKeys, peopleKeys: budget.peopleKeys, threads, name } satisfies LoadRequest);
  return {
    promise,
    cancel: () => {
      cancelled = true;
      w.terminate();
      reject(new Error('cancelled'));
    },
  };
}

/** One unit's own rows: every column of its file, at the rows that carry its track and match. */
export interface UnitRows {
  columns: string[];
  /** Per column, its values at those rows. */
  values: unknown[][];
  /** Overlay seconds of each row. */
  time: Float64Array;
}

const unitCache = new WeakMap<LeanOverlay, Map<number, Promise<UnitRows | null>>>();

/** A unit's rows, read from its file when first asked (only the rows its rows lie between). */
export function unitRows(o: LeanOverlay, track: number): Promise<UnitRows | null> {
  let m = unitCache.get(o);
  if (!m) unitCache.set(o, (m = new Map()));
  let p = m.get(track);
  if (!p) {
    p = readUnit(o, track).catch(() => null);
    m.set(track, p);
  }
  return p;
}

async function readUnit(o: LeanOverlay, track: number): Promise<UnitRows | null> {
  const b = o.built;
  const name = b.files[b.trackFile[track]];
  const file = o.files.find((f) => f.name === name);
  if (!file) return null;
  const md = await parquetMetadataAsync(asyncBuffer(file));
  const columns = md.schema.slice(1).filter((e) => !e.num_children).map((e) => e.name);
  const r0 = b.trackRows[track * 2];
  const r1 = b.trackRows[track * 2 + 1] + 1;
  const cols = await readColumns(file, md, columns, r0, r1);
  const s = b.spec;
  const tc = cols[s.track];
  const mc = s.match ? cols[s.match] : undefined;
  const timeCol = cols[s.time];
  const key = b.trackKey[track];
  const match = b.trackMatch[track];
  const at: number[] = [];
  for (let i = 0; i < r1 - r0; i++) {
    if (String(tc?.[i] ?? '') !== key) continue;
    if (mc && String(mc[i] ?? '') !== match) continue;
    at.push(i);
  }
  const start = b.groupStart[b.trackGroup[track]] + b.origin;
  return {
    columns,
    values: columns.map((c) => at.map((i) => cols[c]?.[i])),
    time: Float64Array.from(at, (i) => {
      const v = timeCol?.[i];
      const n = typeof v === 'bigint' ? Number(v) : v instanceof Date ? v.getTime() : Number(v);
      return n * s.timeScale - start;
    }),
  };
}

const resolved = new WeakMap<LeanOverlay, Map<number, UnitRows | null>>();

function shown(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(Math.round(v * 1000) / 1000) : '';
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Date) return v.toISOString();
  const s = String(v);
  return s.length > 80 ? `${s.slice(0, 79)}…` : s;
}

/**
 * The raw telemetry of a lean overlay's unit at time `t`: every column of its
 * own row at or before it, read from its file the first time it is asked for
 * (empty until then). Null when `d` is not a lean overlay.
 */
export function leanRawRows(d: Dataset, person: number, t: number): [string, string][] | null {
  const o = leanOverlayOf(d);
  if (!o) return null;
  let m = resolved.get(o);
  if (!m) resolved.set(o, (m = new Map()));
  if (!m.has(person)) {
    m.set(person, null);
    void unitRows(o, person).then((r) => m.set(person, r));
    return [];
  }
  const r = m.get(person);
  if (!r || !r.time.length) return [];
  let lo = 0;
  let hi = r.time.length - 1;
  if (r.time[0] > t) hi = 0;
  else
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (r.time[mid] <= t) lo = mid;
      else hi = mid - 1;
    }
  const row = hi;
  const out: [string, string][] = [];
  r.columns.forEach((c, k) => {
    const v = shown(r.values[k][row]);
    if (v.trim()) out.push([c, v]);
  });
  return out;
}
