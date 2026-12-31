import type { PartClass } from './classify';
import type { ModelNext, ModelRequest, ModelResponse } from './modelWorker';
import { afterFrame, putTogether, type Hole } from './bufferPieces';
import type { ModelUrl } from './modelParse';
import { msg as message, say } from './msg';
import type { Breakables } from './breakables';
import type { MirroredGame } from './frames';
import type { LevelPlants } from '../render/plants';
import { indexArrived, type LevelIndexHolder } from '../render/levelIndex';
import { unpackParts } from './partTable';
import { rememberShape } from './shapeHash';
import { fail as loadFailed, finish as loadFinished, report as loadReport, type PartKind } from '../load/register';

export interface ModelProgress {
  label: string;
  fraction: number | null;
}

export interface LoadedModel {
  /** The surface index the worker makes after the level (`levelIndex.ts`): filled when it arrives. */
  lineIndex?: LevelIndexHolder;
  /** The level's shape (`data/shapeHash.ts`); also kept by its vertex array (`shapeOf`). */
  shape?: string;
  /**
   * Read again for its textures with `sameShapeAs` and the shape was the same: the geometry arrays are empty, only
   * the textures (atlas, surface, tile places) count.
   */
  sameShape?: boolean;
  vertices: Float32Array;
  /** Per-vertex colour, or null when the source carried none. */
  colours: Float32Array | null;
  /** Per-vertex UV into `atlas`, -1 where untextured; null with no texture. */
  uvs: Float32Array | null;
  /** See `ModelLevel.uvTiles`. */
  uvTiles?: Uint16Array | null;
  /** See `ModelLevel.tileRects`. */
  tileRects?: Float32Array | null;
  /** See `ModelLevel.uvBlend`. */
  uvBlend?: Uint32Array | null;
  /** The level's textures, packed into one encoded image. */
  atlas: Blob | null;
  /** See `ModelLevel.surface`. */
  surface?: Blob | null;
  /** See `ModelLevel.env`. */
  env?: string;
  /** See `RawMesh.game`. */
  game?: MirroredGame;
  /** See `ModelLevel.says`. */
  says?: 'right' | 'scan';
  /** Ground triangles. */
  indices: Uint32Array;
  /** Structure triangles, and their deduplicated edges for the wireframe. */
  structureIndices: Uint32Array;
  /** See `ModelLevel.structureGlass`. */
  structureGlass?: number;
  structureEdges: Uint32Array;
  /** Water surfaces: flat, undecimated, shaded without terrain cues. */
  waterIndices: Uint32Array;
  /** Navigation meshes: kept for clicks, not drawn. Absent on library entries. */
  navIndices?: Uint32Array;
  triangles: number;
  structureTriangles: number;
  waterTriangles: number;
  sourceTriangles: number;
  sourceStructureTriangles: number;
  /** Vertices left out as a broken file's: not finite, or absurdly far from the rest (`modelParse.ts`, `dropInsane`). */
  dropped?: { vertices: number; distance: number };
  /** Geometric deviation reported by the simplifier. */
  error: number;
  partNames: string[];
  partClasses: PartClass[];
  partReasons: string[];
  /** Which part each triangle came from, per set, where known; see `ModelLevel.partRuns`. */
  partRuns?: { ground: Uint32Array | null; structure: Uint32Array | null; water: Uint32Array | null; nav: Uint32Array | null };
  /** Each part's box; see `ModelLevel.partBounds`. */
  partBounds?: Float32Array;
  /** See `ModelLevel.breakables`. */
  breakables?: Breakables | null;
  bounds: {
    minX: number;
    minY: number;
    minZ: number;
    maxX: number;
    maxY: number;
    maxZ: number;
  };
  /** Height range of the ground alone, for scaling the relief cues to it. */
  groundBand: { minY: number; maxY: number };
  /** The file's plants, drawn instanced (`ModelLevel.plants`). */
  plants?: LevelPlants | null;
  /** Of a level read again for its textures (`sameShape`): the plants' tiles' places in them (`LevelPlants.tileRects`). */
  plantTileRects?: Float32Array | null;
}

