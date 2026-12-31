import { t } from '../i18n';
import { plantBytes, plantsTextured, type LevelPlants, type PlantShape } from '../render/plants';
import type { LevelCredit, MapAnchor } from '../render/level';
import type { Bounds, GeoPlacement } from '../state/types';
import type { WorldLabel } from '../world/backdrop';

/**
 * Local library of processed levels.
 *
 * Processing a level export is slow — parse, weld, decimate — and the result is
 * identical every time. Keeping it in IndexedDB means that cost is paid once per
 * map rather than once per session, which is the difference between a viewer you
 * open casually and one you avoid opening.
 *
 * Local-only by design. The storage layer is deliberately narrow so a shared
 * server can be put behind the same four calls later without touching the app.
 */

import type { Breakables } from './breakables';
import { FRAME_MARK, levelGame, mirroredGame, turnMesh, type MirroredGame } from './frames';
import { listLevelMetas, openLevelDb, putLevelRecord, STORE } from './levelDb';

export interface StoredLevelMeta {
  id: string;
  name: string;
  kind: 'image' | 'model';
  createdAt: number;
  /** Bytes of the stored payload, for the library listing. */
  bytes: number;
  /** Model only. */
  triangles?: number;
  sourceTriangles?: number;
  /** Image only. */
  width?: number;
  height?: number;
  anchors?: [MapAnchor, MapAnchor];
  /** A world backdrop's sources, whose credit must come back with it. */
  credits?: LevelCredit[];
  /** A world backdrop's place on the earth, so it can be moved under other data. */
  placement?: GeoPlacement;
  /** A world backdrop's place names, in its world coordinates. */
  labels?: WorldLabel[];
  /**
   * A streamed theatre: no geometry is stored, only what it streams and with
   * which options; loading it streams again, from the tile cache where the
   * tiles are still there. `bounds` is its reach, for the camera's range.
   */
  stream?: { theatre: string; runways: boolean; imagery: boolean };
  bounds?: Bounds;
  /** Which way round its vertices are (`data/frames.ts`): absent in one saved before levels said so. */
  frame?: string;
  /** The game a level is known to be the map of (`dota2`: the 3DHeat Dota tool's map), so a button can find it again. */
  game?: string;
  /** `ModelLevel.says`. */
  says?: 'right' | 'scan';
  /** The level's climate as its file says it (`ModelLevel.env`). */
  env?: string;
  /** The structure indices' glass at their end (`ModelLevel.structureGlass`). */
  structureGlass?: number;
}

interface StoredLevel extends StoredLevelMeta {
  /** Image payload as an encoded blob; model payload as raw typed arrays. */
  blob?: Blob;
  vertices?: ArrayBuffer;
  /**
   * Per-vertex colour, on levels that came from a reconstruction.
   *
   * Optional in the same way the structure split and the water set are: an
   * entry saved before this existed has none, and must load as a colourless
   * level rather than fail.
   */
  colours?: ArrayBuffer;
  /** Per-vertex UV into `atlas`, and the atlas itself, on textured levels. */
  uvs?: ArrayBuffer;
  atlas?: Blob;
  /**
   * The textures' normal, roughness and metal maps (`ModelLevel.surface`), kept raw: their metal rides in alpha,
   * which an encoded image would not keep. Absent on entries saved before surfaces existed or without any.
   */
  surface?: Blob;
  /**
   * Per-vertex tile numbers and the tiles' rectangles, on a level with a
   * repeating texture. An entry saved before tiles existed has none, and its
   * UVs are all atlas UVs, which is what a missing array means.
   */
  uvTiles?: ArrayBuffer;
  tileRects?: ArrayBuffer;
  /** Painted ground's layer weights (`ModelLevel.uvBlend`), with the tiles; absent when nothing blends. */
  uvBlend?: ArrayBuffer;
  /** Ground triangles. */
  indices?: ArrayBuffer;
  /** Structure triangles and their wireframe edges. */
  structureIndices?: ArrayBuffer;
  structureEdges?: ArrayBuffer;
  // Added after the first entries were written, so it is optional in the same
  // way the structure split was: an older entry simply has its water in the
  // ground set, which is where it was put when that entry was saved.
  waterIndices?: ArrayBuffer;
  /** Which vertices are which breakable object's (`ModelLevel.breakables`); absent on older entries and other levels. */
  breakables?: Breakables;
  /**
   * The level's placed things (`ModelLevel.plants`): trees and placed structures, their shapes and places. A shape
   * several kinds share is kept once (the store keeps which are the same). Absent on entries saved before they were kept.
   */
  plants?: LevelPlants;
}

