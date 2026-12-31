/**
 * The vehicle-hit analysis worker (docs/vehicle-hits.md): reads the files
 * through a pool of scan workers (`scanWorker.ts`), works out each hit's flight
 * once, keeps the hits, and answers the panel's questions (`queries.ts`) - the
 * vehicles and filter values, and for the vehicle shown its plates' statistics
 * and colours, a sample of its hits as marks, the charts and the top lists, a
 * comparison of two halves. Nothing of it runs on the page's frame path; the
 * page gets small results.
 *
 * Where the hits are kept: in a browser here (`store.ts`), within the tab's
 * memory. In the native app the core keeps them (`coreHits.ts`), within the
 * machine's: this worker keeps the lists their codes point into and the
 * matches, hands each batch of hits on, and asks the core for the counts and
 * for the hits of the vehicle shown, on which the same questions run.
 */

import { HitStore, type PlateGeometry } from './store';
import { victimsOf, type BinField, type FieldSpan, type Grouping, type HitFilter, type PlateMetric, type PlateStat, type RangeField, type TopRow } from './analyze';
import type { ScanReply, ScanRequest } from './scanWorker';
import type { CoreEndpoint } from '../../data/native/core';
import type { ChartData } from '../../charts/types';
import { APPEND_BYTES, CORE_BYTES_PER_HIT, CoreHits } from './coreHits';
import { COUNTED, countsOf, facetsFrom, forgetRows, hit, hitRows, vehicleRows, view, type HitCounts, type PlateSet } from './queries';
import { keepVictims, type Effect, type VehicleMeta } from './types';
import { packHits, storeFromPack } from './hitPack';
import type { HeatLegend, HeatValue } from './heat';

export interface LoadStats {
  files: number;
  done: number;
  matches: number;
  hits: number;
  bytes: number;
  /** Rows the files had, and rows read (the hit rows and the victims' samples). */
  rows: number;
  kept: number;
  cached: number;
  native: number;
  failed: number;
  empty: number;
  ms: number;
  /** The load stopped at the memory ceiling: files left unread. */
  stopped: number;
  running: boolean;
  /** The last file that could not be read, and why. */
  lastError?: string;
  /** The memory the hits may take, and whose it is: this computer's (the native app's core holds them) or the page's. */
  limit: number;
  limitOf: 'machine' | 'tab';
  /** The core's hit store, 0 none (a browser, an older core). */
  core: number;
}

/** The comparison: two halves of the hits by one field, A and B values. */
export interface Compare {
  field: 'victimTeam' | 'gameVersion' | 'ammoType' | 'kind' | 'won' | 'map' | 'mode' | 'converterVersion';
  a: string[];
  b: string[];
}

export interface ViewRequest {
  vehicle: string;
  grouping: Grouping;
  /** The model's plates, by `platesKey` (sent with `plates` first). */
  platesKey: string | null;
  filter: HitFilter;
  metric: PlateMetric;
  /** The metric not chosen by the user: the penetration rate where the vehicle has armour results, else the hits. */
  metricAuto?: boolean;
  minHits: number;
  centre: 'overall' | 'half';
  compare: Compare | null;
  marks: number;
  /** What the marks' colour shows: result, or one effect. */
  markBy: 'result' | Effect;
  charts: { field: BinField; kind: 'rate' | 'histogram'; split: 'none' | 'kind' | 'ammoType' }[];
  top: ('attacker' | 'ammoName' | 'ammoType' | 'kind' | 'map' | 'attackerPlayer' | 'victim')[];
  /** Plate whose own charts are asked (hovered or clicked), -1 none. */
  plate: number;
  /** The heat on the surface (`heat.ts`), or none. */
  heat?: HeatAsk | null;
  /** While a slider is dragged: no charts, tables or spans (the page keeps the last ones). */
  draft?: boolean;
}

