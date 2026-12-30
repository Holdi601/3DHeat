import type { Level, ModelLevel } from './level';
import { samePlantGeometry } from './plants';

/**
 * A level's triangles swapped for others over the same vertices: what a new
 * simplification target changes (src/render/levelSimplify.ts).
 *
 * Uploading the whole level again for it - vertices, colours, the texture
 * atlas decoded anew - is the cost of loading the level, in one frame. Only the
 * index sets differ, so only they go up, a slice a frame, and the old ones are
 * drawn until all of the new have arrived.
 */

/** Indices a frame writes of a level's new index sets: 2M, 8 MB, a few milliseconds of copying. */
export const INDEX_SLICE = 2_000_000;

/** The index sets a simplification replaces. Water and the navigation mesh are never simplified. */
export interface LevelIndexSets {
  ground: Uint32Array;
  structure: Uint32Array;
  /** The structure set's last indices that are glass (`ModelLevel.structureGlass`). */
  glass: number;
  edges: Uint32Array;
}

/** A renderer that can swap a loaded level's index sets in over frames, keeping its vertices and texture. */
export interface LevelIndexUploader {
  setLevelIndices(sets: LevelIndexSets): void;
}

const NONE = new Uint32Array(0);

export function levelIndexSets(level: ModelLevel): LevelIndexSets {
  const structure = level.structureIndices ?? NONE;
  return { ground: level.indices, structure, glass: Math.min(structure.length, level.structureGlass ?? 0), edges: level.structureEdges ?? NONE };
}

/** Whether the index sets of two levels are the same arrays: only what is hidden of the placed kinds changed. */
export function sameIndexSets(a: Level | null, b: ModelLevel): boolean {
  return a?.kind === 'model' && a.indices === b.indices && a.structureIndices === b.structureIndices && a.structureEdges === b.structureEdges;
}

/** A renderer that can hide some of a loaded level's placed structures in the buffers it holds (`plantHides.ts`). */
export interface LevelPlantUploader {
  setLevelPlants(plants: ModelLevel['plants']): void;
}

/**
 * Whether `b` is `a` with other ground, structure or edge indices, or others of its placed structures hidden, and
 * everything else the GPU holds the same.
 */
export function onlyIndicesChanged(a: Level | null, b: Level | null): b is ModelLevel {
  if (!a || !b || a.kind !== 'model' || b.kind !== 'model') return false;
  return (
    a.vertices === b.vertices &&
    a.colours === b.colours &&
    a.uvs === b.uvs &&
    a.uvTiles === b.uvTiles &&
    a.tileRects === b.tileRects &&
    a.uvBlend === b.uvBlend &&
    a.atlas === b.atlas &&
    a.surface === b.surface &&
    a.waterIndices === b.waterIndices &&
    samePlantGeometry(a.plants, b.plants) &&
    a.plants?.tileRects === b.plants?.tileRects &&
    (a.plants !== b.plants || a.indices !== b.indices || a.structureIndices !== b.structureIndices || a.structureEdges !== b.structureEdges)
  );
}

/** A renderer that can put a level's new textures on the meshes it draws (`setLevelTextures`), the old drawn meanwhile. */
export interface LevelTextureUploader {
  /**
   * The same level with other textures (its atlas, surface atlas and the tiles' places in them; a level's surface
   * maps read at Full detail, `ui/panels/levelSurfaces.ts`): made beside the ones drawn, then put on the meshes
   * together with the tile table, the old ones let go. The level stays drawn all the while.
   */
  setLevelTextures(level: ModelLevel): void;
}

/** Whether `b` is `a` with only its textures changed: its atlas, surface atlas or tile places, everything else the same arrays. */
export function onlyTexturesChanged(a: Level | null, b: Level | null): b is ModelLevel {
  if (!a || !b || a.kind !== 'model' || b.kind !== 'model' || !a.atlas || !b.atlas) return false;
  return (
    a.vertices === b.vertices &&
    a.colours === b.colours &&
    a.uvs === b.uvs &&
    a.uvTiles === b.uvTiles &&
    a.uvBlend === b.uvBlend &&
    a.indices === b.indices &&
    a.structureIndices === b.structureIndices &&
    a.structureEdges === b.structureEdges &&
    a.waterIndices === b.waterIndices &&
    samePlantGeometry(a.plants, b.plants) &&
    !!a.tileRects === !!b.tileRects &&
    (a.atlas !== b.atlas || a.surface !== b.surface || a.tileRects !== b.tileRects || a.plants !== b.plants)
  );
}

/**
 * Index sets written into new buffers a budget at a time: `step` writes up to
 * `budget` indices through `write` (buffer, first index, the slice) and says
 * whether all of them are written. An empty set has no buffer (null).
 */
export class IndexUpload<B> {
  readonly buffers: (B | null)[];
  private set = 0;
  private at = 0;

  constructor(
    readonly sets: Uint32Array[],
    make: (count: number) => B,
  ) {
    this.buffers = sets.map((s) => (s.length ? make(s.length) : null));
  }

  get done(): boolean {
    return this.set >= this.sets.length;
  }

  step(write: (buffer: B, at: number, data: Uint32Array) => void, budget = INDEX_SLICE): boolean {
    while (budget > 0 && this.set < this.sets.length) {
      const src = this.sets[this.set];
      const buffer = this.buffers[this.set];
      if (buffer === null || this.at >= src.length) {
        this.set++;
        this.at = 0;
        continue;
      }
      const n = Math.min(budget, src.length - this.at);
      write(buffer, this.at, src.subarray(this.at, this.at + n));
      this.at += n;
      budget -= n;
    }
    return this.done;
  }
}