function openDb(): Promise<IDBDatabase> {
  return openLevelDb().catch((err: unknown) => {
    throw err instanceof Error && err.message !== 'IndexedDB open failed' ? err : new Error(t('data.levelLibrary.openFailed'));
  });
}

/** Bytes copied per step when a level is saved: about a millisecond of copying, so no frame waits on it. */
const COPY_STEP = 4 << 20;

/**
 * A copy of a typed array's bytes, made a slice at a time with the event loop
 * let through between slices, so a level of hundreds of megabytes is copied
 * without holding up a frame. The copy is the library's own (the caller keeps
 * drawing from the original) and is then transferred to the writing worker.
 */
async function copyInSteps(view: ArrayBufferView): Promise<ArrayBuffer> {
  const src = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  const out = new Uint8Array(view.byteLength);
  for (let at = 0; at < src.length; at += COPY_STEP) {
    out.set(src.subarray(at, Math.min(src.length, at + COPY_STEP)), at);
    if (at + COPY_STEP < src.length) await new Promise((r) => setTimeout(r, 0));
  }
  return out.buffer;
}

/**
 * A level's placed things copied for the library, a slice at a time (`copyInSteps`), a shape several kinds share once.
 * Every buffer of the copy is listed in `buffers`, for the worker to take over. Without the atlas (`textured` false)
 * the shapes' texture coordinates mean nothing and stay behind.
 */
export async function copyPlants(p: LevelPlants, textured: boolean, buffers: ArrayBuffer[]): Promise<LevelPlants> {
  type Kept = Float32Array | Uint32Array | Uint16Array;
  const copy = async <T extends Kept>(v: T): Promise<T> => {
    const b = await copyInSteps(v);
    buffers.push(b);
    return new (v.constructor as new (b: ArrayBuffer) => T)(b);
  };
  const made = new Map<PlantShape, PlantShape>();
  const shapeOf = async (s: PlantShape): Promise<PlantShape> => {
    const { uvs, tiles, partOf, imageOf: _, ...rest } = s;
    const c: PlantShape = {
      ...rest,
      vertices: await copy(s.vertices),
      colours: await copy(s.colours),
      indices: await copy(s.indices),
      ...(textured && uvs ? { uvs: await copy(uvs) } : {}),
      ...(textured && tiles ? { tiles: await copy(tiles) } : {}),
      ...(partOf ? { partOf: await copy(partOf) } : {}),
    };
    made.set(s, c);
    return c;
  };
  const kinds: LevelPlants['kinds'] = [];
  for (const k of p.kinds) {
    const lods: PlantShape[] = [];
    for (const s of k.lods) lods.push(made.get(s) ?? (await shapeOf(s)));
    kinds.push({ ...k, lods });
  }
  const { tileRects, treePart, hidden: _, ...rest } = p;
  return {
    ...rest,
    kinds,
    instances: await copy(p.instances),
    entryKind: await copy(p.entryKind),
    entryFirst: await copy(p.entryFirst),
    entryCount: await copy(p.entryCount),
    entryBox: await copy(p.entryBox),
    entryTall: await copy(p.entryTall),
    ...(treePart ? { treePart: await copy(treePart) } : {}),
    ...(textured && tileRects ? { tileRects: await copy(tileRects) } : {}),
  };
}

/**
 * How long the store's worker stays with nothing to do. It has the last level written still in its memory, and
 * nothing it does afterwards would make it let go: ended, it holds nothing.
 */
const STORE_IDLE_MS = 2000;

let storeWorker: Worker | null = null;
let storeIdle: ReturnType<typeof setTimeout> | undefined;
let storeNext = 1;
const storeWaiting = new Map<number, { resolve: (metas?: unknown[]) => void; reject: (e: Error) => void }>();