/** What the surface heat is asked to show. */
export interface HeatAsk {
  value: HeatValue;
  /** The Gaussian's radius, m. */
  radius: number;
  /** A second filter set: the heat shows the view's filter minus this one. */
  b: HitFilter | null;
  /** The heatmap's colour ramp (RGBA8, 256 wide). */
  lut: Uint8Array | null;
  /** The most triangles the surface is cut into. */
  maxTriangles?: number;
}

/** The surface heat as the page draws it: a figure mesh (`MESH_STRIDE` floats a corner) and its legend. */
export interface HeatAnswer {
  mesh: Float32Array;
  count: number;
  legend: HeatLegend;
}

export interface ViewResult {
  key: string;
  hits: number;
  kept: number;
  known: number;
  through: number;
  /** The metric the plates are coloured by (the asked one, or the automatic choice). */
  metric: PlateMetric;
  stats: PlateStat[] | null;
  colours: { t: Float32Array; lo: number; mid: number; hi: number; diverging: boolean } | null;
  /** Per plate A and B rates and the difference's z, when comparing. */
  compare: { a: PlateStat[]; b: PlateStat[]; diff: number[]; z: number[]; aHits: number; bHits: number } | null;
  /** Marks: rest point and normal x3, the hit's index, result, calibre (mm), effect bits; `n` of them. */
  marks: { n: number; point: Float32Array; normal: Float32Array; index: Uint32Array; result: Uint8Array; calibre: Float32Array; effects: Uint32Array };
  charts: ChartData[];
  top: Record<string, TopRow[]>;
  /** Hits with a plate, an angle, a recorded direction, a speed estimate; of `kept`. */
  coverage: { plate: number; angle: number; dir: number; speed: number; /** of them the game's own, not worked out */ speedRecorded: number; /** hits the file says the damage to crew and parts of */ parts: number; distance: number; pose: number };
  /** The surface heat, when asked and the model has plates. */
  heat: HeatAnswer | null;
  /** The calibres (mm, as text) that struck the vehicle, with their hits (the calibre filter's list). */
  calibres: [string, number][];
  /** What each filter number spans over the vehicle's hits (the sliders' ends and histograms); empty in a draft. */
  spans: Partial<Record<RangeField, FieldSpan>>;
  ms: number;
}

export interface Facets {
  vehicles: { id: string; hits: number }[];
  ammoTypes: [string, number][];
  ammoNames: [string, number][];
  maps: [string, number][];
  modes: [string, number][];
  gameVersions: [string, number][];
  converterVersions: [string, number][];
  teams: [string, number][];
  attackers: [string, number][];
  dates: [number, number] | null;
  /** The matches (id, with map and date in `matchNames`) with their hits. */
  matches: [string, number][];
  matchNames: Record<string, string>;
}

export interface HitDetail {
  index: number;
  match: { id: string; file: number; map: string; mode: string; started: number; gameVersion: string };
  time: number;
  victim: string;
  attacker: string;
  victimPlayer: string;
  attackerPlayer: string;
  victimTeam: string;
  attackerTeam: string;
  won: boolean | null;
  result: string;
  /** Recorded (War Thunder), derived (a kill worked out from the death: DCS World, IL-2) or unknown. */
  resultSource: string;
  calibre: number | null;
  ammoType: string;
  ammoName: string;
  kind: string;
  part: number;
  speed: number | null;
  speedSource: string;
  descent: number | null;
  descentSource: string;
  distance: number | null;
  distanceSource: string;
  angle: number | null;
  angleSource: string;
  effMm: number | null;
  plate: number;
  effects: Effect[];
  /** The file says every part the hit damaged: an effect not listed did not happen. */
  partsKnown: boolean;
  /** The share of the unit's strength the hit took (0..1, recorded: IL-2), null not known. */
  damage: number | null;
  /** Where the hit point and the way in came from: recorded (War Thunder), an estimate / derived (a Tacview recording's). */
  pointSource: string;
  dirSource: string;
  local: [number, number, number] | null;
  dir: [number, number, number] | null;
  pose: boolean;
}

