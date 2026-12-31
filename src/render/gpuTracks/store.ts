/**
 * Tracks for the GPU: every tracked thing's keyframes in two flat typed
 * arrays, built once a dataset, so a compute pass can place every unit at the
 * playhead and the CPU does nothing per unit per frame. What the figure
 * overlay of hundreds or thousands of matches is drawn from.
 *
 * Per key 12 bytes: x, y, z and t in 16 bits each, across the span of the
 * `CHUNK_KEYS` keys around it (a fighter's 16 s at 300 m/s in 7 cm and
 * 0.25 ms steps, wherever in a theatre and however long the recording; a
 * soldier's in well under a millimetre), and the attitude as a
 * quaternion in four signed bytes (0.5 degree). Velocities are not stored: the shader takes them from the
 * neighbouring keys, the three-point estimate `motion.ts` uses, so the curve
 * on the GPU is the curve on the CPU.
 *
 * Lossless by default: every own position sample is a key (doubled times
 * dropped). Only when the keys would not fit the GPU's largest buffer is the
 * data reduced, adaptively: a sample is left out while the curve through the
 * ones kept stays within `tolerance` metres of it (dead-reckoning test from
 * the last kept key at its velocity), with at most `MAX_GAP` seconds between
 * keys. The tolerance used and what it cost are kept, to be shown.
 *
 * Per track 64 bytes: first key, key count, team colour (rgba8), full and
 * coarse mesh index (the far one in slot 6), the figure's longest side,
 * flags (air: turns with its pitch and roll; attitude: has one; weapon: a
 * missile, rocket or bomb, drawn with a streak behind it), the dead span
 * in the upper halves of slots 5 and 6 (`setDeadSpan`), and the
 * span its keys are in: origin x, y, z and the step of a position unit
 * (slots 8-11), first time and the step of a time unit (12-13), and the
 * seconds it is held past its last key plus one (14; 0 for the viewer's
 * lifetime alone, `data/despawn.ts`), and what it is far off - domain,
 * symbol class and team (15, `figures/symbolClass.ts`). Slot 7: where in the same table the
 * track's chunk spans start (u32), one of `CHUNK_U32` per `CHUNK_KEYS` keys
 * laid out as slots 8-13; 0 where every key is in the track's span (the lean
 * overlay's). Over a whole track 16 bits are too coarse for a long or
 * theatre-sized one (five hours in 0.27 s steps: 80 m along the path of a
 * fast jet), so keys count from their chunk's span; the track's span stays
 * as its bounds.
 */

import { unitsPerMetreOf } from '../../data/worldUnits';
import type { Dataset } from '../../state/types';
import { unitColor } from '../colors';
import { FigureReplay, teamRingMesh } from '../../figures/replay';
import { meshOf, type FigureMesh } from '../../figures/instances';
import { followSessionPacks, noteStandIn } from '../../figures/packModels';
import { poseFrame } from '../../figures/kit';
import { positionRows, quatOfFrame } from '../../figures/motion';
import { rowReader } from '../../data/packed';
import { CATALOG } from '../../figures/catalog';
import { endsOf, holdAfterKeys } from '../../data/despawn';
import { FRESH, sliceBudget, sliced, WAIT, type SliceJob } from '../../data/slices';
import type { ModelAnswer } from '../../figures/modelWorker';
import { knownHostMemory } from '../../data/hostMemory';
import { isMemoryRefusal, onMemoryRefused } from '../../data/pageRoom';
import { receivedMesh, type ModelMesh } from '../../figures/modelMesh';
import { deadInSpan, deathsOf, lastDeadSpan, packDeadSpan } from '../../data/deaths';
import { aimSteps, type AimNow } from '../../figures/aim';
import { gearColumns, gearUpKeys } from '../../figures/gearstate';
import { CHUNK_KEYS, CHUNK_SHIFT, CHUNK_U32 } from './chunks';
import { DART_MESHES, dartIndex, dartMeshes } from '../symbols/darts';
import { classify, Domain, isEffectDomain, isWeaponDomain, noseOnFlight, packWord } from '../../figures/symbolClass';
import { markGaps } from '../../data/gaps';
import { retimeSteps } from '../../data/retime';
import { makeResident } from '../../figures/residency';
import { modelLru, registerMeshHolder } from '../../figures/meshBudget';
import { giveAgain, meshBytes, wanted } from '../../figures/meshVertices';
import { matchIndexSteps } from '../../figures/match';
import { columnsPending, columnsRead } from '../../data/columnWant';
import { modelPackIndexStamp } from '../../figures/figurepack';
import { modelChoiceStamp } from '../../figures/modelChoice';
import { gunTable, MOUNT_COLUMNS, mountsSteps, type GunTable, type Mounts } from '../../figures/mounts';
import { encodeChunk } from './chunks';
import { DROP_KEYS, dropPaths, dropTrack, EVENT_COLUMNS, storeEvents, wingmenOf, wingTrack, type DropPath, type PlaceAt } from './extras';
import { eventsOnPage, hasEvents, type TrackEvents } from './events';
import { gunWords } from './guns';
import { packPerson } from './people';
import { ridersSteps } from '../../data/riders';
import { ownPlaces, ridesSteps, seatRides, type StoreRides } from './rides';
import { eachStretch, LooksBuilder, type LookRows, type StoreLooks } from './looks';
import { EVER, lookAt, markMore, pointerWords, RIDE_U32, TRACK_U32, writeHeads, type TrackMore } from './moreWords';
import { shapeOf, type Shape } from '../../figures/cabin';
import { legWord } from '../../figures/meshVertices';
import { personNow, POSTURE_COLUMNS, postureColumns, trackSteps } from '../../figures/personMotion';
import { keyAct, LEAN_LEG } from './personWord';
import { flagColumn, armCodes } from '../../figures/personActions';
import { CUFFED_COLUMNS, SURRENDER_COLUMNS } from '../../data/postureColumns';

export { CHUNK_KEYS, CHUNK_SHIFT, CHUNK_U32, encodeChunk } from './chunks';

export { TRACK_U32 } from './moreWords';
export const KEY_U32 = 2;
/**
 * Keys one GPU buffer of x, y, z, t holds (8 bytes each, just under the 2 GB
 * a WebGPU buffer may be): beyond them the keys go on in a second buffer, so
 * the GPU tracks hold up to `KEY_BUFFERS` times this many.
 */
export const KEYS_PER_BUFFER = (1 << 28) - (1 << 16);
export const KEY_BUFFERS = 2;
/** Steps a coordinate or the time spans within a chunk or track (16 bits). */
const STEPS = 65535;
/** Most seconds between two keys when the data is reduced. */
const MAX_GAP = 4;
/** Tolerances tried, metres, when lossless does not fit. */
const TOLERANCES = [0.5, 1, 2, 5, 10, 20, 50, 100];

export const FLAG_AIR = 1;
export const FLAG_ATTITUDE = 2;
export const FLAG_WEAPON = 4;
/** Slot 14 of a track the data says lives on past its last key: held until the recording ends, not by the viewer's lifetime. */
export const HOLD_ON = 2e9;
/** The track has turret and gun keys (`keysAim`). */
export const FLAG_AIM = 8;
/** The track has gaps in its samples: a key with `GAP_BIT` set in its attitude word is followed by one (`data/gaps.ts`). */
export const FLAG_GAPS = 16;
/** The track turns its nose onto its flight when fast (`noseOnFlight`: fliers, not ships or vehicles). */
export const FLAG_NOSE = 32;
/** The track's turrets turn by their own rows (`guns`): its instance names its track instead of one turret yaw. */
export const FLAG_GUNS = 64;
/**
 * The track is a person with joints: its keys' words in `keysAim` say how they hold themselves (`people.ts`). One whose
 * model is still to come has it too: the words go over with the keys, and only the table goes again with the model.
 */
export const FLAG_PERSON = 128;
/**
 * The rings under people's feet in their team's colour (`figures/replay.ts` `teamRingMesh`), thin then wide, kept
 * right after the darts: the place pass puts one under every person it draws, as the CPU does. Without them the people
 * the graphics card placed stood on bare ground while the CPU's had a ring at every team colour setting (2026-12-22).
 */
export const RING_MESH = DART_MESHES;
/** The meshes every store starts with: the darts, then the two rings. Their runs are not cut by the triangle budget. */
export const FIXED_MESHES = DART_MESHES + 2;
/** Where in slot 5 a track's own far threshold is (`figures/detail.ts` `farBelowPx`): bits 8-15, px; 0 the usual. */
export const FAR_PX_SHIFT = 8;
/** A track's own far threshold (px at the default `fullPx`, 0: the usual third) from its slot 5. */
export function farPxOf(slot5: number): number {
  return (slot5 >>> FAR_PX_SHIFT) & 255;
}
/**
 * In a key's attitude word (`keysB`): a gap follows the key. The attitude's w
 * is kept 0 or more (the slerps take the short arc whichever sign a key has),
 * so its byte's top bit is free.
 */
export const GAP_BIT = 0x80000000;
/** A packed aim half that is not there. */
export const AIM_NONE = 0xffff;
/**
 * A key's aim word with no turret or gun whose landing gear is up (`figures/gearstate.ts`): the yaw half (a yaw never
 * packs to it: a full turn is 0) this, the pitch half `AIM_NONE`.
 */
export const AIM_GEAR_UP = 0xfffe;
export const GEAR_UP_WORD = ((AIM_NONE << 16) | AIM_GEAR_UP) >>> 0;