/** The worker doing the library's heavy IndexedDB work (`levelStoreWorker.ts`); null where there can be none. */
function store(): Worker | null {
  if (storeWorker || typeof Worker === 'undefined') return storeWorker;
  try {
    storeWorker = new Worker(new URL('./levelStoreWorker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
  const end = () => {
    storeWorker?.terminate();
    storeWorker = null;
  };
  storeWorker.onerror = (ev) => {
    end();
    const lost = [...storeWaiting.values()];
    storeWaiting.clear();
    for (const w of lost) w.reject(new Error(ev.message || t('data.levelLibrary.requestFailed')));
  };
  storeWorker.onmessage = (ev: MessageEvent<{ id: number; error?: string; metas?: unknown[] }>) => {
    const w = storeWaiting.get(ev.data.id);
    if (!w) return;
    storeWaiting.delete(ev.data.id);
    if (!storeWaiting.size) storeIdle = setTimeout(end, STORE_IDLE_MS);
    if (ev.data.error) w.reject(new Error(ev.data.error));
    else w.resolve(ev.data.metas);
  };
  return storeWorker;
}

function ask(message: { op: 'put'; record: unknown } | { op: 'list' }, transfer: ArrayBuffer[] = []): Promise<unknown[] | undefined> {
  const w = store()!;
  clearTimeout(storeIdle);
  const id = storeNext++;
  return new Promise((resolve, reject) => {
    storeWaiting.set(id, { resolve, reject });
    w.postMessage({ id, ...message }, transfer);
  });
}

/**
 * Puts a record whose large buffers are listed in `transfer`: in the worker when
 * there is one (the buffers move there without a copy, and IndexedDB's clone and
 * write run on its thread), else here.
 */
async function putRecord(record: unknown, transfer: ArrayBuffer[]): Promise<void> {
  if (!store()) await putLevelRecord(record);
  else await ask({ op: 'put', record }, transfer);
  listing = null;
}

/** The list being read, shared by everything on the page that asks for it meanwhile; a level written since begins another. */
let listing: Promise<StoredLevelMeta[]> | null = null;

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(STORE, mode);
        const req = fn(transaction.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error(t('data.levelLibrary.requestFailed')));
        transaction.oncomplete = () => db.close();
      }),
  );
}

/** Everything in the library, newest first, without loading any payloads. */
export async function listLevels(): Promise<StoredLevelMeta[]> {
  // Read in the worker where there is one: a level the list does not know yet
  // is read whole, which on this thread stalls a frame per large level.
  if (!listing) {
    const mine = (store() ? ask({ op: 'list' }) : listLevelMetas()).then((metas) => (metas ?? []) as StoredLevelMeta[]);
    const over = () => {
      if (listing === mine) listing = null;
    };
    mine.then(over, over);
    listing = mine;
  }
  return [...(await listing)].sort((a, b) => b.createdAt - a.createdAt);
}

export async function saveImageLevel(
  name: string,
  blob: Blob,
  width: number,
  height: number,
  anchors: [MapAnchor, MapAnchor],
): Promise<string> {
  const id = `img-${Date.now()}-${Math.floor(width * height)}`;
  await tx('readwrite', (s) =>
    s.put({
      id,
      name,
      kind: 'image',
      createdAt: Date.now(),
      bytes: blob.size,
      width,
      height,
      anchors,
      blob,
    } satisfies StoredLevel),
  );
  listing = null;
  return id;
}

