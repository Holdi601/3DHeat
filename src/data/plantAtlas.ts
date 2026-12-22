import type { LevelPlants, PlantShape } from '../render/plants';

/**
 * The plants' textures in the level's atlas (`atlas.ts`): a textured shape's vertices go after the level's own into
 * the one `buildAtlas` call, so their images become cells of the same atlas (one texture for the level and every
 * kind, one bind group a pass, no texture switch between draws), and come back out as atlas UVs and tile numbers.
 * The model worker does it; these are its pure halves, testable without a canvas.
 */

/** The plants' textured shapes, each once (a shape may be several kinds' or several levels of one). */
export function texturedShapes(plants: LevelPlants | null | undefined): PlantShape[] {
  const out: PlantShape[] = [];
  const seen = new Set<PlantShape>();
  for (const k of plants?.kinds ?? []) {
    for (const s of k.lods) {
      if (seen.has(s) || !s.uvs || !s.imageOf) continue;
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

export interface JoinedUvs {
  uvs: Float32Array;
  imageOf: Int16Array;
  /** How many of the vertices are the level's (the shapes' follow, in `shapes` order). */
  level: number;
  shapes: PlantShape[];
}

/**
 * The level's UVs and images per vertex, then every textured shape's; null when neither has any. Without plant
 * textures the level's own arrays as they are (nothing copied).
 */
export function joinPlantUvs(
  uvs: Float32Array | null | undefined,
  imageOf: Int16Array | null | undefined,
  plants: LevelPlants | null | undefined,
): JoinedUvs | null {
  const shapes = texturedShapes(plants);
  const level = uvs && imageOf ? imageOf.length : 0;
  if (!shapes.length) return uvs && imageOf ? { uvs, imageOf, level, shapes } : null;
  const extra = shapes.reduce((a, s) => a + s.imageOf!.length, 0);
  const allUvs = new Float32Array((level + extra) * 2);
  const allImages = new Int16Array(level + extra);
  if (level) {
    allUvs.set(uvs!.subarray(0, level * 2));
    allImages.set(imageOf!);
  }
  let at = level;
  for (const s of shapes) {
    const n = s.imageOf!.length;
    allUvs.set(s.uvs!.subarray(0, n * 2), at * 2);
    allImages.set(s.imageOf!, at);
    at += n;
  }
  return { uvs: allUvs, imageOf: allImages, level, shapes };
}

/**
 * What the atlas made of the joined vertices, handed back: each textured shape its atlas UVs and its tile numbers
 * (when any tiles), the plants the tile table, and the level its own part (null UVs when it had none). With no atlas
 * (`built` null: no canvas, an image that will not decode) the shapes lose their UVs, which addressed the file's
 * images and mean nothing without it. Either way no shape keeps its `imageOf`.
 */
export function splitPlantUvs(
  built: { uvs: Float32Array; uvTiles: Uint16Array | null; tileRects: Float32Array | null } | null,
  joined: JoinedUvs | null,
  plants: LevelPlants | null | undefined,
): { uvs: Float32Array | null; uvTiles: Uint16Array | null } {
  const shapes = joined?.shapes ?? texturedShapes(plants);
  const level = joined?.level ?? 0;
  let at = level;
  let tiled = false;
  for (const s of shapes) {
    const n = s.imageOf!.length;
    delete s.imageOf;
    if (!built) {
      delete s.uvs;
      continue;
    }
    s.uvs = built.uvs.slice(at * 2, (at + n) * 2);
    const tiles = built.uvTiles?.subarray(at, at + n);
    if (tiles?.some((t) => t > 0)) {
      s.tiles = tiles.slice();
      tiled = true;
    }
    at += n;
  }
  if (plants && tiled && built?.tileRects) plants.tileRects = built.tileRects;
  if (!built || !level) return { uvs: null, uvTiles: null };
  if (!shapes.length) return { uvs: built.uvs, uvTiles: built.uvTiles };
  return { uvs: built.uvs.subarray(0, level * 2), uvTiles: built.uvTiles ? built.uvTiles.subarray(0, level) : null };
}