/** Another level is loaded instead, or the user pressed Cancel: no fault, nothing to report. */
export class LoadCancelled extends Error {}

/**
 * Main-thread client for the model worker.
 *
 * One request at a time: processing a level is measured in seconds and the only
 * sensible response to a second request is to abandon the first, so the worker
 * is torn down rather than queued.
 *
 * The worker speaks in messages, having no language of its own; they are said
 * here, in the viewer's, before anything reaches the UI.
 */
export class ModelLoader {
  /** The atlas ceiling of the renderer the levels are drawn with (`atlasCeiling`); set when it starts. */
  atlasMax: number | undefined;
  private worker: Worker | null = null;
  /** The last level's worker, kept until it sends the level's surface index (`levelIndex.ts`); a new load ends it. */
  private indexWorker: Worker | null = null;
  private nextId = 1;
  private active: {
    id: number;
    resolve: (m: LoadedModel) => void;
    reject: (e: Error) => void;
    onProgress?: (p: ModelProgress) => void;
  } | null = null;

  /** Its part in the load line (`load/register.ts`): the level, or the finer surfaces of `levelSurfaces.ts`. */
  constructor(private readonly part: { id: string; kind: PartKind } = { id: 'level', kind: 'level' }) {}

  load(
    file: File | ModelUrl,
    targetTriangles: number,
    onProgress?: (p: ModelProgress) => void,
    overrides?: Record<string, PartClass>,
    only?: 'structures',
    surfaces?: File | ModelUrl | null,
    sameShapeAs?: string,
  ): Promise<LoadedModel> {
    this.cancel();
    const part = this.part;
    loadReport(part.id, { kind: part.kind, name: file.name });
    return this.loadNow(file, targetTriangles, onProgress, overrides, only, surfaces, sameShapeAs).then(
      (m) => (loadFinished(part.id), m),
      (e: unknown) => {
        // Another load took over: that one reports itself.
        if (!(e instanceof LoadCancelled)) loadFailed(part.id, part.kind, e instanceof Error ? e.message : String(e));
        throw e;
      },
    );
  }