/** A turret yaw (radians) and gun elevation (radians) in one u32: 16 bits each across a turn and a half turn; `AIM_NONE` for either missing. */
export function packAim(yaw: number, pitch: number): number {
  const y = Number.isFinite(yaw) ? Math.round(((((yaw + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / (2 * Math.PI) * 65534) % 65534 : AIM_NONE;
  const p = Number.isFinite(pitch) ? Math.round((Math.max(-Math.PI / 2, Math.min(Math.PI / 2, pitch)) + Math.PI / 2) / Math.PI * 65534) : AIM_NONE;
  return (y | (p << 16)) >>> 0;
}

/** `packAim` undone: [yaw, pitch], NaN for a missing half. */
export function unpackAim(v: number): [number, number] {
  const y = v & 0xffff;
  const p = v >>> 16;
  return [y >= AIM_GEAR_UP ? NaN : (y / 65534) * 2 * Math.PI - Math.PI, p === AIM_NONE ? NaN : (p / 65534) * Math.PI - Math.PI / 2];
}

/**
 * A track's dead span (`data/deaths.ts` `packDeadSpan`) in its slots: the
 * death in the upper half of slot 5 (the flags keep the lower), the return
 * to life in the upper half of slot 6 (the far mesh keeps the lower).
 */
export function setDeadSpan(trackData: Uint32Array, o8: number, packed: number): void {
  trackData[o8 + 5] = ((trackData[o8 + 5] & 0xffff) | ((packed & 0xffff) << 16)) >>> 0;
  trackData[o8 + 6] = ((trackData[o8 + 6] & 0xffff) | (packed & 0xffff0000)) >>> 0;
}

/** Whether track `i` is a wreck at fraction `frac` of its keys, first to last (`setDeadSpan`). */
export function trackDeadAt(trackData: Uint32Array, i: number, frac: number): boolean {
  const o = i * TRACK_U32;
  return deadInSpan(((trackData[o + 5] >>> 16) | (trackData[o + 6] & 0xffff0000)) >>> 0, frac);
}

/** Deaths to mark: x, y, z and the time a marker, and its team colour (rgba8). */
export interface TrackMarkers {
  count: number;
  data: Float32Array;
  colour: Uint32Array;
}

export interface GpuTrackStore {
  readonly dataset: Dataset;
  readonly tracks: number;
  /** TRACK_U32 a track. */
  readonly trackData: Uint32Array;
  /** KEY_U32 a key: x | y << 16, z | t << 16, each 16 bits across its track's span (`decodeKey`). */
  readonly keysA: Uint32Array;
  /** One a key: the attitude, snorm8 x4 (x, y, z, w). */
  readonly keysB: Uint32Array;
  /** The row each key was made from (CPU only, for labels and cards); null where a row stands for a whole track (`trackRow`). */
  readonly keyRow: Int32Array | null;
  /**
   * One a key where the data has turrets and guns (`figures/aim.ts`): the
   * turret's yaw and the gun's elevation (`packAim`). Uploaded after the
   * tracks, in the same buffer; the tracks it is for carry `FLAG_AIM`, a person's (`people.ts`) `FLAG_PERSON`.
   */
  readonly keysAim?: Uint32Array | null;
  /** Who sits in what (`rides.ts`), behind the tracks and their chunks in `trackData`; absent: nobody. */
  readonly rides?: StoreRides | null;
  /** What a track is besides its own words, by time (`looks.ts`), behind the tracks and their chunks too; absent: every one is one thing. */
  readonly looks?: StoreLooks | null;
  /** The row standing for each track, where keys have no rows of their own (the lean overlay). */
  readonly trackRow?: Int32Array;
  /** Deaths to mark, where the data has them. */
  readonly markers?: TrackMarkers | null;
  /**
   * The first of the tracks that are no person's own (`extras.ts`): a squadron's wingmen and what is dropped, their
   * `personOf` the squadron's or the dropper's person. Absent: every track is a person's.
   */
  readonly extraFrom?: number;
  /** Per track from `extraFrom` on, the legend group of a drop (its place in `UNIT_GROUPS` plus one), 0 for a wingman. */
  readonly extraGroup?: Uint8Array;
  /** Every turret's own rows for the shader (`guns.ts`), null where the data has none. */
  readonly guns?: Uint32Array | null;
  /** Shots, muzzle flashes and bursts (`events.ts`), null where the data has none. */
  readonly events?: TrackEvents | null;
  readonly keys: number;
  /** First the darts, the far stand-ins, one a domain (`symbols/darts.ts`), and the rings (`RING_MESH`); then each figure's full, coarse and far builds. */
  readonly meshes: FigureMesh[];
  /** What holds its meshes in the figure budget for as long as it lives (`figures/meshBudget.ts`). */
  readonly figures?: object;
  /** Per mesh, how many tracks may draw with it: the room its instances need. */
  readonly meshTracks: Uint32Array;
  /** Track -> person, person -> track (-1: none). */
  readonly personOf: Int32Array;
  readonly trackOf: Int32Array;
  /** Data units in a metre. */
  readonly units: number;
  /** 0: every sample kept; else the metres a reduced curve stays within. */
  readonly tolerance: number;
  readonly samples: number;
  /** Bytes on the GPU for tracks and keys. */
  readonly bytes: number;
  readonly buildMs: number;
}

const DARTS = dartMeshes();

function packQuat(q: ArrayLike<number>): number {
  const b = (x: number) => (Math.round(Math.max(-1, Math.min(1, x)) * 127) & 0xff) >>> 0;
  return (b(q[0]) | (b(q[1]) << 8) | (b(q[2]) << 16) | (b(q[3]) << 24)) >>> 0;
}

function rgba8(r: number, g: number, b: number): number {
  const c = (x: number) => Math.round(Math.max(0, Math.min(1, x)) * 255);
  return (c(r) | (c(g) << 8) | (c(b) << 16) | (255 << 24)) >>> 0;
}

/**
 * What tracks are drawn as: each track's figure (by its row's name and type
 * columns), its full, coarse and far meshes, longest side and flags, and its
 * team colour (or a colour of its own group's, where asked) - slots 2 to 6.
 */
/** A kind's models as the model worker built them, once a session: pure geometry, the same for every load. */
interface KindModels {
  full: FigureMesh;
  coarse: FigureMesh | null;
  far: FigureMesh | null;
  longest: number;
  air: boolean;
  /** `Template.farFromPx` (0: the usual threshold). */
  farPx: number;
  /** Its turrets that name a gun. */
  guns: GunTable | null;
  /** Where people sit in it (`figures/cabin.ts`); null for a person. */
  shape: Shape | null;
  /** A person whose weapon is built into the hands. */
  armed: boolean;
}

/** Ids for the meshes the worker built: far above the ones `meshOf` counts up from, so the two never meet. */
let workerMeshId = 1 << 30;
/** Above 0 while a store is built whole (`gpuTrackStore`): the kinds are built on this thread then. */
let syncBuild = 0;
/** The model workers (`modelWorker.ts`): undefined until first asked, null where none can start. */
let modelWorkers: Worker[] | null | undefined;
/** Memory a model worker may come to hold: its pack data (`WORKER_DATA_ROOM`, 128 MB) and its own heap. */
export const MODEL_WORKER_BYTES = 256e6;
/**
 * The share of the page's array memory the model workers may take together. A page and its workers allocate their
 * arrays inside one wall of about 15.75 GB whatever the machine has (`data/memory.ts` `MAX_TAB_ARRAY_BYTES`, 12 GB of it
 * the data's); fourteen workers past 43 War Thunder battles met it, 39 of 376 kinds were never built (2026-12-22).
 */
export const MODEL_WORKERS_ARRAY_ROOM = 1.5e9;
/**
 * The pack data all model workers keep together, shared among them (`ModelRoom`): each kept 128 MB of its own, five
 * workers 640 MB, and the page met its wall again (2026-12-22).
 */
export const MODEL_WORKERS_DATA_ROOM = 256e6;

/**
 * How many model workers build kinds side by side (`localStorage['heat3d.modelWorkers']` for probes). In the app every
 * core but two, as many as a quarter of the free memory and the page's array room hold (`MODEL_WORKER_BYTES` each, at
 * most `MODEL_WORKERS_ARRAY_ROOM` together; half as many after every allocation refused); in a browser a quarter of the
 * cores, 1 to 4. One worker built 43 War Thunder battles' 376 kinds one after another: 116 were here after a minute
 * (2026-12-22).
 */
export function modelWorkerCount(env: { app?: boolean; cores?: number; freeBytes?: number | null } = {}): number {
  const asked = askedWorkers();
  if (asked) return asked;
  const cores = env.cores ?? (typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4);
  const app = env.app ?? '__TAURI_INTERNALS__' in globalThis;
  if (!app) return Math.max(1, Math.min(4, Math.floor(cores / 4)));
  const free = env.freeBytes !== undefined ? env.freeBytes : (knownHostMemory()?.freeBytes ?? null);
  const room = Math.min(free === null ? Infinity : free / 4, MODEL_WORKERS_ARRAY_ROOM);
  return Math.max(1, Math.min(cores - 2, Math.floor(room / MODEL_WORKER_BYTES)));
}
/** The count a probe asked for (`localStorage['heat3d.modelWorkers']`), or 0. */
function askedWorkers(): number {
  try {
    const n = Number(globalThis.localStorage?.getItem('heat3d.modelWorkers'));
    return n >= 1 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}
/** Kinds a worker is given at once: the next is there as it finishes one, the rest wait here, the most wanted first. */
const PER_WORKER = 2;
/** Kinds waiting for a worker, and how much each is wanted (`prioritiseLateKinds`). */
const kindQueue = new Map<string, number>();
/** Kinds on a worker, by worker. */
const onWorker = new Map<string, Worker>();
const busy = new Map<Worker, number>();
/** When kinds were asked and came, and what they took (`kindModelsState`, probes). */
const kindTimes = { firstAsk: NaN, lastBack: NaN, fetchMs: 0, buildMs: 0, waitMs: 0, maxWaitMs: 0, answers: 0, takeMs: 0, takeMaxMs: 0, shrunk: 0 };
const askedAt = new Map<string, number>();
/** Kinds asked for their meshes' vertices again (`figures/meshVertices.ts`), with those meshes: full, coarse, far. */
const kindRefills = new Map<string, (FigureMesh | null)[]>();
const kindJobs = new Map<string, { done: boolean; value: KindModels | null; failed: boolean; standIn?: boolean }>();

/** The kinds waiting given to the workers with room, the most wanted first. */
function pump(): void {
  if (!modelWorkers) return;
  for (;;) {
    if (!kindQueue.size) return;
    let w: Worker | null = null;
    // Only the first `maxWorkers`: those past it finish what they have and go (`answered`). Given more, three workers
    // went on building after the frames had said one (2026-12-22).
    for (const x of modelWorkers.slice(0, maxWorkers)) if ((busy.get(x) ?? 0) < PER_WORKER && (!w || (busy.get(x) ?? 0) < (busy.get(w) ?? 0))) w = x;
    // Every one busy: another started, up to `modelWorkerCount` (each costs its start and its memory, so not before).
    if ((!w || (busy.get(w) ?? 0) > 0) && modelWorkers.length < maxWorkers) w = spawn() ?? w;
    if (!w) return;
    let best = '';
    let most = -Infinity;
    for (const [k, p] of kindQueue)
      if (p > most) {
        most = p;
        best = k;
      }
    kindQueue.delete(best);
    onWorker.set(best, w);
    busy.set(w, (busy.get(w) ?? 0) + 1);
    w.postMessage({ kind: best });
  }
}

/** Milliseconds a frame spends taking the workers' answers in (`takeModelAnswers`); the rest wait for the next frame. */
export const ANSWER_MS = 2;
/** Answers not taken in yet, oldest first. */
const answers: MessageEvent<ModelAnswer>[] = [];
let answersTimer: ReturnType<typeof setTimeout> | null = null;
/** Tries of a kind its worker had no memory for (`MODEL_WORKER_TRIES`). */
const refusedTries = new Map<string, number>();
const MODEL_WORKER_TRIES = 3;

/**
 * A worker's answer, taken in by the next frame (`takeModelAnswers`): fourteen workers' answers in one task cost the
 * frame they landed in. Where no frame comes (nothing drawn), within a moment all the same.
 */
function answered(e: MessageEvent<ModelAnswer>): void {
  // The worker free for the next kind at once; only taking the answer in waits.
  const w = onWorker.get(e.data.kind);
  if (w) {
    onWorker.delete(e.data.kind);
    busy.set(w, Math.max(0, (busy.get(w) ?? 1) - 1));
  }
  answers.push(e);
  pump();
  // Nothing left to build: all but one let go, and their pack data with them (they start again when kinds come); those
  // past `maxWorkers` as soon as they are done.
  if (modelWorkers)
    for (let i = modelWorkers.length - 1; i > 0; i--)
      if ((!kindQueue.size || i >= maxWorkers) && !(busy.get(modelWorkers[i]) ?? 0)) {
        modelWorkers[i].terminate();
        busy.delete(modelWorkers[i]);
        modelWorkers.splice(i, 1);
      }
  waitForFrames();
}

let tookAt = -Infinity;
/** Answers no frame takes in (nothing drawn) taken in all the same, a few each 100 ms. */
function waitForFrames(): void {
  answersTimer ??= setTimeout(() => {
    answersTimer = null;
    if (performance.now() - tookAt > 100) takeModelAnswers(ANSWER_MS, NaN);
    if (answers.length) waitForFrames();
  }, 100);
}

/** A frame longer than this while kinds are built, ms (`SLOW_FRAMES` of them in `SLOW_WITHIN_MS`: fewer workers). */
export const SLOW_FRAME_MS = 50;
const SLOW_FRAMES = 3;
const SLOW_WITHIN_MS = 2000;
/** One more worker after this long with no frame past `SLOW_FRAME_MS`, ms; none for `HOLD_MS` after fewer. */
export const GROW_AFTER_MS = 3000;
export const HOLD_MS = 10_000;
let lastFrameAt = NaN;
const slowAt: number[] = [];
/** When a frame was last slow (or the building began), the workers last grew, and until when they may not. */
let lastSlowAt = NaN;
let grownAt = -Infinity;
let holdUntil = -Infinity;

/**
 * The frames while kinds are built decide how many workers build them: one at first, one more after every
 * `GROW_AFTER_MS` with no frame past `SLOW_FRAME_MS`, up to `modelWorkerCount`; half as many after `SLOW_FRAMES` slow
 * frames within `SLOW_WITHIN_MS`, and none more for `HOLD_MS`. A faster fill is not worth a dropped frame: five
 * workers past 43 War Thunder battles kept the page's collector busy 4 of 10 s (their arrays and the page's share one
 * wall), frames of 120 to 150 ms (2026-12-22).
 */
export function noteModelFrame(now: number = performance.now()): void {
  // Not a frame (answers taken in by the timer).
  if (Number.isNaN(now)) return;
  const gap = now - lastFrameAt;
  lastFrameAt = now;
  if (!modelWorkers || (!kindQueue.size && ![...busy.values()].some((n) => n > 0))) {
    lastSlowAt = NaN;
    return;
  }
  if (Number.isNaN(lastSlowAt)) lastSlowAt = now;
  if (gap > SLOW_FRAME_MS) {
    lastSlowAt = now;
    slowAt.push(now);
    while (slowAt.length && now - slowAt[0] > SLOW_WITHIN_MS) slowAt.shift();
    if (slowAt.length < SLOW_FRAMES || maxWorkers <= 1) return;
    slowAt.length = 0;
    fewerWorkers();
    holdUntil = now + HOLD_MS;
    return;
  }
  if (maxWorkers >= workerCeiling || now < holdUntil || now - lastSlowAt < GROW_AFTER_MS || now - grownAt < GROW_AFTER_MS) return;
  maxWorkers++;
  grownAt = now;
  pump();
}

/** The workers' answers taken in, as many as `ms` holds (at least one); the engine's frame calls it. */
export function takeModelAnswers(ms: number = ANSWER_MS, now: number = performance.now()): number {
  noteModelFrame(now);
  if (!answers.length) return 0;
  const t0 = performance.now();
  tookAt = t0;
  let n = 0;
  while (answers.length && (n === 0 || performance.now() - t0 < ms)) {
    take(answers.shift()!);
    n++;
  }
  const took = performance.now() - t0;
  kindTimes.takeMs += took;
  kindTimes.takeMaxMs = Math.max(kindTimes.takeMaxMs, took);
  return n;
}

/** An answer taken in: a kind's models, or a kind's vertices asked for again. */
function take(e: MessageEvent<ModelAnswer>): void {
  const kind = e.data.kind;
  const m = e.data.models;
  const lods = m ? [m.full, m.coarse, m.far] : [];
  // Asked for its vertices again (`figures/meshVertices.ts`): the meshes that miss theirs take them.
  const refill = kindRefills.get(kind);
  if (refill) {
    kindRefills.delete(kind);
    const back = refill.filter((x, i): x is FigureMesh => !!x && !!lods[i] && wanted(x) && giveAgain(x, lods[i]!.data, lods[i]!.count));
    makeResident(back);
  }
  const job = kindJobs.get(kind);
  // No memory for it in the worker: fewer workers, and the kind asked again (`MODEL_WORKER_TRIES`).
  if (job && !job.done && e.data.error && isMemoryRefusal(e.data.error) && (refusedTries.get(kind) ?? 0) < MODEL_WORKER_TRIES) {
    refusedTries.set(kind, (refusedTries.get(kind) ?? 0) + 1);
    fewerWorkers();
    workerCeiling = Math.min(workerCeiling, maxWorkers);
    kindQueue.set(kind, kindQueue.get(kind) ?? 0);
    pump();
    return;
  }
  if (job && !job.done) {
    const at = askedAt.get(kind);
    askedAt.delete(kind);
    const now = performance.now();
    kindTimes.lastBack = now;
    kindTimes.answers++;
    kindTimes.fetchMs += e.data.ms?.fetch ?? 0;
    kindTimes.buildMs += e.data.ms?.build ?? 0;
    if (at !== undefined) {
      kindTimes.waitMs += now - at;
      kindTimes.maxWaitMs = Math.max(kindTimes.maxWaitMs, now - at);
    }
    const own: (FigureMesh | null)[] = [];
    const again = (): void => {
      if (kindRefills.has(kind)) return;
      kindRefills.set(kind, own);
      modelWorkers?.[0]?.postMessage({ kind });
    };
    const adopt = (x: ModelMesh | null): FigureMesh | null => {
      const mesh = x ? receivedMesh(x, workerMeshId++, again) : null;
      own.push(mesh);
      return mesh;
    };
    job.value = m ? { full: adopt(m.full)!, coarse: adopt(m.coarse), far: adopt(m.far), longest: m.longest, air: m.air, farPx: m.farPx ?? 0, guns: m.guns ?? null, shape: m.shape ?? null, armed: m.armed === true } : null;
    // On their way to the GPU while the tracks are still being built, a slice a frame (`figures/residency.ts`).
    if (job.value) {
      const meshes = [job.value.full, job.value.coarse, job.value.far].filter((x, i, all): x is FigureMesh => !!x && all.indexOf(x) === i);
      makeResident(meshes);
      // Kept by last use within the figure budget, never while a tracks store draws with it (`TrackFigures` holds
      // its meshes); let go, the worker builds it again when a store asks for it next.
      modelLru.add(`kind:${kind}`, meshes.reduce((s, x) => s + meshBytes(x), 0), meshes, () => {
        if (kindJobs.get(kind) === job) kindJobs.delete(kind);
      });
    }
    job.failed = !!e.data.error;
    job.standIn = !!e.data.standIn;
    // Said where the unit models' line counts what could not be loaded (`figures/packModels.ts`).
    if (job.standIn) noteStandIn(kind, e.data.standIn!);
    job.done = true;
  }
  pump();
}

/** How many model workers there may be (`modelWorkerCount`, read when the first starts). */
let maxWorkers = 1;
/** As many as there may come to be (`modelWorkerCount`); a probe's count (`heat3d.modelWorkers`) is that from the start. */
let workerCeiling = 1;
/** The session's shared packs, sent to every worker that starts after them too. */
let sessionPacks: unknown[] = [];

/** One more model worker; null where it cannot start. */
function spawn(): Worker | null {
  let w: Worker;
  try {
    if (typeof Worker === 'undefined') return null;
    w = new Worker(new URL('../../figures/modelWorker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
  w.onmessage = answered;
  // A worker that cannot start: every kind asked of the workers is built here instead.
  w.onerror = () => {
    for (const job of kindJobs.values()) if (!job.done) Object.assign(job, { done: true, failed: true });
    for (const x of modelWorkers ?? []) x.terminate();
    modelWorkers = null;
    kindQueue.clear();
    onWorker.clear();
    busy.clear();
  };
  w.postMessage({ room: Math.floor(MODEL_WORKERS_DATA_ROOM / Math.max(1, workerCeiling)) });
  for (const msg of sessionPacks) w.postMessage(msg);
  modelWorkers ??= [];
  modelWorkers.push(w);
  return w;
}

/** An allocation refused anywhere on the page: half as many workers from now on, the idle ones past that let go. */
function fewerWorkers(): void {
  if (!modelWorkers || maxWorkers <= 1) return;
  maxWorkers = Math.max(1, Math.floor(maxWorkers / 2));
  kindTimes.shrunk++;
  for (let i = modelWorkers.length - 1; i >= 0 && modelWorkers.length > maxWorkers; i--) {
    const w = modelWorkers[i];
    if ((busy.get(w) ?? 0) > 0) continue;
    w.terminate();
    busy.delete(w);
    modelWorkers.splice(i, 1);
  }
}

/** The model workers, the first started on first use; null where none can start. */
function workers(): Worker[] | null {
  if (modelWorkers !== undefined) return modelWorkers;
  workerCeiling = modelWorkerCount();
  maxWorkers = askedWorkers() ? workerCeiling : 1;
  // Memory refused: fewer, and never as many again (the page's array wall is where it is).
  onMemoryRefused(() => {
    fewerWorkers();
    workerCeiling = Math.min(workerCeiling, maxWorkers);
  });
  if (!spawn()) {
    modelWorkers = null;
    return null;
  }
  // A session's shared packs: the kinds the worker had no model of, and those the packs draw otherwise, are asked again.
  followSessionPacks((msg) => {
    sessionPacks.push(msg);
    for (const w of modelWorkers ?? []) w.postMessage(msg);
    for (const [k, job] of kindJobs) if (job.done && (!job.value || job.standIn || msg.session.figures?.figures[k])) kindJobs.delete(k);
  });
  return modelWorkers ?? null;
}

/**
 * A kind's models from the workers (`figures/modelWorker.ts`), asked for once:
 * done when they are back. Null where there is no worker (tests, tools) or
 * work is not sliced - the caller builds them itself.
 */
function kindModels(kind: string): { done: boolean; value: KindModels | null; failed: boolean } | null {
  if (sliceBudget.ms === Infinity || syncBuild > 0) return null;
  const hit = kindJobs.get(kind);
  if (hit) {
    modelLru.touch(`kind:${kind}`);
    return hit;
  }
  if (!workers()) return null;
  const job = { done: false, value: null as KindModels | null, failed: false };
  kindJobs.set(kind, job);
  const now = performance.now();
  if (Number.isNaN(kindTimes.firstAsk)) kindTimes.firstAsk = now;
  askedAt.set(kind, now);
  // Asked in the order the store meets them, until `prioritiseLateKinds` says which the view wants.
  kindQueue.set(kind, -kindJobs.size);
  pump();
  return job;
}

/**
 * The kinds still to come, the ones the view needs first (2026-12-22): how many of a store's tracks of each are alive at
 * `t`, four times as much for one whose span lies in the view (`viewProj`, null: none). At most once a second.
 */
export function prioritiseLateKinds(s: GpuTrackStore, t: number, viewProj: ArrayLike<number> | null): void {
  if (!kindQueue.size) return;
  const now = performance.now();
  if (now - lastPriority < 1000) return;
  lastPriority = now;
  const l = lateKinds.get(s.dataset);
  const fr = (l?.figures ?? s.figures) as TrackFigures | undefined;
  if (!fr || !s.keyRow) return;
  const f32 = new Float32Array(s.trackData.buffer, s.trackData.byteOffset, s.trackData.length);
  const from = s.extraFrom ?? s.tracks;
  const want = new Map<string, number>();
  for (let i = 0; i < s.tracks; i++) {
    const o = i * TRACK_U32;
    const start = f32[o + 12];
    const alive = start <= t && start + f32[o + 13] * 65535 >= t;
    const extra = i >= from ? l?.extraKinds[i - from] : undefined;
    const kind = extra === undefined || extra === null ? fr.kindAt(kindRow(s, i)) : extra;
    if (!kind || !kindQueue.has(kind)) continue;
    let w = alive ? 1 : 0.01;
    if (alive && viewProj && inView(viewProj, f32[o + 8], f32[o + 9], f32[o + 10])) w *= 4;
    want.set(kind, (want.get(kind) ?? 0) + w);
  }
  // The other things they are at times, by whether they are it now.
  for (let n = 0; s.looks && n < s.looks.row.length; n++) {
    const kind = fr.kindAt(s.looks.row[n]);
    if (kind && kindQueue.has(kind)) want.set(kind, (want.get(kind) ?? 0) + (lookAt(s.trackData, f32, s.tracks, s.looks.track[n], t) === s.looks.words[n] ? 1 : 0.01));
  }
  // The rest keep the order they were asked in, behind every one the view wants.
  for (const [k, p] of kindQueue) kindQueue.set(k, want.get(k) ?? Math.min(0, p));
}
let lastPriority = -Infinity;

/** Whether a point is in front of the camera and inside the view, with a margin (column-major `viewProj`). */
function inView(m: ArrayLike<number>, x: number, y: number, z: number): boolean {
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  if (w <= 0) return false;
  const cx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
  const cy = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
  return Math.abs(cx) <= 1.5 && Math.abs(cy) <= 1.5;
}

/** Whether a kind is drawn as the stand-in of a game model that could not be had (its hit marks lie on no surface of it). */
export function kindIsStandIn(kind: string): boolean {
  return kindJobs.get(kind)?.standIn === true;
}

/** How many kinds were asked of the model worker, how many are back, and how many came back with meshes (for probes). */
export function kindModelsState(): { asked: number; back: number; meshes: number; standIns: number; workers: number; maxWorkers: number; ceiling: number; shrunk: number; queued: number; waitingAnswers: number; takeMs: number; takeMaxMs: number; firstAskMs: number; lastBackMs: number; fetchMs: number; buildMs: number; waitMs: number; maxWaitMs: number } {
  let back = 0;
  let meshes = 0;
  let standIns = 0;
  for (const job of kindJobs.values()) {
    if (job.done) back++;
    if (job.value) meshes++;
    if (job.standIn) standIns++;
  }
  const n = Math.max(1, kindTimes.answers);
  const r = (v: number) => Math.round(v);
  return {
    asked: kindJobs.size,
    back,
    meshes,
    standIns,
    workers: modelWorkers?.length ?? 0,
    maxWorkers,
    ceiling: workerCeiling,
    shrunk: kindTimes.shrunk,
    queued: kindQueue.size,
    waitingAnswers: answers.length,
    takeMs: r(kindTimes.takeMs),
    takeMaxMs: Math.round(kindTimes.takeMaxMs * 10) / 10,
    firstAskMs: r(kindTimes.firstAsk),
    lastBackMs: r(kindTimes.lastBack),
    fetchMs: r(kindTimes.fetchMs / n),
    buildMs: r(kindTimes.buildMs / n),
    waitMs: r(kindTimes.waitMs / n),
    maxWaitMs: r(kindTimes.maxWaitMs),
  };
}

export class TrackFigures {
  readonly meshes: FigureMesh[] = [...DARTS, teamRingMesh(1), teamRingMesh(2)];
  /** Per mesh, the tracks that may draw with it (the rings' room is the people's, `gpuLayout.ts` `trackRuns`). */
  readonly meshTracks = new Uint32Array(0x10000);
  private readonly meshIndex = new Map<FigureMesh, number>(this.meshes.map((m, i) => [m, i]));
  private readonly kindMeshes = new Map<string, { full: number; coarse: number; far: number; longest: number; air: boolean; farPx: number; guns: GunTable | null; shape: Shape | null; armed: boolean } | null>();
  private readonly fr = new FigureReplay();
  private readonly knows: boolean;
  /** Kinds given up waiting for (`patienceMs`): their tracks are symbols until the store is built again with them. */
  readonly late = new Set<string>();
  private waitedSince = NaN;

  /** `patienceMs`: how long `prepare` waits for the model worker, all kinds together. */
  constructor(private readonly d: Dataset, private readonly patienceMs = Infinity) {
    this.knows = this.fr.knowsTypes(d);
    // The meshes this store's tracks draw with stay in the figure budget for as long as it lives.
    registerMeshHolder(this);
  }

  holdsMesh(m: FigureMesh): boolean {
    return this.meshIndex.has(m);
  }

  private meshFor(m: FigureMesh): number {
    let i = this.meshIndex.get(m);
    if (i === undefined) {
      i = this.meshes.length;
      this.meshes.push(m);
      this.meshIndex.set(m, i);
    }
    return i;
  }

  /** Asks the model worker for a kind's models now, so they are built while other work goes on. */
  request(kind: string | null): void {
    if (kind) kindModels(kind);
  }

  /** Forgets which tracks draw with which mesh, so the tracks can be placed again (a recolour); the meshes stay. */
  unplace(): void {
    this.meshTracks.fill(0);
  }

  /** The figure kind for a dataset row (null: a dart). */
  kindAt(row: number): string | null {
    const k = this.fr.kindOf(this.d, row) ?? (this.knows ? null : this.fr.soldierKind(this.d, row));
    // A pack's person with the item they hold most (`heldItems.ts`): one figure a track.
    return k && row >= 0 ? this.fr.heldKind(this.d, row, k) : k;
  }

  /** How a track's rows are told apart for what they are drawn as (`looks.ts`); null: a track is one thing. */
  lookRows(): LookRows | null {
    const same = this.fr.sameNamed(this.d);
    return same && { same, kind: (r) => this.kindAt(r), person: (k) => CATALOG[k.replace(/@.*$/, '')]?.domain === 'person' || CATALOG[k]?.domain === 'person' };
  }

  /** The arm codes a row with empty hands marked (`heldItems.ts`), where the data says what each person holds. */
  heldCodes(): Uint8Array | null {
    return this.fr.heldItems(this.d)?.codes ?? null;
  }

  /**
   * Slots 2 to 6 of the track at u32 offset `o8`, for person `p` drawn from
   * dataset row `row`. `colour` overrides the team colour (rgb 0..1); `weapon`
   * marks a weapon its figure does not say is one.
   */
  /**
   * A kind's models built ahead of `place`, a piece a step: the template, its
   * full, coarse and far meshes - each up to tens of milliseconds for a ship,
   * each a slice's step of its own (`data/slices.ts` FRESH).
   */
  *prepare(kind: string | null): SliceJob<void> {
    if (!kind || this.kindMeshes.has(kind)) return;
    // From the model worker where there is one: this thread only waits.
    const job = kindModels(kind);
    if (job) {
      while (!job.done) {
        const now = performance.now();
        if (Number.isNaN(this.waitedSince)) this.waitedSince = now;
        if (now - this.waitedSince >= this.patienceMs) {
          this.late.add(kind);
          return;
        }
        yield WAIT;
      }
      if (!job.failed) {
        const v = job.value;
        if (!v) this.kindMeshes.set(kind, null);
        else {
          const full = this.meshFor(v.full);
          const coarse = v.coarse ? this.meshFor(v.coarse) : full;
          this.kindMeshes.set(kind, { full, coarse, far: v.far ? this.meshFor(v.far) : coarse, longest: v.longest, air: v.air, farPx: v.farPx, guns: v.guns, shape: v.shape, armed: v.armed });
        }
        return;
      }
    }
    yield FRESH;
    const t = this.fr.templateOf(kind);
    if (!t) {
      this.kindMeshes.set(kind, null);
      return;
    }
    yield FRESH;
    const full = this.meshFor(meshOf(t));
    yield FRESH;
    const c = t.coarse?.();
    yield FRESH;
    const coarse = c ? this.meshFor(meshOf(c)) : full;
    yield FRESH;
    const fa = t.far?.();
    yield FRESH;
    const far = fa ? this.meshFor(meshOf(fa)) : coarse;
    this.kindMeshes.set(kind, { full, coarse, far, longest: Math.max(t.max[0] - t.min[0], t.max[1] - t.min[1], t.max[2] - t.min[2], 0.1), air: t.anchor === 'centre', farPx: t.farFromPx ?? 0, guns: gunTable(t), shape: t.rig ? null : shapeOf(t), armed: t.rig?.armed === true });
  }

  /** A kind given up waiting for before, its models here now: `prepare` takes them, `place` draws with them. */
  retry(kind: string): void {
    this.late.delete(kind);
  }

  /** Track `o8` / 16 is about to be placed again: what it counted for before no longer does. */
  recount(trackData: Uint32Array, o8: number): void {
    const full = trackData[o8 + 3];
    if (full) for (const m of new Set([full & 0xffff, full >>> 16, trackData[o8 + 6] & 0xffff])) this.meshTracks[m]--;
    this.meshTracks[dartIndex((trackData[o8 + 15] >>> 16) & 15)]--;
  }

  /** Where people sit in a kind placed or prepared before, null for a person and while it is not here. */
  shapeOf(kind: string | null): { shape: Shape; cls: string } | null {
    const shape = kind ? this.kindMeshes.get(kind)?.shape : null;
    return shape ? { shape, cls: `${CATALOG[kind!]?.cls ?? ''} ${kind}` } : null;
  }

  /** Whether a person's figure can let go of its weapon. */
  letsGo(kind: string | null): boolean {
    return !!kind && this.kindMeshes.get(kind)?.armed !== true;
  }

  /** The guns of a kind placed or prepared before (`GunTable`), null where its turrets name none. */
  gunsOf(kind: string | null): GunTable | null {
    return (kind && this.kindMeshes.get(kind)?.guns) || null;
  }

  /** `only`: the kind to draw, whatever the row's is (a bomb, on its dropper's row). */
  place(trackData: Uint32Array, f32: Float32Array, o8: number, p: number, row: number, attitude: boolean, colour?: [number, number, number] | null, weapon = false, only: string | null = null): void {
    const d = this.d;
    let kind = only ?? (row >= 0 ? this.kindAt(row) : null);
    let km = kind ? this.kindMeshes.get(kind) : undefined;
    // Not here yet: a symbol, never built on this thread meanwhile.
    if (kind && km === undefined && this.late.has(kind)) km = null;
    if (kind && km === undefined) {
      const t = this.fr.templateOf(kind);
      if (t) {
        const full = this.meshFor(meshOf(t));
        const c = t.coarse?.();
        const coarse = c ? this.meshFor(meshOf(c)) : full;
        const fa = t.far?.();
        const far = fa ? this.meshFor(meshOf(fa)) : coarse;
        km = { full, coarse, far, longest: Math.max(t.max[0] - t.min[0], t.max[1] - t.min[1], t.max[2] - t.min[2], 0.1), air: t.anchor === 'centre', farPx: t.farFromPx ?? 0, guns: gunTable(t), shape: t.rig ? null : shapeOf(t), armed: t.rig?.armed === true };
      } else km = null;
      this.kindMeshes.set(kind, km);
    }
    // One still to come is what it is all the same: an aircraft's stand-in, its landing gear, its side.
    if (!km && !(kind && this.late.has(kind))) kind = null;
    const persons = Math.max(1, d.personLabels.length);
    const team = d.personTeam ? d.personTeam[p] : 0;
    const [cr, cg, cb] = colour ?? unitColor(d, p, persons);
    trackData[o8 + 2] = rgba8(cr, cg, cb);
    trackData[o8 + 3] = km ? (km.full | (km.coarse << 16)) >>> 0 : 0;
    f32[o8 + 4] = km ? km.longest : 1;
    // The upper halves of slots 5 and 6 are the dead span's (`setDeadSpan`), kept.
    // Bits 8-15: below which length the far build is drawn, where the figure's coarse build is heavy (`farPxOf`).
    trackData[o8 + 5] = ((trackData[o8 + 5] & 0xffff0000) | (km && km.air ? FLAG_AIR : 0) | (attitude ? FLAG_ATTITUDE : 0) | (weapon || isWeaponKind(kind) ? FLAG_WEAPON : 0) | (Math.min(255, Math.round(km?.farPx ?? 0)) << FAR_PX_SHIFT)) >>> 0;
    trackData[o8 + 6] = ((trackData[o8 + 6] & 0xffff0000) | (km ? km.far : 0)) >>> 0;
    // What it is far off: its domain, symbol class and team (`symbolClass.ts`).
    const uc = classify(kind, row >= 0 && !only ? this.fr.typeText(d, row) : '');
    trackData[o8 + 15] = packWord(uc, d.personTeam ? team : null);
    // Decoys and shells go with the weapons: hidden with them, streaked like them.
    if (isWeaponDomain(uc.domain) || (isEffectDomain(uc.domain) && uc.domain !== Domain.Misc)) trackData[o8 + 5] |= FLAG_WEAPON;
    if (noseOnFlight(uc.domain)) trackData[o8 + 5] |= FLAG_NOSE;
    if (km) for (const m of new Set([km.full, km.coarse, km.far])) this.meshTracks[m]++;
    this.meshTracks[dartIndex(uc.domain)]++;
  }
}

export interface BuildOptions {
  /** Most keys the GPU can hold (its largest buffer over 8 bytes). */
  maxKeys: number;
}

const cache = new WeakMap<Dataset, GpuTrackStore>();
const registered = new WeakSet<Dataset>();

/** Tracks built elsewhere (the lean overlay's loader) for a dataset that only stands for them. */
export function registerGpuTrackStore(d: Dataset, s: GpuTrackStore): void {
  cache.set(d, s);
  registered.add(d);
}

/** The tracks registered for `d`, which is drawn from them whatever its size; null for any other dataset. */
export function registeredGpuTrackStore(d: Dataset | null): GpuTrackStore | null {
  return d && registered.has(d) ? (cache.get(d) ?? null) : null;
}

/** Whether `b` differs from `a` only in its tracks' table (colours, say): the keys, meshes and markers are the same. */
export function sameKeys(a: GpuTrackStore, b: GpuTrackStore): boolean {
  return a.keysA === b.keysA && a.keysB === b.keysB && a.tracks === b.tracks && a.markers?.data === b.markers?.data && a.meshes.length === b.meshes.length && a.meshes.every((m, i) => m === b.meshes[i]);
}

/** The dataset row for key `key` of track `track`. */
export function rowOfKey(s: GpuTrackStore, track: number, key: number): number {
  return s.keyRow ? s.keyRow[key] : (s.trackRow?.[track] ?? -1);
}

/** Whether a figure kind is a weapon in flight (a missile, rocket or bomb). */
export function isWeaponKind(kind: string | null): boolean {
  return !!kind && CATALOG[kind.replace(/@.*$/, '')]?.domain === 'missile';
}

/** A job that may place figures run to its end here and now: models it lacks are built on this thread, never waited for. */
export function wholeHere<T>(g: SliceJob<T>): T {
  syncBuild++;
  try {
    for (;;) {
      const r = g.next();
      if (r.done) return r.value;
    }
  } finally {
    syncBuild--;
  }
}

export function gpuTrackStore(d: Dataset, o: BuildOptions): GpuTrackStore | null {
  const hit = cache.get(d);
  if (hit) return hit;
  // Whole, here and now: no waiting on the model worker.
  syncBuild++;
  let s: GpuTrackStore | null;
  try {
    const g = buildSteps(d, o);
    let r = g.next();
    while (!r.done) r = g.next();
    s = r.value;
  } finally {
    syncBuild--;
  }
  if (s) cache.set(d, s);
  return s;
}

const slicedCache = new WeakMap<Dataset, GpuTrackStore | null>();
const slicedJobs = new WeakMap<Dataset, SliceJob<GpuTrackStore | null>>();
/** What a dataset's store was built against: which packs were there and which models were chosen (`figuresStamp`). */
const builtFor = new WeakMap<Dataset, string>();
/** The stores built anew for other packs or models, while the ones before are still drawn. */
const againCache = new WeakMap<Dataset, GpuTrackStore | null>();
const againJobs = new WeakMap<Dataset, SliceJob<GpuTrackStore | null>>();

/**
 * How long a store waits for its figures' models, ms. A DCS mission of 4,449 units names 108 kinds and more; their
 * models took the worker 80 s, and until the last was here no unit was drawn at all (2026-12-21). After this the
 * units show as symbols where their model is not here, and the store is built again as the models come.
 */
export const MODEL_PATIENCE_MS = 1500;
/** Models that came late are put in at most this often while some are still to come. */
const LATE_EVERY_MS = 2000;
/** What a dataset's store was built without. */
interface Late {
  kinds: Set<string>;
  /** When models were last put in. */
  at: number;
  figures: TrackFigures;
  /** Per track from `extraFrom` on, the kind it was dropped as (a wingman: undefined, its row's). */
  extraKinds: (string | null | undefined)[];
  /** What a model decides besides its own track - the room between a squadron's planes, a gun's muzzle - waits for all of them. */
  rebuild: boolean;
  /** The last filling found no memory: the next waits its turn. */
  short?: boolean;
}
const lateKinds = new WeakMap<Dataset, Late>();
const fillCache = new WeakMap<Dataset, GpuTrackStore | null>();
const fillJobs = new WeakMap<Dataset, SliceJob<GpuTrackStore | null>>();

/** What a store built without some models is due: those that came put in, the whole anew, or nothing. */
function lateDue(d: Dataset): 'fill' | 'build' | null {
  const l = lateKinds.get(d);
  if (!l) return null;
  if (!l.kinds.size) return l.rebuild ? 'build' : null;
  // One let go meanwhile is asked for again by the filling.
  let here = 0;
  for (const k of l.kinds) if (kindJobs.get(k)?.done !== false) here++;
  return (here === l.kinds.size && !l.short) || (here > 0 && performance.now() - l.at > LATE_EVERY_MS) ? 'fill' : null;
}

/**
 * The models that came put into the store there is: its keys, attitudes and events as they are, only the table of its
 * tracks anew. Built whole again for them, 43 War Thunder battles (18 million rows, 4,293 units) took 40 s a time and
 * their planes stayed stand-ins for minutes (2026-12-21).
 */
function* fillSteps(d: Dataset, was: GpuTrackStore): SliceJob<GpuTrackStore | null> {
  const l = lateKinds.get(d)!;
  const { figures } = l;
  l.at = performance.now();
  let table: Uint32Array;
  try {
    table = was.trackData.slice();
  } catch {
    // No memory left for a second table: tried again later (`LATE_EVERY_MS`), the store that is there drawn on.
    l.short = true;
    return was;
  }
  l.short = false;
  const came = new Set<string>();
  for (const k of [...l.kinds]) {
    if (kindJobs.get(k)?.done === false) continue;
    figures.retry(k);
    yield* figures.prepare(k);
    if (figures.late.has(k)) continue;
    came.add(k);
    l.kinds.delete(k);
  }
  if (!came.size) return was;
  const f32 = new Float32Array(table.buffer);
  const from = was.extraFrom ?? was.tracks;
  for (let i = 0; i < was.tracks; i++) {
    if ((i & 255) === 255) yield;
    const o8 = i * TRACK_U32;
    const row = kindRow(was, i);
    const only = i < from ? undefined : l.extraKinds[i - from];
    const kind = only === undefined ? figures.kindAt(row) : only;
    if (!kind || !came.has(kind)) continue;
    const keep = table[o8 + 5] & (FLAG_GAPS | FLAG_AIM | FLAG_GUNS | FLAG_PERSON);
    const more = table[o8 + 2] >>> 24;
    figures.recount(table, o8);
    if (only === undefined) figures.place(table, f32, o8, was.personOf[i], row, !!d.yaw);
    else figures.place(table, f32, o8, was.personOf[i], row, true, null, true, only);
    if (more !== 255) markMore(table, o8);
    table[o8 + 5] |= keep | (only === undefined ? 0 : FLAG_AIR);
    // Its keys' words say what its kind promised, a person's or a turret's; where the model is the other, all of it anew.
    const m = table[o8 + 3];
    if (m && i < from && !!figures.meshes[m & 0xffff].person !== !!(keep & FLAG_PERSON)) {
      table[o8 + 5] &= ~FLAG_PERSON;
      l.rebuild = true;
    }
    if (i >= from) {
      if (only === undefined) l.rebuild = true;
    } else if (was.guns?.[1 + i] && figures.gunsOf(kind)) {
      table[o8 + 5] |= FLAG_GUNS;
      l.rebuild = true;
    }
  }
  for (let c = 0; was.looks && c < was.looks.row.length; c++) {
    if ((c & 255) === 255) yield;
    const kind = figures.kindAt(was.looks.row[c]);
    if (!kind || !came.has(kind)) continue;
    const o8 = was.looks.words[c];
    const keep = table[o8 + 5] & (FLAG_GAPS | FLAG_AIM | FLAG_GUNS);
    figures.recount(table, o8);
    figures.place(table, f32, o8, was.personOf[was.looks.track[c]], was.looks.row[c], !!d.yaw);
    table[o8 + 5] |= keep;
    if (was.guns?.[1 + was.looks.track[c]] && figures.gunsOf(kind)) {
      table[o8 + 5] |= FLAG_GUNS;
      l.rebuild = true;
    }
  }
  const n = figures.meshes.length;
  if (!l.kinds.size && !l.rebuild) lateKinds.delete(d);
  const filled = { ...was, trackData: table, meshes: figures.meshes.slice(0, n), meshTracks: figures.meshTracks.slice(0, n), figures };
  // The vehicles that came have seats now.
  yield* seatsOfRides(filled, figures);
  return filled;
}

/** Changes when a unit may be drawn as another figure: the packs' index came, or another model was chosen. */
function figuresStamp(): string {
  return `${modelChoiceStamp()}|${modelPackIndexStamp()}`;
}

/**
 * `gpuTrackStore` worked out a slice a frame (`data/slices.ts`): the store
 * (or null: none for this data) once built, `undefined` while it is being
 * built - a recording of thousands of units takes half a second, and no
 * frame may wait for it.
 *
 * Built before the model packs' index was here, its units are the built-in
 * figures: once the packs come (or another model is chosen) it is built anew
 * the same way, and the one before is drawn until then. The same where the
 * models took longer than `MODEL_PATIENCE_MS`: symbols first, then figures (`fillSteps`).
 */
export function gpuTrackStoreSliced(d: Dataset, o: BuildOptions, after?: (s: GpuTrackStore) => SliceJob<void>): GpuTrackStore | null | undefined {
  const build = function* (): SliceJob<GpuTrackStore | null> {
    builtFor.set(d, figuresStamp());
    const s = yield* buildSteps(d, o);
    // What the first frames would work out on it (`after`): done in the same slices.
    if (s && after) yield* after(s);
    return s;
  };
  const hit = cache.get(d);
  if (hit) {
    const was = builtFor.get(d);
    // Tracks another loader registered, or built whole, are what they are.
    if (registered.has(d) || was === undefined) return hit;
    if (was === figuresStamp() && !againJobs.has(d)) {
      const due = fillJobs.has(d) ? 'fill' : lateDue(d);
      if (!due) return hit;
      if (due === 'fill') {
        const filled = sliced(fillCache, fillJobs, d, function* () {
          const s = yield* fillSteps(d, hit);
          if (s && s !== hit && after) yield* after(s);
          return s;
        });
        if (filled === undefined) return hit;
        fillCache.delete(d);
        if (filled) cache.set(d, filled);
        return filled ?? hit;
      }
      // Tried once: were there no room for a second set of keys, the figures shown stay.
      lateKinds.get(d)!.rebuild = false;
    }
    fillJobs.delete(d);
    const next = sliced(againCache, againJobs, d, build);
    if (next === undefined) return hit;
    againCache.delete(d);
    if (next) cache.set(d, next);
    return next ?? hit;
  }
  const s = sliced(slicedCache, slicedJobs, d, build);
  if (s) cache.set(d, s);
  return s;
}

function* buildSteps(d: Dataset, o: BuildOptions): SliceJob<GpuTrackStore | null> {
  const t0 = performance.now();
  const { time, personId, px, py, pz, count } = d;
  if (!time || !personId) return null;
  const persons = Math.max(1, d.personLabels.length);
  const units = unitsPerMetreOf(d);
  const { own, ids } = positionRows(d);

  // Rows per person, in time order (the rows are), own positions only.
  const start = new Int32Array(persons + 1);
  for (let r = 0; r < count; r++) {
    if ((r & 0xffff) === 0) yield;
    if ((!own || own[ids!(r)]) && Number.isFinite(px[r])) start[personId[r] + 1]++;
  }
  for (let p = 0; p < persons; p++) start[p + 1] += start[p];
  const rows = new Int32Array(start[persons]);
  const fill = start.slice(0, persons);
  for (let r = 0; r < count; r++) {
    if ((r & 0xffff) === 0) yield;
    if ((!own || own[ids!(r)]) && Number.isFinite(px[r])) rows[fill[personId[r]]++] = r;
  }
  const samples = rows.length;
  yield;

  /** Marks the rows kept as keys at a tolerance (0: all but doubled times); returns how many. */
  const held = yield* heldSamples(rows, start, persons, px, py, pz, time, units);
  yield;
  const keep = new Uint8Array(samples);
  const choose = function* (tol: number): Generator<void, number, void> {
    let n = 0;
    const tolU = tol * units;
    let since = 0;
    for (let p = 0; p < persons; p++) {
      const a = start[p];
      since += start[p + 1] - a;
      if (since > 0x8000) {
        since = 0;
        yield;
      }
      const b = start[p + 1];
      let last = -1;
      let vx = 0, vy = 0, vz = 0;
      for (let k = a; k < b; k++) {
        const r = rows[k];
        keep[k] = 0;
        if (held[k]) continue;
        if (last >= 0 && time[r] - time[rows[last]] < 1e-3) continue;
        if (last >= 0 && tol > 0 && k !== b - 1) {
          const lr = rows[last];
          const dt = time[r] - time[lr];
          if (dt < MAX_GAP) {
            const ex = px[r] - (px[lr] + vx * dt);
            const ey = py[r] - (py[lr] + vy * dt);
            const ez = pz[r] - (pz[lr] + vz * dt);
            if (ex * ex + ey * ey + ez * ez <= tolU * tolU) continue;
          }
        }
        keep[k] = 1;
        n++;
        // The velocity at this key, from its raw neighbours: what the next samples are tested against.
        const r0 = rows[Math.max(a, k - 1)];
        const r1 = rows[Math.min(b - 1, k + 1)];
        const h = time[r1] - time[r0];
        if (h > 1e-6) {
          vx = (px[r1] - px[r0]) / h;
          vy = (py[r1] - py[r0]) / h;
          vz = (pz[r1] - pz[r0]) / h;
        } else vx = vy = vz = 0;
        last = k;
      }
    }
    return n;
  };
  let tolerance = 0;
  let keys = yield* choose(0);
  for (const tol of TOLERANCES) {
    if (keys <= o.maxKeys) break;
    tolerance = tol;
    keys = yield* choose(tol);
  }
  if (keys > o.maxKeys) return null;

  // What each track is drawn as: the catalogue's name index first, a slice at a time (built whole on first asking,
  // it held a frame 20 ms).
  yield* matchIndexSteps();
  // With figures on screen already (other packs came, another model was chosen) it waits for all of them: no figure
  // goes back to a symbol.
  const figures = new TrackFigures(d, cache.has(d) && !lateKinds.has(d) ? Infinity : MODEL_PATIENCE_MS);
  // Every kind asked of the model worker at once, so it builds them while the keys are worked out.
  for (let p = 0; p < persons; p++) {
    if ((p & 255) === 255) yield;
    const a = start[p];
    if (a < start[p + 1]) {
      const kind = figures.kindAt(rows[a]);
      if (kind) kindModels(kind);
    }
  }
  const rollCol = d.attrs.find((a) => a.kind !== 'category' && /^roll$/i.test(a.name.trim()));
  const roll = rollCol ? rowReader(rollCol) : null;

  // What is drawn besides (`extras.ts`): the room its tracks and keys need.
  // Every event row on the page (all rows, or the overlay's copy by the keys): what is drawn besides can be worked out.
  const whole = eventsOnPage(d);
  // A reader that waits for its columns is only asked for them where frames go on meanwhile.
  const wanted = whole ? [...MOUNT_COLUMNS, ...(hasEvents(d) ? EVENT_COLUMNS : []), ...POSTURE_COLUMNS] : [...POSTURE_COLUMNS];
  if (syncBuild === 0 && sliceBudget.ms !== Infinity) while (columnsPending(wanted)) yield WAIT;
  const placeAt: PlaceAt = (p, t, out) => {
    const a = start[p];
    const b = start[p + 1];
    if (a >= b || t < time[rows[a]] || t > time[rows[b - 1]] + 5) return false;
    let lo = a;
    let hi = b;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (time[rows[mid]] <= t) lo = mid;
      else hi = mid;
    }
    const r0 = rows[lo];
    const r1 = rows[Math.min(b - 1, lo + 1)];
    const s = time[r1] > time[r0] ? Math.min(1, Math.max(0, (t - time[r0]) / (time[r1] - time[r0]))) : 0;
    out[0] = px[r0] + (px[r1] - px[r0]) * s;
    out[1] = py[r0] + (py[r1] - py[r0]) * s;
    out[2] = pz[r0] + (pz[r1] - pz[r0]) * s;
    return true;
  };
  let drops: DropPath[] = whole ? yield* dropPaths(d, units, placeAt, (p) => (start[p + 1] > start[p] ? py[rows[(start[p] + start[p + 1]) >> 1]] : NaN)) : [];
  let wings = new Map<number, Float64Array>();
  let extraTracks = drops.length;
  let extraKeys = drops.length * DROP_KEYS;
  let extraChunks = drops.length;
  if (whole)
    for (let p = 0; p < persons; p++) {
      const w = start[p + 1] > start[p] ? wingmenOf(d, p) : null;
      if (!w) continue;
      wings.set(p, w);
      const n = start[p + 1] - start[p];
      extraTracks += w.length;
      extraKeys += w.length * n;
      extraChunks += w.length * Math.ceil(n / CHUNK_KEYS);
    }
  // No room for them beside every unit's own keys: the units alone.
  if (keys + extraKeys > o.maxKeys) {
    drops = [];
    wings = new Map();
    extraTracks = extraKeys = extraChunks = 0;
  }

  const ownChunks = yield* chunkCountSteps(start, keep, persons);
  const chunkCount = ownChunks + extraChunks;
  const trackData = new Uint32Array((persons + extraTracks) * TRACK_U32);
  const f32 = new Float32Array(trackData.buffer);
  const chunkData = new Uint32Array(chunkCount * CHUNK_U32);
  const chunkF = new Float32Array(chunkData.buffer);
  const kept = new Int32Array(samples);
  let keptTime = new Float64Array(256);
  const gapMark = new Uint8Array(samples);
  let chunkAt = 0;
  const keysA = new Uint32Array((keys + extraKeys) * KEY_U32);
  const keysB = new Uint32Array(keys + extraKeys);
  const keyRow = new Int32Array(keys + extraKeys);
  const personOf = new Int32Array(persons + extraTracks);
  const trackOf = new Int32Array(persons).fill(-1);
  const ends = endsOf(d);
  yield;
  const deaths = deathsOf(d);
  yield;
  const q: [number, number, number, number] = [0, 0, 0, 1];
  let tracks = 0;
  let key = 0;
  const rowsOfLooks = figures.lookRows();
  const looks = rowsOfLooks && new LooksBuilder(rowsOfLooks);
  let meshesBefore = figures.meshes.length;
  let since = 0;
  for (let p = 0; p < persons; p++) {
    const a = start[p];
    const b = start[p + 1];
    if (a >= b) continue;
    if (d.personShared && d.personShared[p]) continue;
    // Effect rows under a name of their own (an explosion, a reload): no unit, no figure or box (`despawn.ts` unit).
    if (ends.unit[p] === 0) continue;
    // A slice's end now and then; and after a figure, which may have built its model (`TrackFigures.place`).
    since += b - a;
    if (since > 0x4000 || figures.meshes.length !== meshesBefore) {
      since = 0;
      meshesBefore = figures.meshes.length;
      yield;
    }
    const first = key;
    // The span of the kept keys: where the 16-bit steps are counted from, and how big one is.
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity, t0k = Infinity, t1k = -Infinity;
    for (let k = a; k < b; k++) {
      if (!keep[k]) continue;
      const r = rows[k];
      x0 = Math.min(x0, px[r]);
      x1 = Math.max(x1, px[r]);
      y0 = Math.min(y0, py[r]);
      y1 = Math.max(y1, py[r]);
      z0 = Math.min(z0, pz[r]);
      z1 = Math.max(z1, pz[r]);
      t0k = Math.min(t0k, time[r]);
      t1k = Math.max(t1k, time[r]);
    }
    if (!(t1k >= t0k)) continue;
    const step = Math.max(x1 - x0, y1 - y0, z1 - z0, 1e-6) / STEPS;
    const tStep = Math.max(t1k - t0k, 1e-6) / STEPS;
    let m = 0;
    for (let k = a; k < b; k++) if (keep[k]) kept[m++] = rows[k];
    // Each key's time evened out where the recording stamped it late or early, as the motion model's (`data/retime.ts`).
    if (keptTime.length < m) keptTime = new Float64Array(Math.max(m, keptTime.length * 2));
    yield* retimeSteps(kept, m, time, px, py, pz, units, keptTime);
    t0k = keptTime[0];
    t1k = keptTime[m - 1];
    const firstChunk = chunkAt;
    let lastQt = -1;
    for (let n = 0; n < m; n++) {
      const r = kept[n];
      if (n % CHUNK_KEYS === 0) {
        chunkSpan(px, py, pz, keptTime, kept, n, Math.min(m, n + CHUNK_KEYS), chunkF, chunkAt);
        chunkAt += CHUNK_U32;
        lastQt = -1;
      }
      const c = chunkAt - CHUNK_U32;
      const st = chunkF[c + 3];
      // A step apart at least, so no two keys share a time (the samples are 1 ms apart at least).
      const qt = Math.min(STEPS, Math.max(lastQt + 1, q16(keptTime[n], chunkF[c + 4], chunkF[c + 5])));
      lastQt = qt;
      const o2 = key * KEY_U32;
      keysA[o2] = (q16(px[r], chunkF[c], st) | (q16(py[r], chunkF[c + 1], st) << 16)) >>> 0;
      keysA[o2 + 1] = (q16(pz[r], chunkF[c + 2], st) | (qt << 16)) >>> 0;
      keyRow[key] = r;
      if (d.yaw) {
        const rl = roll ? (roll(r) * Math.PI) / 180 : 0;
        quatOfFrame(poseFrame({ x: 0, y: 0, z: 0, yaw: Math.PI - d.yaw[r], pitch: d.pitch ? d.pitch[r] || 0 : 0, roll: Number.isFinite(rl) ? rl : 0 }), q);
        // w kept 0 or more, its byte's top bit free for `GAP_BIT`; the shader's slerp takes the short arc either way.
        if (q[3] < 0) for (let i = 0; i < 4; i++) q[i] = -q[i];
        keysB[key] = packQuat(q);
      }
      key++;
    }
    if (key === first) continue;
    // Gaps in its samples (all of them, as the motion model finds them): a bit on the key before each.
    let gaps = markGaps(rows, a, b, time, px, py, pz, units, gapMark);
    if (gaps) {
      gaps = 0;
      for (let k = a, cur = -1, n = 0; k < b; k++) {
        if (keep[k]) cur = n++;
        if (gapMark[k] && cur >= 0 && cur < m - 1 && !(keysB[first + cur] & GAP_BIT)) {
          keysB[first + cur] = (keysB[first + cur] | GAP_BIT) >>> 0;
          gaps++;
        }
      }
    }
    // The figure, from the track's first own row; one that is a person at times by a row that says so (`looks.ts`).
    const own = looks ? yield* looks.add(tracks, first, key, keyRow) : -1;
    const kindOfTrack = own >= 0 ? own : rows[a];
    const o8 = tracks * TRACK_U32;
    trackData[o8] = first;
    trackData[o8 + 1] = key - first;
    trackData[o8 + 7] = firstChunk + 1;
    yield* figures.prepare(figures.kindAt(kindOfTrack));
    figures.place(trackData, f32, o8, p, kindOfTrack, !!d.yaw);
    if (gaps) trackData[o8 + 5] |= FLAG_GAPS;
    f32[o8 + 8] = x0;
    f32[o8 + 9] = y0;
    f32[o8 + 10] = z0;
    f32[o8 + 11] = step;
    f32[o8 + 12] = t0k;
    f32[o8 + 13] = tStep;
    // How long it is held past its last key, plus one (0: the viewer's lifetime alone; HOLD_ON: until the recording ends).
    const hold = holdAfterKeys(ends, p, t1k);
    f32[o8 + 14] = hold === Infinity ? HOLD_ON : hold + 1;
    // When it is a wreck: its last dead span, across its keys.
    const span = deaths.any ? lastDeadSpan(deaths, p) : null;
    if (span) setDeadSpan(trackData, o8, packDeadSpan(span[0], span[1], t0k, t1k));
    personOf[tracks] = p;
    trackOf[p] = tracks;
    tracks++;
  }
  // The wingmen and the drops, tracks of their own after the persons' (`extras.ts`).
  const extraFrom = tracks;
  const extraGroup = new Uint8Array(extraTracks);
  const extraKinds: (string | null | undefined)[] = [];
  /** Track `tracks` from `n` keys in `buf` (x, y, z, t each); its attitudes and rows are in `keysB` and `keyRow` already. */
  const addTrack = (buf: Float64Array, n: number, p: number, group: number): number => {
    const o8 = tracks * TRACK_U32;
    trackData[o8] = key;
    trackData[o8 + 1] = n;
    trackData[o8 + 7] = chunkAt + 1;
    let lo = [Infinity, Infinity, Infinity];
    let hi = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < n; k++) for (let j = 0; j < 3; j++) {
      lo[j] = Math.min(lo[j], buf[k * 4 + j]);
      hi[j] = Math.max(hi[j], buf[k * 4 + j]);
    }
    for (let k = 0; k < n; k += CHUNK_KEYS) {
      encodeChunk(buf.subarray(k * 4), Math.min(CHUNK_KEYS, n - k), keysA, key + k, chunkF, chunkAt);
      chunkAt += CHUNK_U32;
    }
    f32.set(lo, o8 + 8);
    f32[o8 + 11] = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1e-6) / STEPS;
    f32[o8 + 12] = buf[3];
    f32[o8 + 13] = Math.max(buf[(n - 1) * 4 + 3] - buf[3], 1e-6) / STEPS;
    personOf[tracks] = p;
    extraGroup[tracks - extraFrom] = group;
    key += n;
    return o8;
  };
  let lead = new Float64Array(0);
  let wing = new Float64Array(0);
  for (const [p, ends_] of wings) {
    const i = trackOf[p];
    if (i < 0) continue;
    yield;
    const o0 = i * TRACK_U32;
    const first = trackData[o0];
    const n = trackData[o0 + 1];
    if (lead.length < n * 4) {
      lead = new Float64Array(n * 4);
      wing = new Float64Array(n * 4);
    }
    for (let k = 0; k < n; k++) {
      const c = trackData[o0 + 7] - 1 + (k >>> CHUNK_SHIFT) * CHUNK_U32;
      const a = keysA[(first + k) * KEY_U32];
      const b = keysA[(first + k) * KEY_U32 + 1];
      lead.set([chunkF[c] + (a & 0xffff) * chunkF[c + 3], chunkF[c + 1] + (a >>> 16) * chunkF[c + 3], chunkF[c + 2] + (b & 0xffff) * chunkF[c + 3], chunkF[c + 4] + (b >>> 16) * chunkF[c + 5]], k * 4);
    }
    // The way it flies at each key; where it stays put, the way it is written to face.
    const up = [0, 1, 0];
    const ways = (k: number, f: number[]) => {
      const a = Math.max(0, k - 1) * 4;
      const b = Math.min(n - 1, k + 1) * 4;
      const x = lead[b] - lead[a];
      const z = lead[b + 2] - lead[a + 2];
      if (Math.hypot(x, z) > 0.1 * units) {
        f[0] = x;
        f[2] = z;
      } else if (d.yaw) frameOfAttitude(keysB[first + k], f, up);
    };
    for (let k = 0; k < ends_.length; k++) {
      const m = wingTrack(lead, n, ways, k + 1, f32[o0 + 4] * units, ends_[k], wing);
      if (!m) continue;
      keysB.copyWithin(key, first, first + m);
      keyRow.copyWithin(key, first, first + m);
      const o8 = addTrack(wing, m, p, 0);
      figures.place(trackData, f32, o8, p, keyRow[first], !!d.yaw);
      trackData[o8 + 5] |= trackData[o0 + 5] & FLAG_GAPS;
      // Shot down: gone then; else as long as its leader.
      f32[o8 + 14] = ends_[k] === Infinity ? f32[o0 + 14] : 1;
      tracks++;
    }
  }
  const fall = new Float64Array(DROP_KEYS * 4);
  for (let i = 0; i < drops.length; i++) {
    if ((i & 255) === 255) yield;
    const x = drops[i];
    dropTrack(x, fall, packQuat, keysB.subarray(key, key + DROP_KEYS));
    keyRow.fill(x.drop.row, key, key + DROP_KEYS);
    const o8 = addTrack(fall, DROP_KEYS, x.drop.owner, x.group);
    yield* figures.prepare(x.kind);
    figures.place(trackData, f32, o8, x.drop.owner, x.drop.row, true, null, true, x.kind ?? NO_KIND);
    extraKinds[tracks - extraFrom] = x.kind ?? NO_KIND;
    trackData[o8 + 5] |= FLAG_AIR;
    f32[o8 + 14] = 1;
    tracks++;
  }

  // The chunk spans after the tracks (and a word a track for what they are besides, `moreWords.ts`, where any is):
  // slot 7 from an index into them (plus one) to where they are. Then the words of their other looks.
  const riders = yield* ridersSteps(d);
  const ownWords = Math.max(1, tracks) * TRACK_U32;
  const head = ownWords + (looks?.size || riders?.byRider.size ? pointerWords(Math.max(1, tracks)) : 0);
  const other = looks?.done(tracks, head + chunkAt) ?? null;
  const table = new Uint32Array(head + chunkAt + (looks?.size ?? 0));
  const tableF = new Float32Array(table.buffer);
  table.set(trackData.subarray(0, ownWords));
  table.set(chunkData.subarray(0, chunkAt), head);
  for (let i = 0; i < tracks; i++) table[i * TRACK_U32 + 7] += head - 1;
  yield;
  if (other) {
    // Asked for together, so the workers build them side by side.
    for (const r of other.row) figures.request(figures.kindAt(r));
    for (let n = 0; n < other.row.length; n++) {
      if ((n & 255) === 255) yield;
      yield* figures.prepare(figures.kindAt(other.row[n]));
      const i = other.track[n];
      figures.place(table, tableF, other.words[n], personOf[i], other.row[n], !!d.yaw);
      table[other.words[n] + 5] |= table[i * TRACK_U32 + 5] & FLAG_GAPS;
    }
  }
  const keysAim = yield* aimKeys(d, keyRow.subarray(0, key), table, tracks, units, figures.meshes, extraFrom, other, figures.heldCodes());
  // Every turret by its own rows, where the figure's turrets name their guns.
  const mounts: Mounts | null = whole ? yield* mountsSteps(d) : null;
  const guns = mounts ? yield* gunWords(mounts, trackOf, tracks) : null;
  /** The guns of what a track is, by where the words of its look are. */
  const gunsAt = (row: number) => figures.gunsOf(figures.kindAt(row));
  const ownRow = (i: number) => (other && other.baseRow[i] >= 0 ? other.baseRow[i] : keyRow[table[i * TRACK_U32]]);
  if (guns) {
    for (let i = 0; i < extraFrom; i++) if (guns[1 + i] && gunsAt(ownRow(i))) table[i * TRACK_U32 + 5] |= FLAG_GUNS;
    if (other) for (let n = 0; n < other.row.length; n++) if (guns[1 + other.track[n]] && gunsAt(other.row[n])) table[other.words[n] + 5] |= FLAG_GUNS;
  }
  const alone: GpuTrackStore = {
    dataset: d,
    tracks,
    trackData: table,
    keysA: keysA.subarray(0, key * KEY_U32),
    keysB: keysB.subarray(0, key),
    keyRow: keyRow.subarray(0, key),
    keysAim,
    keys: key,
    // Its own list: a model that comes later is added to the figures' (`fillSteps`), not to a store being drawn.
    meshes: figures.meshes.slice(),
    figures,
    meshTracks: figures.meshTracks.slice(0, figures.meshes.length),
    personOf: personOf.subarray(0, tracks),
    trackOf,
    units,
    tolerance,
    samples,
    bytes: table.byteLength + key * (KEY_U32 * 4 + 4) + (guns?.byteLength ?? 0),
    buildMs: performance.now() - t0,
    ...(tracks > extraFrom ? { extraFrom, extraGroup: extraGroup.subarray(0, tracks - extraFrom) } : {}),
    guns,
  };
  // Who sits in what (`rides.ts`), then what every track is by when (`moreWords.ts`).
  const riding = alone.keysAim ? yield* ridesSteps(d, alone, riders, table.length) : null;
  let store = alone;
  if (riding || other) {
    const heads = writeHeads(table, tracks, moreOf(alone, other, riding?.rides ?? null), table.length + (riding?.words.length ?? 0));
    const all = new Uint32Array(table.length + (riding?.words.length ?? 0) + heads.length);
    all.set(table);
    if (riding) all.set(riding.words, table.length);
    all.set(heads, all.length - heads.length);
    store = { ...alone, trackData: all, looks: other, rides: riding?.rides ?? null, bytes: alone.bytes + (all.length - table.length) * 4 };
    if (riding) yield* ownPlaces(store, riding.rides);
    yield* seatsOfRides(store, figures);
  }
  if (figures.late.size) lateKinds.set(d, { kinds: new Set(figures.late), at: performance.now(), figures, extraKinds, rebuild: false });
  else lateKinds.delete(d);
  const events = whole ? yield* storeEvents(store, drops, mounts, (i) => gunsOfTrack(store, figures, i), (row) => figures.kindAt(row), placeAt) : null;
  columnsRead(wanted);
  return { ...store, events, bytes: store.bytes + (events?.data.byteLength ?? 0), buildMs: performance.now() - t0 };
}

/** Where everybody in a vehicle sits, by the figures that are here (`rides.ts`). */
export function* seatsOfRides(s: GpuTrackStore, figures: TrackFigures): SliceJob<void> {
  if (!s.rides) return;
  const f32 = trackFloats(s.trackData);
  // The vehicle by what its track is then: a driver's is who drives it before and after.
  const looks = s.looks && new Map(Array.from(s.looks.words, (w, n) => [w, s.looks!.row[n]]));
  const shape = (i: number, t: number) => {
    const row = looks?.get(lookAt(s.trackData, f32, s.tracks, i, t));
    return figures.shapeOf(figures.kindAt(row ?? kindRow(s, i)));
  };
  yield* seatRides(s.trackData, s.rides, shape, (i) => figures.letsGo(figures.kindAt(kindRow(s, i))));
}

/** The row a track's own words are for (`looks.ts` baseRow), else its first key's. */
export function kindRow(s: GpuTrackStore, i: number): number {
  const own = s.looks ? s.looks.baseRow[i] : -1;
  return own >= 0 ? own : s.keyRow ? s.keyRow[s.trackData[i * TRACK_U32]] : (s.trackRow?.[i] ?? -1);
}

/** What a track's guns are, and when each are its: a player's tanks one after another. */
function gunsOfTrack(s: GpuTrackStore, figures: TrackFigures, i: number): { guns: GunTable; on: ((t: number) => boolean) | null }[] {
  const out: { guns: GunTable; on: ((t: number) => boolean) | null }[] = [];
  const add = (row: number, words: number, only: boolean) => {
    const guns = figures.gunsOf(figures.kindAt(row));
    if (guns) out.push({ guns, on: only ? (t) => lookAt(s.trackData, trackFloats(s.trackData), s.tracks, i, t) === words : null });
  };
  const others = s.looks ? othersOf(s.looks).get(i) : undefined;
  add(kindRow(s, i), i * TRACK_U32, !!others);
  for (const n of others ?? []) add(s.looks!.row[n], s.looks!.words[n], true);
  return out;
}

const others = new WeakMap<StoreLooks, Map<number, number[]>>();
/** The looks of each track that has any (their places in `StoreLooks.row`). */
function othersOf(l: StoreLooks): Map<number, number[]> {
  let m = others.get(l);
  if (!m) {
    others.set(l, (m = new Map()));
    l.track.forEach((i, n) => {
      const had = m!.get(i);
      if (had) had.push(n);
      else m!.set(i, [n]);
    });
  }
  return m;
}

/** What the tracks with more than their own words are, for their heads (`writeHeads`): their looks by the second, and their rides. */
export function moreOf(s: GpuTrackStore, l: StoreLooks | null, r: StoreRides | null): TrackMore[] {
  const by = new Map<number, TrackMore>();
  const of = (track: number) => {
    let m = by.get(track);
    if (!m) by.set(track, (m = { track, looks: [], rides: { n: 0, at: 0 } }));
    return m;
  };
  if (l)
    eachStretch(l, s.trackData, (i, look, from) => {
      const m = of(i);
      const o = i * TRACK_U32;
      m.looks.push({ from: from === s.trackData[o] ? EVER : keyTime(s, o, from), words: look < 0 ? o : l.words[look] });
    });
  for (let n = 0; r && n < r.count; n++) {
    const m = of(r.rider[n]);
    if (!m.rides.n++) m.rides.at = r.at + n * RIDE_U32;
  }
  return [...by.values()].sort((a, b) => a.track - b.track);
}

/** Whether `b` is `a` with other models or colours: everything but the tracks' table and the mesh list is the same arrays. */
export function sameRows(a: GpuTrackStore, b: GpuTrackStore): boolean {
  return a.keysA === b.keysA && a.keysB === b.keysB && a.keysAim === b.keysAim && a.guns === b.guns && a.events === b.events && a.tracks === b.tracks && a.keys === b.keys && a.trackData.length === b.trackData.length && a.markers?.data === b.markers?.data;
}

/** The forward and up of a key's attitude (`packQuat`). */
function frameOfAttitude(v: number, f: number[], u: number[]): void {
  const x = ((v << 24) >> 24) / 127, y = ((v << 16) >> 24) / 127, z = ((v << 8) >> 24) / 127, w = ((v & 0x7fffffff) >> 24) / 127;
  const l = Math.hypot(x, y, z, w) || 1;
  const [a, b, c, e] = [x / l, y / l, z / l, w / l];
  f[0] = 1 - 2 * (b * b + c * c);
  f[1] = 2 * (a * b + c * e);
  f[2] = 2 * (a * c - b * e);
  u[0] = 2 * (a * b - c * e);
  u[1] = 1 - 2 * (a * a + c * c);
  u[2] = 2 * (b * c + a * e);
}

/** A drop of no known kind: no figure (`TrackFigures.place`), its glyph. */
const NO_KIND = '-';

/** A person's legs, metres, by their figure's own (`legWord`). */
export const personLeg = (m: FigureMesh): number => Math.max(0.05, Math.floor(-legWord(m)) / 1000);

/** The legs of the person on the track at `o`: their figure's, a soldier's while it is not here. */
export const trackLeg = (trackData: Uint32Array, o: number, meshes: readonly FigureMesh[]): number => (trackData[o + 3] ? personLeg(meshes[trackData[o + 3] & 0xffff]) : LEAN_LEG);

/**
 * The turret and gun at each key, where the data has them, and an aircraft's landing gear up where it is
 * (`GEAR_UP_WORD` on a key with no aim); a person's stride and stance (`people.ts`); marks the tracks that have them.
 */
function* aimKeys(d: Dataset, keyRow: Int32Array, trackData: Uint32Array, tracks: number, units: number, meshes: readonly FigureMesh[], extraFrom: number, looks: StoreLooks | null = null, held: Uint8Array | null = null): SliceJob<Uint32Array | null> {
  const aim = yield* aimSteps(d);
  if (!d.time) return null;
  const gc = gearColumns(d);
  // Gear only for the aircraft and helicopters among the tracks.
  const flying: { first: number; n: number; heli: boolean }[] = [];
  const flies = (words: number, first: number, n: number) => {
    const dom = (trackData[words + 15] >>> 16) & 15;
    if (dom === Domain.Air || dom === Domain.Heli) flying.push({ first, n, heli: dom === Domain.Heli });
  };
  // Tracks that are another thing at times (`looks.ts`): the keys each look has.
  const parts = new Map<number, { look: number; from: number; to: number }[]>();
  if (looks)
    eachStretch(looks, trackData, (i, look, from, to) => {
      const l = parts.get(i);
      if (l) l.push({ look, from, to });
      else parts.set(i, [{ look, from, to }]);
    });
  for (let i = 0; gc && i < tracks; i++) {
    const o = i * TRACK_U32;
    const p = parts.get(i);
    if (p) for (const x of p) flies(x.look < 0 ? o : looks!.words[x.look], x.from, x.to - x.from);
    else flies(o, trackData[o], trackData[o + 1]);
  }
  // The people whose figures have joints, and those whose figures are not here (late, on a busy computer): left out,
  // they stood stiff on no ring from then on, as only the table goes again with the models (2026-12-31).
  const people: number[] = [];
  for (let i = 0; i < extraFrom; i++) {
    const o = i * TRACK_U32;
    if (trackData[o + 3] ? meshes[trackData[o + 3] & 0xffff]?.person : ((trackData[o + 15] >>> 16) & 15) === Domain.Person) people.push(i);
  }
  if (!aim && !flying.length && !people.length) return null;
  const out = new Uint32Array(keyRow.length);
  const now: AimNow = { yaw: NaN, pitch: NaN };
  // Every person's aim worked out first, in steps (`Aim` works each out when first asked).
  if (aim) yield* aim.allSteps();
  // A slice's end every few thousand keys: a recording of 650,000 keys took 25 ms here, gear and all, in one go.
  if (aim)
    for (let k = 0; k < keyRow.length; k++) {
      if ((k & 0x3fff) === 0x3fff) yield;
      const r = keyRow[k];
      aim.at(r, d.time[r], now);
      out[k] = packAim(now.yaw, now.pitch);
    }
  else out.fill(0xffffffff);
  if (gc && flying.length) {
    const up = new Uint8Array(keyRow.length);
    let since = 0;
    for (const { first, n, heli } of flying) {
      if ((since += n) > 0x4000) {
        since = 0;
        yield;
      }
      gearUpKeys(d, gc, keyRow.subarray(first, first + n), units, heli, up, first);
    }
    for (let k = 0; k < keyRow.length; k++) if (up[k] && out[k] === 0xffffffff) out[k] = GEAR_UP_WORD;
  }
  for (let i = 0; i < tracks; i++) trackData[i * TRACK_U32 + 5] |= FLAG_AIM;
  if (looks) for (const w of looks.words) trackData[w + 5] |= FLAG_AIM;
  // A person's keys say their stride, stance and the like in place of a turret (`people.ts`).
  if (people.length) {
    const cols = postureColumns(d);
    const n = personNow();
    // The arms: hands up, cuffed, how the weapon is held (`personActions.ts` keyAct), as the CPU figures read them.
    const flag = (names: readonly string[]) => flagColumn(d.attrs.find((a) => names.includes(a.name.trim().toLowerCase())));
    const cuffed = flag(CUFFED_COLUMNS);
    const surrender = flag(SURRENDER_COLUMNS);
    const weapon = held ?? armCodes(d.attrs);
    const acts = cuffed || surrender || weapon;
    const time = d.time;
    let since = 0;
    for (const i of people) {
      const o = i * TRACK_U32;
      const first = trackData[o];
      const count = trackData[o + 1];
      const leg = trackLeg(trackData, o, meshes);
      if ((since += count) > 0x1000) {
        since = 0;
        yield;
      }
      const tr = yield* trackSteps(d, cols, { rows: keyRow, from: first, to: first + count }, leg, i);
      // Only the keys they are on foot at: the others say how a vehicle's turret points.
      const mine = parts.get(i)?.filter((x) => x.look < 0) ?? [{ from: first, to: first + count }];
      for (const part of mine) for (let k = part.from - first; k < part.to - first; k++) {
        const r = keyRow[first + k];
        tr.at(time[r], NaN, NaN, n);
        const pitch = aim ? (aim.at(r, time[r], now), now.pitch) : NaN;
        out[first + k] = packPerson(n, k > 0 && tr.strides[k] < tr.strides[k - 1], pitch, acts ? keyAct(cuffed, surrender, weapon, r) : 0);
      }
      trackData[o + 5] = ((trackData[o + 5] | FLAG_PERSON) & ~FLAG_AIM) >>> 0;
    }
  }
  return out;
}

/**
 * Samples that only hold a moving unit's last position (`rows` grouped by
 * `start`): a run at one place, after it moved and before it moves on, under
 * `MAX_GAP` seconds, after which it is where its speed would have taken it.
 * A recording writes them where an update did not come in
 * time or a line changed the attitude alone (a DCS server's Tacview: a jet's
 * client late by a frame); as keys they would stop the unit and jump it on.
 * The first sample of the run is where the unit was then, and stays.
 */
/**
 * The chunks the kept samples come to, a person's kept samples a chunk per `CHUNK_KEYS`, as steps: every row
 * read in one go held the page 250 ms at 200 million rows (capacity benchmark 2026-12-13).
 */
export function* chunkCountSteps(start: Int32Array, keep: Uint8Array, persons: number): SliceJob<number> {
  let chunks = 0;
  let since = 0;
  for (let p = 0; p < persons; p++) {
    const a = start[p];
    const b = start[p + 1];
    since += b - a;
    if (since > 0xffff) {
      since = 0;
      yield;
    }
    let n = 0;
    for (let k = a; k < b; k++) n += keep[k];
    chunks += Math.ceil(n / CHUNK_KEYS);
  }
  return chunks;
}

export function* heldSamples(rows: Int32Array, start: Int32Array, persons: number, px: ArrayLike<number>, py: ArrayLike<number>, pz: ArrayLike<number>, time: ArrayLike<number>, units: number): SliceJob<Uint8Array> {
  const held = new Uint8Array(rows.length);
  // A slice's end every few tens of thousands of samples: 650,000 of them took 10 ms in one go.
  let since = 0;
  const same = (i: number, j: number) => px[rows[i]] === px[rows[j]] && py[rows[i]] === py[rows[j]] && pz[rows[i]] === pz[rows[j]];
  const dist = (i: number, j: number) => Math.hypot(px[rows[j]] - px[rows[i]], py[rows[j]] - py[rows[i]], pz[rows[j]] - pz[rows[i]]);
  for (let p = 0; p < persons; p++) {
    const a = start[p];
    const b = start[p + 1];
    if ((since += b - a) > 0x8000) {
      since = 0;
      yield;
    }
    for (let k = a + 1; k < b - 1; k++) {
      if (!same(k, k - 1)) continue;
      // The run k - 1 .. e at one place.
      let e = k;
      while (e + 1 < b && same(e + 1, k - 1)) e++;
      const from = k - 1;
      if (from > a && e < b - 1 && time[rows[e + 1]] - time[rows[from]] < MAX_GAP) {
        const vIn = dist(from - 1, from) / Math.max(1e-3, time[rows[from]] - time[rows[from - 1]]);
        const vOut = dist(e, e + 1) / Math.max(1e-3, time[rows[e + 1]] - time[rows[from]]);
        // Moving into it (a metre a second at least), and the step out of it catching up the whole run at
        // about that speed: a unit that stops, however briefly, stays stopped.
        if (vIn > units && Math.abs(vOut - vIn) < 0.3 * vIn) for (let j = k; j <= e; j++) held[j] = 1;
      }
      k = e;
    }
  }
  return held;
}

const q16 = (v: number, o: number, st: number) => Math.max(0, Math.min(STEPS, Math.round((v - o) / st)));

/**
 * The span of keys `from` to `to` of `kept` (rows) into `out` at `o`, as the
 * float32 the GPU reads: the low corner and the first time as the data has
 * them, and steps just big enough for 16 bits to reach across.
 */
/** A chunk's span: its keys' (`kept`, rows) positions, and their times (`keptTime`, by key, as `retime` gave them). */
function chunkSpan(px: ArrayLike<number>, py: ArrayLike<number>, pz: ArrayLike<number>, keptTime: ArrayLike<number>, kept: Int32Array, from: number, to: number, out: Float32Array, o: number): void {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let n = from; n < to; n++) {
    const r = kept[n];
    x0 = Math.min(x0, px[r]);
    x1 = Math.max(x1, px[r]);
    y0 = Math.min(y0, py[r]);
    y1 = Math.max(y1, py[r]);
    z0 = Math.min(z0, pz[r]);
    z1 = Math.max(z1, pz[r]);
  }
  out[o] = x0;
  out[o + 1] = y0;
  out[o + 2] = z0;
  out[o + 3] = (Math.max(x1 - out[o], y1 - out[o + 1], z1 - out[o + 2], 1e-6) / STEPS) * (1 + 1e-6);
  out[o + 4] = keptTime[from];
  out[o + 5] = (Math.max(keptTime[to - 1] - out[o + 4], 1e-6) / STEPS) * (1 + 1e-6);
}

/** Where the span of key `j` of the track at u32 offset `b` is: its chunk's, else the track's own (slots 8-13). */
export function spanOfKey(trackData: Uint32Array, b: number, j: number): number {
  const c = trackData[b + 7];
  return c ? c + ((j - trackData[b]) >>> CHUNK_SHIFT) * CHUNK_U32 : b + 8;
}

// The track table's float view, kept: made anew per key it was a million views a frame
// (a pick over every unit), garbage that the collector then paused frames for.
let viewOf: Uint32Array | null = null;
let viewF32: Float32Array = new Float32Array(0);

/** `trackData` read as floats (the spans' slots): one view per table, not one per call. */
export function trackFloats(T: Uint32Array): Float32Array {
  if (viewOf !== T) {
    viewOf = T;
    viewF32 = new Float32Array(T.buffer, T.byteOffset, T.length);
  }
  return viewF32;
}

/** The time of key `j` of the track at u32 offset `b`. */
export function keyTime(s: GpuTrackStore, b: number, j: number): number {
  const f = trackFloats(s.trackData);
  const o = spanOfKey(s.trackData, b, j);
  return f[o + 4] + (s.keysA[j * KEY_U32 + 1] >>> 16) * f[o + 5];
}

/** Key `j` of the track at u32 offset `b` of `trackData`, decoded into `out` (x, y, z, t). */
export function decodeKey(s: GpuTrackStore, b: number, j: number, out: number[]): void {
  const f = trackFloats(s.trackData);
  const o = spanOfKey(s.trackData, b, j);
  const a = s.keysA[j * KEY_U32];
  const c = s.keysA[j * KEY_U32 + 1];
  const step = f[o + 3];
  out[0] = f[o] + (a & 0xffff) * step;
  out[1] = f[o + 1] + (a >>> 16) * step;
  out[2] = f[o + 2] + (c & 0xffff) * step;
  out[3] = f[o + 4] + (c >>> 16) * f[o + 5];
}

/**
 * Drop a dataset's built tracks, so the next frame builds them afresh: their
 * colours are baked in, and another team palette (`render/colors.ts`) needs new
 * ones. Tracks another loader registered are kept (they carry their own).
 */
export function forgetGpuTrackStore(d: Dataset): void {
  if (registered.has(d)) return;
  cache.delete(d);
  slicedCache.delete(d);
  slicedJobs.delete(d);
  againCache.delete(d);
  againJobs.delete(d);
  lateKinds.delete(d);
  fillCache.delete(d);
  fillJobs.delete(d);
}