export type HitWorkerRequest =
  /**
   * `files` is the first part of `total` files; the rest follow in `files` messages (one message of thousands of
   * files held the page's main thread for a second: client.ts `FILES_PER_MESSAGE`).
   */
  | { type: 'load'; files: File[]; total?: number; tokens: (string | null)[] | null; core: CoreEndpoint | null; partNames: string[] | null; pose: boolean; cache: boolean; budget: number; jobs: number; add: boolean; only?: string[] | null; coreBudget?: number | null }
  | { type: 'files'; files: File[]; tokens: (string | null)[] | null }
  | { type: 'cancel' }
  | { type: 'meta'; meta: Record<string, VehicleMeta | null> }
  | { id: number; type: 'facets' }
  | { id: number; type: 'plates'; key: string; vehicle: string; grouping: Grouping; plates: PlateGeometry[]; names: string[] | null; turret: [number, number, number] | null; gun: [number, number, number] | null }
  | ({ id: number; type: 'view' } & ViewRequest)
  | { id: number; type: 'hit'; index: number; platesKey: string | null }
  /** The vehicle's hits as one file for a session's members (`hitPack.ts`). */
  | { id: number; type: 'packOut'; vehicle: string; grouping: Grouping }
  /** A session's shared hits in place of the load (a member's). */
  | { id: number; type: 'pack'; data: ArrayBuffer }
  | { id: number; type: 'rows'; vehicle: string; grouping: Grouping; filter: HitFilter; platesKey: string | null; plateNames: string[] | null; limit: number };

/** A vehicle's hits as a table (the dashboards' source, `dashSource.ts`): numbers, and categories as codes into their lists. */
export interface HitRows {
  n: number;
  /** Of the vehicle's hits passing the filter, before `limit` cut them. */
  total: number;
  time: Float32Array;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  match: Uint32Array;
  matchLabels: string[];
  player: Uint32Array;
  playerLabels: string[];
  team: Uint32Array;
  teamLabels: string[];
  cats: { name: string; codes: Uint32Array; labels: string[] }[];
  nums: { name: string; data: Float32Array }[];
}

export type HitWorkerReply =
  | { type: 'progress'; stats: LoadStats; vehicles: string[] }
  | { type: 'error'; message: string }
  | { id: number; type: 'answer'; value: unknown }
  | { id: number; type: 'failed'; message: string };


/** The load's lists (vehicles, players, shells), its matches and, in a browser, its hits. */
let store = new HitStore();
const stats: LoadStats = { files: 0, done: 0, matches: 0, hits: 0, bytes: 0, rows: 0, kept: 0, cached: 0, native: 0, failed: 0, empty: 0, ms: 0, stopped: 0, running: false, limit: 0, limitOf: 'tab', core: 0 };
let pool: Worker[] = [];
let generation = 0;
/** The load's files as they arrive (`files` messages), and what to do once more are here. */
let arriving: { files: File[]; tokens: (string | null)[]; more: () => void } | null = null;
let metaSent = 0;
/** Per plates key: the model's plate count and its hits' plates. */
const plateSets = new Map<string, PlateSet>();

/**
 * The native app: the core that keeps the hits, the batch being filled for it (on the load's codes, flights worked
 * out), batches on their way, and the hits of the vehicle shown (paged from the core when it is picked).
 */
let remote: CoreHits | null = null;
let staging: HitStore | null = null;
let spare: HitStore | null = null;
let sending: Promise<void> = Promise.resolve();
let inFlight = 0;
/** The core said the machine's memory is full: no more files are read. */
let coreFull = false;
let shown: { key: string; store: Promise<HitStore> } | null = null;
/** Bumped when the catalogue's entries arrive: a vehicle's family may take in more of the load's vehicles. */
let metaVersion = 0;