export interface ModelLevelPayload {
  vertices: Float32Array;
  /** Per-vertex colour, when the source had any. */
  colours?: Float32Array | null;
  /** Per-vertex UV and the packed texture, when the source had any. */
  uvs?: Float32Array | null;
  atlas?: Blob | null;
  /** The textures' normal, roughness and metal maps, when any (`ModelLevel.surface`). */
  surface?: Blob | null;
  says?: 'right' | 'scan';
  env?: string;
  /** Per-vertex tile numbers and the tiles' rectangles, when a texture repeats. */
  uvTiles?: Uint16Array | null;
  tileRects?: Float32Array | null;
  uvBlend?: Uint32Array | null;
  /** Ground triangles. */
  indices: Uint32Array;
  structureIndices: Uint32Array;
  structureGlass?: number;
  structureEdges: Uint32Array;
  // Optional: a level from a source with no water has none, and requiring it
  // would mean every caller has to know about a field that is empty for most
  // levels. Absent and empty mean the same thing here.
  waterIndices?: Uint32Array;
  breakables?: Breakables | null;
  /** The level's placed things, when any (`ModelLevel.plants`). */
  plants?: LevelPlants | null;
  triangles: number;
  sourceTriangles: number;
  /** A world backdrop's sources: see `ModelLevel.credits`. */
  credits?: LevelCredit[];
  placement?: GeoPlacement;
  labels?: WorldLabel[];
  stream?: { theatre: string; runways: boolean; imagery: boolean };
  bounds?: Bounds;
  game?: string;
}

export async function saveModelLevel(name: string, p: ModelLevelPayload): Promise<string> {
  const id = `mdl-${Date.now()}-${p.triangles}`;
  const bytes =
    p.vertices.byteLength +
    (p.colours?.byteLength ?? 0) +
    (p.uvs?.byteLength ?? 0) +
    (p.uvTiles?.byteLength ?? 0) +
    (p.uvBlend?.byteLength ?? 0) +
    (p.atlas?.size ?? 0) +
    (p.atlas ? (p.surface?.size ?? 0) : 0) +
    p.indices.byteLength +
    p.structureIndices.byteLength +
    p.structureEdges.byteLength +
    (p.waterIndices?.byteLength ?? 0) +
    (p.breakables?.ranges.byteLength ?? 0) +
    (p.plants ? plantBytes(p.plants) : 0);
  // Copies, because the caller keeps using these arrays for rendering; made a
  // slice at a time and written by a worker, so saving never holds up a frame.
  const copy = (v: ArrayBufferView) => copyInSteps(v);
  const vertices = await copy(p.vertices);
  const colours = p.colours ? await copy(p.colours) : null;
  const uvs = p.uvs && p.atlas ? await copy(p.uvs) : null;
  const tiles = p.uvs && p.atlas && p.uvTiles && p.tileRects ? [await copy(p.uvTiles), await copy(p.tileRects)] : null;
  const blend = tiles && p.uvBlend ? await copy(p.uvBlend) : null;
  const indices = await copy(p.indices);
  const structureIndices = await copy(p.structureIndices);
  const structureEdges = await copy(p.structureEdges);
  const waterIndices = await copy(p.waterIndices ?? new Uint32Array(0));
  const placed: ArrayBuffer[] = [];
  const plants = p.plants?.count ? await copyPlants(p.plants, !!p.atlas, placed) : null;
  const record = {
    id,
    name,
    kind: 'model',
    createdAt: Date.now(),
    bytes,
    triangles: p.triangles,
    sourceTriangles: p.sourceTriangles,
    ...(p.credits?.length ? { credits: [...p.credits] } : {}),
    ...(p.placement ? { placement: JSON.parse(JSON.stringify(p.placement)) as GeoPlacement } : {}),
    ...(p.labels?.length ? { labels: p.labels.map((l) => ({ ...l })) } : {}),
    ...(p.stream ? { stream: { ...p.stream }, ...(p.bounds ? { bounds: { ...p.bounds } } : {}) } : {}),
    ...(p.game ? { game: p.game } : {}),
    frame: FRAME_MARK,
    ...(p.says ? { says: p.says } : {}),
    ...(p.env ? { env: p.env } : {}),
    ...(p.structureGlass ? { structureGlass: p.structureGlass } : {}),
    vertices,
    ...(colours ? { colours } : {}),
    // The atlas is the placed things' too: a level whose own part has no texture coordinates keeps it for them.
    ...(uvs ? { uvs } : {}),
    ...(p.atlas && (uvs || plantsTextured(p.plants)) ? { atlas: p.atlas, ...(p.surface ? { surface: p.surface } : {}) } : {}),
    ...(tiles ? { uvTiles: tiles[0], tileRects: tiles[1] } : {}),
    ...(blend ? { uvBlend: blend } : {}),
    indices,
    structureIndices,
    structureEdges,
    waterIndices,
    ...(p.breakables ? { breakables: { ids: p.breakables.ids, ranges: p.breakables.ranges } } : {}),
    ...(plants ? { plants } : {}),
  } satisfies StoredLevel;
  const transfer = [vertices, colours, uvs, ...(tiles ?? []), blend, indices, structureIndices, structureEdges, waterIndices, ...placed].filter(
    (b): b is ArrayBuffer => !!b && b.byteLength > 0,
  );
  await putRecord(record, transfer);
  return id;
}