  private loadNow(
    file: File | ModelUrl,
    targetTriangles: number,
    onProgress?: (p: ModelProgress) => void,
    overrides?: Record<string, PartClass>,
    only?: 'structures',
    surfaces?: File | ModelUrl | null,
    sameShapeAs?: string,
  ): Promise<LoadedModel> {
    const worker = new Worker(new URL('./modelWorker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    const id = this.nextId++;

    /** The result's big buffers, which come ahead of it, one a frame (`bufferPieces.ts`). */
    const pieces: ArrayBuffer[] = [];

    return new Promise<LoadedModel>((resolve, reject) => {
      this.active = { id, resolve, reject, onProgress };
      // The level's surface index, a little after the level: put in its holder, then the worker is done.
      let holder: LevelIndexHolder | null = null;
      let level: Parameters<typeof indexArrived>[1] | null = null;
      worker.onmessage = (ev: MessageEvent<ModelResponse>) => {
        const msg = ev.data;
        if (msg.kind === 'index') {
          if (holder && level && msg.id === id) holder.index = indexArrived(msg.index, level);
          level = null;
          worker.terminate();
          if (this.indexWorker === worker) this.indexWorker = null;
          return;
        }
        // The index could not be made: the level stays without one, and the worker's memory comes back.
        if (holder && msg.kind === 'error') {
          worker.terminate();
          if (this.indexWorker === worker) this.indexWorker = null;
          return;
        }
        if (!this.active || msg.id !== this.active.id) return;
        if (msg.kind === 'progress') {
          if (msg.bytes) loadReport(this.part.id, { kind: this.part.kind, done: msg.bytes[0], total: msg.bytes[1], unit: 'bytes' });
          this.active.onProgress?.({ label: say(msg.label), fraction: msg.fraction });
          return;
        }
        if (msg.kind === 'piece') {
          pieces.push(msg.buffer);
          afterFrame(() => worker.postMessage({ next: pieces.length } satisfies ModelNext));
          return;
        }
        const done = this.active;
        this.active = null;
        if (this.worker === worker) this.worker = null;
        if (msg.kind === 'done' && msg.holes) putTogether(msg.holes.map((h) => (h.holder ? h : { ...h, holder: msg })) as Hole[], pieces);
        // A level read whole: its worker goes on to make the surface index; otherwise it is done.
        if (msg.kind === 'done' && !msg.sameShape && msg.vertices.length > 0) {
          holder = { index: null };
          level = { vertices: msg.vertices, indices: msg.groundIndices, structureIndices: msg.structureIndices, waterIndices: msg.waterIndices, navIndices: msg.navIndices, plants: msg.plants };
          this.indexWorker?.terminate();
          this.indexWorker = worker;
        } else worker.terminate();
        if (msg.kind === 'error') done.reject(new Error(say(msg.message)));
        else {
          const parts = unpackParts(msg.parts, say);
          if (!msg.sameShape) rememberShape(msg.vertices, msg.shape);
          done.resolve({
            shape: msg.shape,
            ...(msg.sameShape ? { sameShape: true } : {}),
            vertices: msg.vertices,
            colours: msg.colours,
            uvs: msg.uvs,
            uvTiles: msg.uvTiles,
            tileRects: msg.tileRects,
            ...(msg.uvBlend ? { uvBlend: msg.uvBlend } : {}),
            atlas: msg.atlas,
            surface: msg.surface,
            ...(msg.env ? { env: msg.env } : {}),
            ...(msg.game ? { game: msg.game } : {}),
            ...(msg.says ? { says: msg.says } : {}),
            indices: msg.groundIndices,
            structureIndices: msg.structureIndices,
            ...(msg.structureGlass ? { structureGlass: msg.structureGlass } : {}),
            structureEdges: msg.structureEdges,
            waterIndices: msg.waterIndices,
            navIndices: msg.navIndices,
            triangles: msg.groundTriangles,
            structureTriangles: msg.structureTriangles,
            waterTriangles: msg.waterTriangles,
            sourceTriangles: msg.sourceGroundTriangles,
            sourceStructureTriangles: msg.sourceStructureTriangles,
            ...(msg.dropped ? { dropped: msg.dropped } : {}),
            error: msg.error,
            partNames: parts.names,
            partClasses: parts.classes,
            partReasons: parts.reasons,
            partRuns: msg.partRuns,
            partBounds: msg.partBounds,
            ...(msg.breakables ? { breakables: msg.breakables } : {}),
            bounds: msg.bounds,
        groundBand: msg.groundBand,
            ...(msg.plants ? { plants: msg.plants } : {}),
            ...(msg.plantTileRects ? { plantTileRects: msg.plantTileRects } : {}),
            ...(holder ? { lineIndex: holder } : {}),
          });
        }
      };
      worker.onerror = (ev) => {
        worker.terminate();
        if (this.worker === worker) this.worker = null;
        if (this.indexWorker === worker) this.indexWorker = null;
        // A worker at its level's index is done with its load: the load running now is another's.
        if (this.active?.id !== id) return;
        const done = this.active;
        this.active = null;
        done.reject(new Error(ev.message || say(message('data.modelLoader.crashed'))));
      };
      worker.postMessage({ id, file, targetTriangles, overrides, ...(only ? { only } : {}), ...(this.atlasMax ? { atlasMax: this.atlasMax } : {}), ...(surfaces ? { surfaces } : {}), ...(sameShapeAs ? { sameShapeAs } : {}) } satisfies ModelRequest);
    });
  }

  cancel(): void {
    if (this.active) {
      this.active.reject(new LoadCancelled(say(message('data.modelLoader.cancelled'))));
      this.active = null;
    }
    this.worker?.terminate();
    this.worker = null;
  }
}

export const modelLoader = new ModelLoader();