const post = (m: HitWorkerReply, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

/** Bytes the hits take: in the core and on their way there, or here. */
function heldBytes(): number {
  return remote ? remote.bytes + ((staging?.n ?? 0) + inFlight) * CORE_BYTES_PER_HIT : store.bytes();
}

function progress(): void {
  stats.hits = remote ? remote.rows + (staging?.n ?? 0) + inFlight : store.n;
  stats.matches = store.matches.length;
  stats.bytes = heldBytes();
  stats.core = remote?.handle ?? 0;
  const fresh = store.vehicles.list.slice(metaSent);
  metaSent = store.vehicles.list.length;
  post({ type: 'progress', stats: { ...stats }, vehicles: fresh });
}

/**
 * Hands the batch to the core (in order, one at a time; the next batch fills meanwhile). A batch the core refuses
 * (the machine's memory full) is not kept: its files count as not read.
 */
function flush(): Promise<void> {
  const r = remote, batch = staging;
  if (!r || !batch || !batch.n) return sending;
  staging = spare ?? new HitStore(store);
  spare = null;
  const files = batchFiles;
  batchFiles = 0;
  inFlight += batch.n;
  sending = sending.then(async () => {
    /** Hits of the batch not yet in the core's count. */
    let left = batch.n;
    try {
      if (remote !== r) return;
      const d = batch.derivedOf(0, batch.n);
      for (let from = 0; from < batch.n; ) {
        const to = Math.min(batch.n, from + Math.max(1, Math.floor(appendBytes / CORE_BYTES_PER_HIT)));
        const info = await r.append(batch.cols, d, from, to);
        if (info.full) {
          coreFull = true;
          stats.stopped += files;
          break;
        }
        // Counted by the core from here on, not twice.
        if (remote === r) inFlight -= to - from;
        left -= to - from;
        from = to;
        if (remote === r) progress();
      }
    } catch (e) {
      post({ type: 'error', message: `the core did not take the hits: ${(e as Error).message}` });
      coreFull = true;
    } finally {
      // A batch of a load since replaced is dropped with its lists.
      if (remote === r) {
        inFlight -= left;
        batch.clearRows();
        spare = batch;
        arriving?.more();
      }
    }
  });
  return sending;
}
let batchFiles = 0;
/** Bytes a batch, and an append, holds at most (the tests make it small). */
let appendBytes = APPEND_BYTES;

/**
 * Muzzle speeds of every shell the install's range catalogues list (`/__heat3d/ranges/wt`, `/__heat3d/ranges/dcs`),
 * by name: War Thunder's per shell, DCS World's per launcher (`muzzleVelocity`, for each shell it fires).
 */
async function loadCatalogue(): Promise<void> {
  if (store.catalogue.size) return;
  for (const game of ['wt', 'dcs']) {
    try {
      const r = await fetch(new URL(`/__heat3d/ranges/${game}`, self.location.origin));
      if (!r.ok || r.status === 204) continue;
      const doc = (await r.json()) as { weapons?: { detail?: { shells?: ({ name?: string; speed?: number } | string)[]; muzzleVelocity?: number } }[] };
      for (const w of doc.weapons ?? [])
        for (const s of w.detail?.shells ?? []) {
          if (typeof s === 'string') {
            if (typeof w.detail?.muzzleVelocity === 'number' && !store.catalogue.has(s.toLowerCase())) store.catalogue.set(s.toLowerCase(), w.detail.muzzleVelocity);
          } else if (s.name && typeof s.speed === 'number') store.catalogue.set(s.name.toLowerCase(), s.speed);
        }
    } catch {
      // No catalogue: muzzle speeds by the round's kind.
    }
  }
}

/** A core store for a new load, or none (a browser, an older core): then the hits stay here. */
async function startRemote(core: CoreEndpoint | null): Promise<void> {
  const old = remote;
  remote = null;
  staging = spare = null;
  inFlight = 0;
  batchFiles = 0;
  coreFull = false;
  shown = null;
  if (old) await old.release();
  if (!core) return;
  try {
    const r = new CoreHits(core);
    await r.start();
    remote = r;
    staging = new HitStore(store);
  } catch {
    // An older core: the hits stay in this worker, within the tab's memory.
  }
}

async function load(q: Extract<HitWorkerRequest, { type: 'load' }>): Promise<void> {
  const gen = ++generation;
  // Taken from here on: the rest of the files may come while the catalogue loads.
  const files = [...q.files];
  const tokens: (string | null)[] = q.files.map((_, i) => q.tokens?.[i] ?? null);
  const own = { files, tokens, more: () => {} };
  arriving = own;
  for (const w of pool) w.terminate();
  pool = [];
  if (!q.add) {
    store = new HitStore();
    plateSets.clear();
    metaSent = 0;
    Object.assign(stats, { files: 0, done: 0, rows: 0, kept: 0, cached: 0, native: 0, failed: 0, empty: 0, ms: 0, stopped: 0 });
    await startRemote(q.core);
    if (gen !== generation) return;
  } else if (remote) coreFull = false;
  await loadCatalogue();
  // The machine's figure as the page read it (free memory less a margin), else what the core says is free less its reserve.
  const budget = remote ? (q.coreBudget ?? Math.max(0, remote.available - remote.reserve) + remote.bytes) : q.budget;
  stats.limit = budget;
  stats.limitOf = remote ? 'machine' : 'tab';
  const base = stats.files;
  const total = Math.max(q.total ?? q.files.length, q.files.length);
  stats.files += total;
  stats.running = true;
  const t0 = performance.now() - stats.ms;
  const only = q.only?.length ? new Set(q.only) : null;
  progress();
  let next = 0;
  let lastProgress = 0;
  const jobs = Math.max(1, Math.min(q.jobs, total));
  /** Memory is full: the budget is reached, or the core says the machine's memory is (less its reserve). */
  const full = () => heldBytes() > budget || coreFull || (remote !== null && remote.total > 0 && remote.available - ((staging?.n ?? 0) + inFlight) * CORE_BYTES_PER_HIT < remote.reserve);
  /** Batches pile up faster than the core takes them: wait. */
  const backlog = () => remote !== null && inFlight * CORE_BYTES_PER_HIT > 2 * appendBytes;
  await new Promise<void>((resolve) => {
    let busy = 0;
    // Readers with nothing to read while the rest of the files are on their way.
    const waiting = new Set<Worker>();
    own.more = () => {
      for (const w of [...waiting]) {
        waiting.delete(w);
        feed(w);
      }
    };
    const feed = (w: Worker) => {
      if (gen !== generation) return;
      if (next >= total || full()) {
        if (full() && next < total) {
          stats.stopped += total - next;
          next = total;
        }
        if (busy === 0) resolve();
        return;
      }
      if (next >= files.length || backlog()) {
        waiting.add(w);
        return;
      }
      const i = next++;
      busy++;
      const token = tokens[i] ?? null;
      w.postMessage({ type: 'scan', index: base + i, file: files[i], partNames: null, pose: q.pose, cache: q.cache, native: q.core && token ? { core: q.core, token } : null } satisfies ScanRequest);
    };
    for (let k = 0; k < jobs; k++) {
      const w = new Worker(new URL('./scanWorker.ts', import.meta.url), { type: 'module' });
      pool.push(w);
      // The part names once a worker, not with every file.
      w.postMessage({ type: 'names', names: q.partNames } satisfies ScanRequest);
      w.onmessage = (e: MessageEvent<ScanReply>) => {
        if (gen !== generation) return;
        busy--;
        const r = e.data;
        stats.done++;
        if (r.error) {
          stats.failed++;
          stats.lastError = `${files[r.index - base]?.name ?? r.index}: ${r.error}`;
        }
        else if (!r.block) stats.empty++;
        else {
          // Only the vehicles picked (memory was full): the other hits are not kept.
          const block = only ? keepVictims(r.block, only) : r.block;
          const into = remote && staging ? staging : store;
          if (block.cols.n) into.add(block);
          into.deriveFlights();
          if (into === staging) {
            batchFiles++;
            if (staging.n * CORE_BYTES_PER_HIT >= appendBytes) void flush();
          }
          stats.rows += r.block.rows;
          stats.kept += r.block.kept;
          if (r.cached) stats.cached++;
          if (r.block.native) stats.native++;
        }
        stats.ms = performance.now() - t0;
        const now = performance.now();
        if (now - lastProgress > 250) {
          lastProgress = now;
          progress();
        }
        feed(w);
      };
      // A reader that fails to start (its module, its memory) takes no more files; its file counts as failed.
      let dead = false;
      w.onerror = (ev) => {
        ev.preventDefault?.();
        if (dead) return;
        dead = true;
        busy--;
        stats.done++;
        stats.failed++;
        post({ type: 'error', message: `a reader stopped: ${(ev as ErrorEvent).message ?? 'error'}` });
        w.terminate();
        waiting.delete(w);
        const alive = pool.filter((x) => x !== w);
        pool.length = 0;
        pool.push(...alive);
        if (!alive.length) {
          stats.failed += total - next;
          stats.done += total - next;
          next = total;
          if (busy <= 0) resolve();
        } else if (busy <= 0 && next >= total) resolve();
      };
      feed(w);
    }
  });
  if (gen !== generation) return;
  if (arriving === own) arriving = null;
  for (const w of pool) w.terminate();
  pool = [];
  await flush();
  if (gen !== generation) return;
  stats.running = false;
  stats.ms = performance.now() - t0;
  plateSets.clear();
  store.plateHits.clear();
  shown = null;
  progress();
}

/**
 * The store the panel's questions about a vehicle run on: the whole load's in a browser; in the native app the
 * vehicle's hits (grouping) alone, paged from the core once, while it stays the one shown.
 */
function storeFor(vehicle: string, grouping: Grouping): Promise<HitStore> {
  const r = remote;
  if (!r) return Promise.resolve(store);
  const key = `${vehicle}|${grouping}|${r.handle}|${r.rows}|${metaVersion}`;
  if (shown?.key === key) return shown.store;
  plateSets.clear();
  const codes = [...victimsOf(store, vehicle, grouping)];
  const p = (async () => {
    await sending;
    const s = new HitStore(store);
    let first = true;
    for await (const page of r.select('victim', codes)) {
      if (first) s.reserve(page.total);
      first = false;
      s.appendRows(page.cols, page.derived);
    }
    return s;
  })();
  shown = { key, store: p };
  p.catch(() => {
    if (shown?.store === p) shown = null;
  });
  return p;
}

async function facets(): Promise<Facets> {
  if (!remote) return facetsFrom(store, countsOf(store));
  await sending;
  const c = await remote.counts(COUNTED);
  const counts = Object.fromEntries(COUNTED.map((k, i) => [k, c[i]])) as unknown as HitCounts;
  return facetsFrom(store, counts);
}

async function plates(q: Extract<HitWorkerRequest, { type: 'plates' }>): Promise<{ count: number; withPlate: number }> {
  const s = await storeFor(q.vehicle, q.grouping);
  const rows = vehicleRows(s, q.vehicle, q.grouping);
  const ph = s.platesFor(`${q.key}|${q.grouping}|${q.vehicle}|${s.n}`, rows, q.plates, q.names, q.turret, q.gun);
  const at = new Int32Array(s.n).fill(-1);
  for (let j = 0; j < rows.length; j++) at[rows[j]] = j;
  plateSets.set(q.key, { count: q.plates.length, ph, at, vehicle: q.vehicle, grouping: q.grouping, plates: q.plates });
  let withPlate = 0;
  for (let j = 0; j < ph.plate.length; j++) if (ph.plate[j] >= 0) withPlate++;
  return { count: q.plates.length, withPlate };
}

async function answer(q: Extract<HitWorkerRequest, { id: number }>): Promise<void> {
  switch (q.type) {
    case 'facets':
      post({ id: q.id, type: 'answer', value: await facets() });
      return;
    case 'plates':
      post({ id: q.id, type: 'answer', value: await plates(q) });
      return;
    case 'view': {
      const s = await storeFor(q.vehicle, q.grouping);
      const r = view(s, q, q.platesKey ? plateSets.get(q.platesKey) : undefined);
      post({ id: q.id, type: 'answer', value: r }, [r.marks.point.buffer, r.marks.normal.buffer, r.marks.index.buffer, r.marks.result.buffer, r.marks.calibre.buffer, r.marks.effects.buffer, ...(r.heat ? [r.heat.mesh.buffer] : [])] as ArrayBuffer[]);
      return;
    }
    case 'packOut': {
      const s = await storeFor(q.vehicle, q.grouping);
      const buf = packHits(s, vehicleRows(s, q.vehicle, q.grouping), q.vehicle, q.grouping);
      post({ id: q.id, type: 'answer', value: buf }, [buf]);
      return;
    }
    case 'pack': {
      const { store: s } = storeFromPack(q.data);
      generation++;
      arriving = null;
      for (const w of pool) w.terminate();
      pool = [];
      await startRemote(null);
      // The lists the catalogue entries were sent for are this store's from now on.
      s.meta = [];
      store = s;
      metaSent = 0;
      plateSets.clear();
      forgetRows(store);
      Object.assign(stats, { files: 0, done: 0, rows: 0, kept: s.n, cached: 0, native: 0, failed: 0, empty: 0, ms: 0, stopped: 0, running: false, limit: 0, limitOf: 'tab' });
      await loadCatalogue();
      progress();
      post({ id: q.id, type: 'answer', value: s.n });
      return;
    }
    case 'hit': {
      // A mark's index is into the store its view ran on: the vehicle shown's in the app.
      const s = remote ? await shown?.store.catch(() => null) : store;
      post({ id: q.id, type: 'answer', value: s ? hit(s, q.index, q.platesKey ? plateSets.get(q.platesKey) : undefined) : null });
      return;
    }
    case 'rows': {
      const s = await storeFor(q.vehicle, q.grouping);
      const r = hitRows(s, q, q.platesKey ? plateSets.get(q.platesKey) : undefined);
      post({ id: q.id, type: 'answer', value: r }, [r.time, r.x, r.y, r.z, r.match, r.player, r.team, ...r.cats.map((x) => x.codes), ...r.nums.map((x) => x.data)].map((a) => a.buffer as ArrayBuffer));
      return;
    }
  }
}

self.onmessage = (e: MessageEvent<HitWorkerRequest>) => {
  const q = e.data;
  try {
    switch (q.type) {
      case 'load':
        load(q).catch((err) => post({ type: 'error', message: (err as Error).message }));
        return;
      case 'files':
        // The rest of the load's files (a cancelled load's are dropped).
        if (!arriving) return;
        for (let i = 0; i < q.files.length; i++) {
          arriving.files.push(q.files[i]);
          arriving.tokens.push(q.tokens?.[i] ?? null);
        }
        arriving.more();
        return;
      case 'cancel':
        generation++;
        arriving = null;
        for (const w of pool) w.terminate();
        pool = [];
        stats.running = false;
        // The hits read so far are kept, as in a browser.
        void flush().then(progress);
        progress();
        return;
      case 'meta':
        for (const [id, m] of Object.entries(q.meta)) {
          const code = store.vehicles.get(id);
          if (code !== undefined) store.meta[code] = m;
        }
        forgetRows(store);
        metaVersion++;
        return;
      default:
        answer(q).catch((err) => post({ id: q.id, type: 'failed', message: (err as Error).message ?? String(err) }));
    }
  } catch (err) {
    if ('id' in q) post({ id: q.id, type: 'failed', message: (err as Error).message ?? String(err) });
    else post({ type: 'error', message: (err as Error).message ?? String(err) });
  }
};

/** For the tests: the store the worker holds (its lists; in a browser its hits), and the vehicle shown's. */
export function _store(): HitStore {
  return store;
}
export function _shown(): Promise<HitStore> | null {
  return shown?.store ?? null;
}
export function _appendBytes(n: number): void {
  appendBytes = n;
}