export interface LoadedStoredLevel {
  meta: StoredLevelMeta;
  blob?: Blob;
  vertices?: Float32Array;
  colours?: Float32Array;
  uvs?: Float32Array;
  uvTiles?: Uint16Array;
  tileRects?: Float32Array;
  uvBlend?: Uint32Array;
  atlas?: Blob;
  surface?: Blob;
  indices?: Uint32Array;
  structureIndices?: Uint32Array;
  structureEdges?: Uint32Array;
  waterIndices?: Uint32Array;
  breakables?: Breakables;
  plants?: LevelPlants;
}

/** `gameOf`: the game of a map by its name, asked for one saved before levels said theirs. */
export async function loadLevel(id: string, gameOf?: (name: string) => Promise<string | null>): Promise<LoadedStoredLevel | null> {
  const rec = await tx<StoredLevel | undefined>(
    'readonly',
    (s) => s.get(id) as IDBRequest<StoredLevel | undefined>,
  );
  if (!rec) return null;
  const {
    blob,
    vertices,
    colours,
    uvs,
    uvTiles,
    tileRects,
    uvBlend,
    atlas,
    surface,
    indices,
    structureIndices,
    structureEdges,
    waterIndices,
    breakables,
    plants,
    ...meta
  } = rec;
  const out: LoadedStoredLevel = {
    meta,
    blob,
    vertices: vertices ? new Float32Array(vertices) : undefined,
    colours: colours ? new Float32Array(colours) : undefined,
    uvs: uvs ? new Float32Array(uvs) : undefined,
    uvTiles: uvTiles ? new Uint16Array(uvTiles) : undefined,
    tileRects: tileRects ? new Float32Array(tileRects) : undefined,
    uvBlend: uvBlend ? new Uint32Array(uvBlend) : undefined,
    atlas,
    surface,
    indices: indices ? new Uint32Array(indices) : undefined,
    // Absent on entries saved before the ground/structure split existed; those
    // load as ground-only rather than failing.
    structureIndices: structureIndices ? new Uint32Array(structureIndices) : undefined,
    structureEdges: structureEdges ? new Uint32Array(structureEdges) : undefined,
    waterIndices: waterIndices ? new Uint32Array(waterIndices) : undefined,
    ...(breakables ? { breakables } : {}),
    ...(plants ? { plants } : {}),
  };
  if (vertices && !meta.frame && !meta.game && !storedGame(meta) && gameOf) {
    const game = await gameOf(meta.name).catch(() => null);
    if (game) meta.game = game;
  }
  // Saved before levels were turned (`data/frames.ts`): put right as it is read, the record stays as it is.
  if (out.vertices && storedNeedsTurn(meta)) turnMesh(out.vertices, out.indices, out.structureIndices, out.waterIndices);
  return out;
}

/** The mirrored game a saved level is of (`data/frames.ts`): by its game, or its name where it was saved without one. */
export function storedGame(m: Pick<StoredLevelMeta, 'name' | 'game'>): MirroredGame | null {
  return m.game ? mirroredGame(m.game) : levelGame(m.name);
}

/** Whether a saved level is in mirror image. */
export function storedNeedsTurn(m: Pick<StoredLevelMeta, 'name' | 'game' | 'frame'>): boolean {
  return m.frame !== FRAME_MARK && storedGame(m) !== null;
}

export async function deleteLevel(id: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(id) as unknown as IDBRequest<undefined>);
  listing = null;
}

/** Rough storage usage, when the browser will report it. */
export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  if (!navigator.storage?.estimate) return null;
  const e = await navigator.storage.estimate();
  return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
}
