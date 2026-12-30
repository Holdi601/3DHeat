/**
 * A level's placed things drawn instanced: trees and bushes by the hundred thousand, and a map's placed models (its
 * island tiles, rocks, buildings, wrecks), never melted into the level's triangle soup.
 *
 * A level file carries them as glTF `EXT_mesh_gpu_instancing` nodes (docs/model-levels.md, "Plants and placed
 * models"): one kind a node, its shapes finest first (the node's mesh, then `extras.lods`), and every placement's
 * spot, turn about +y and size. A kind may say where each of its shapes ends (`extras.lodDistances`: the distance, in
 * level units seen at `LOD_REF_FOCAL_PX`, past which the next coarser one takes over - the game's own LOD distances);
 * a kind without them takes the far shape under `PLANT_NEAR_PX` pixels. `modelParse.ts` reads them into
 * `LevelPlants` (`buildPlants`): sorted kind by kind into square patches of the map in Z-order, each kind's trees of
 * one patch one run of the instance buffer, called an entry, with the box its trees fill.
 *
 * Each frame only the entries are looked at, never the trees (`PlantPlan`): one out of view is left out, one whose
 * tallest tree would be under `PLANT_SKIP_PX` pixels too (the ground's own tint stands in for a forest that far off),
 * the rest take the shape their distance asks for, scaled by the level's detail (`PlantView.bias`: Full as the game
 * draws it - its own distances, the finest shape where a kind has none -, Simplified the coarsest, Automatic the
 * game's distances, shrunk while frames run late). A shape changes only once the distance is `LOD_HYSTERESIS` past its edge, so a camera
 * hovering at an edge does not make it flicker. Entries of one kind next to each other with the same answer become
 * one draw. The instance buffer is written once, when the level arrives, a slice a frame (`PLANT_UPLOAD_BYTES`);
 * nothing is written per frame.
 *
 * The shapes are lit by the level's own mesh shader (WebGL2 `MESH_FS`, WebGPU `fsMesh`, the native viewport's
 * `plants.wgsl`), so they follow the level's light, brightness, slice and distance cut like any other solid part.
 * A shape may carry the level's texture (`PlantShape.uvs`, its images packed into the level's atlas by the model
 * worker): drawn from it like a textured structure, a leaf card's empty corners cut out.
 *
 * A kind the file tags `extras.drawAs = "structure"` (a building, a wall, furniture) is drawn as the level's
 * structures are, not as a plant: see-through shells or solid with the "Shell faces" look, its glass see-through,
 * in the depth seal, the structure-depth target and the peeled layers that hide heat behind walls, and cut by the
 * slice like any wall. The kinds are sorted plants first (`LevelPlants.firstStructure`), so a frame's draws are
 * the plants' then the structures' (`PlantPlan.split`).
 */

/**
 * Floats per tree in the instance buffer: its placement as three rows of an affine matrix, (a00 a01 a02 x),
 * (a10 a11 a12 y), (a20 a21 a22 z): a shape's corner p lands at (row0.xyz . p + x, ...). A tree is turned about +y
 * and sized (`plantPlacement`); a placed model may be tilted and stretched as the map places it.
 */
export const PLANT_FLOATS = 12;
/** Where in a tree's floats its foot lies: x, y, z. */
export const PLANT_X = 3;
export const PLANT_Y = 7;
export const PLANT_Z = 11;

/** A tree's floats at (x, y, z), `size` times its shape, turned `turn` radians about +y (glTF's (0, sin a/2, 0, cos a/2)). */
export function plantPlacement(out: Float32Array, o: number, x: number, y: number, z: number, size: number, turn: number): void {
  const c = Math.cos(turn) * size;
  const s = Math.sin(turn) * size;
  out[o] = c;
  out[o + 1] = 0;
  out[o + 2] = s;
  out[o + 3] = x;
  out[o + 4] = 0;
  out[o + 5] = size;
  out[o + 6] = 0;
  out[o + 7] = y;
  out[o + 8] = -s;
  out[o + 9] = 0;
  out[o + 10] = c;
  out[o + 11] = z;
}
/** An entry whose tallest tree would be smaller than this many pixels is not drawn. */
export const PLANT_SKIP_PX = 2;
/** Below this many pixels a kind without its own distances takes its far shape. */
export const PLANT_NEAR_PX = 28;
/** Instance bytes written to the GPU a frame at most while a level's plants arrive. */
export const PLANT_UPLOAD_BYTES = 4 * 1024 * 1024;
/** Patches per side at most (a power of two): 4,096 patches. */
export const PLANT_MAX_GRID = 64;
/** Trees a patch should hold on average, which sets the grid on a smaller level. */
const TREES_PER_PATCH = 256;
/**
 * The focal length (pixels) at which `lodDistances` hold: a 1080-pixel-high view 60 degrees high, the game's own
 * screen. A bigger view (or a narrower one) sees a thing bigger, so it takes the finer shape farther out.
 */
export const LOD_REF_FOCAL_PX = 540 / Math.tan(Math.PI / 6);
/** How far past a shape's edge (a share of the distance) the distance must go before that shape changes. */
export const LOD_HYSTERESIS = 0.08;

/**
 * One shape of a kind: interleaved position + normal (6 floats a vertex), colour (3), triangles. All of a glTF
 * mesh's triangle primitives in one: their vertices one after the other, their triangles the solid ones first and
 * the glass (`alphaMode` BLEND, `isGlass`) last.
 */
export interface PlantShape {
  vertices: Float32Array;
  colours: Float32Array;
  indices: Uint32Array;
  /**
   * Texture coordinates, 2 floats a vertex: once the model worker has packed the atlas, into the level's atlas (a
   * tiled vertex's its image's own, see `tiles`), -1 where the vertex has no texture. Before, the file's own UVs
   * into the image `imageOf` names. Absent or null when no part of the shape is textured.
   */
  uvs?: Float32Array | null;
  /** Per vertex its tile number in the atlas (`ModelLevel.uvTiles`), 0 for an atlas UV; absent when none tiles. */
  tiles?: Uint16Array | null;
  /** Per vertex the file's image its UV is in, -1 none: what the worker packs; dropped once it has. */
  imageOf?: Int16Array | null;
  /** The last this-many indices are glass: a structure kind draws them see-through and seals no depth with them. */
  glass?: number;
  /** The file says no colour for any of it (no `COLOR_0`, no colour factor): its `colours` are only a stand-in grey. */
  bare?: boolean;
  /** Per vertex the breakable object it is of (one more than its place in `LevelPlants.breakables`), 0 none; of a kind placed once. */
  partOf?: Uint32Array | null;
}

export interface PlantKind {
  /** The kind as the file names it (`extras.kind`, else the node's name). */
  name: string;
  /** The finest shape's top at size 1 (from the foot). */
  height: number;
  /** The finest shape's lowest point and its reach sideways from the foot, at size 1 (0 when not given). */
  low?: number;
  reach?: number;
  /** Its shapes, finest first: at least one. */
  lods: PlantShape[];
  /**
   * Where each shape but the last ends: the distance in level units, seen at `LOD_REF_FOCAL_PX`, past which the
   * next takes over. Absent: the first shape down to `PLANT_NEAR_PX` pixels, then the second.
   */
  lodDistances?: number[] | null;
  /** Drawn as the level's structures are (`extras.drawAs = "structure"`), not as a plant. */
  structure?: boolean;
  /**
   * Its last shape is the extractor's own stand-in, not one of the game's (`extras.levels` names it, `STAND_IN_NAME`:
   * War Thunder's trees end in an 18-triangle "glyph" where the game draws a picture of the tree): drawn past the
   * game's last distance only under `PLANT_NEAR_PX` pixels, its last real shape till then (`pickShape`).
   */
  standIn?: boolean;
  /**
   * Its coarser shapes are the extractor's simplifications of the finest, not the game's own levels
   * (`extras.lodSource = "simplified"`: a baked level's structures cut into cells, each with simplified shapes):
   * Full draws the finest shape everywhere, so Full stays the level as baked, triangle for triangle.
   */
  madeLods?: boolean;
}

/** The name (`extras.levels`) of a last shape that is the extractor's stand-in, not one of the game's. */
export const STAND_IN_NAME = /^(glyph|impostor|stand-?in)$/i;

export interface LevelPlants {
  /** The kinds, those drawn as plants first, then those drawn as structures from `firstStructure` on. */
  kinds: PlantKind[];
  /** The first kind drawn as a structure (`PlantKind.structure`); `kinds.length` when none is. */
  firstStructure: number;
  /**
   * The repeating images' rectangles in the level's atlas, four floats each (`ModelLevel.tileRects`), for the
   * shapes' `tiles`: the plants' own copy, set by the model worker when a shape tiles. Absent when none does.
   */
  tileRects?: Float32Array | null;
  /** `PLANT_FLOATS` per tree, kind by kind, each kind's in patch order. */
  instances: Float32Array;
  count: number;
  /** Patches per side (a power of two), the grid's corner and a patch's side, in level units. */
  grid: number;
  minX: number;
  minZ: number;
  cell: number;
  /** Entries (a kind's trees in one patch), kind by kind, each kind's in patch order. */
  entries: number;
  /** Per entry: its kind, its first tree, its trees. */
  entryKind: Uint32Array;
  entryFirst: Uint32Array;
  entryCount: Uint32Array;
  /**
   * Per entry: the box its trees fill (min x y z, max x y z) and its biggest tree (level units: its height or its
   * width, whichever is more), for its size on screen.
   */
  entryBox: Float32Array;
  entryTall: Float32Array;
  /** The breakable objects' ids (`data/breakables.ts`) `treePart` and `PlantShape.partOf` count from 1. */
  breakables?: string[] | null;
  /** Per tree the breakable object it is, 0 none, in the order of `instances`. */
  treePart?: Uint32Array | null;
  /**
   * What a replay struck, taken out of the drawing (`plantHides.ts`): the parts (1-based), their trees and (first,
   * count) runs of the shared index buffer. Only on the level as drawn (`LevelDamage.drawn`).
   */
  hidden?: { parts: ReadonlySet<number>; trees: Uint32Array; runs: Uint32Array } | null;
}

/** Interleaves the low bits of x and z: the Z-order of a cell of the grid. */
export function morton(x: number, z: number): number {
  const spread = (v: number) => {
    v &= 0xffff;
    v = (v | (v << 8)) & 0x00ff00ff;
    v = (v | (v << 4)) & 0x0f0f0f0f;
    v = (v | (v << 2)) & 0x33333333;
    v = (v | (v << 1)) & 0x55555555;
    return v;
  };
  return (spread(x) | (spread(z) << 1)) >>> 0;
}

/** Patches per side for this many trees: enough that a patch holds a few hundred, at most `PLANT_MAX_GRID`. */
export function plantGrid(count: number): number {
  let n = 1;
  while (n < PLANT_MAX_GRID && n * n * TREES_PER_PATCH < count) n *= 2;
  return n;
}

/** A shape's highest and lowest point and its reach sideways from its foot. */
export function shapeExtent(s: PlantShape): { top: number; low: number; reach: number } {
  let top = -Infinity;
  let low = Infinity;
  let reach = 0;
  for (let i = 0; i + 2 < s.vertices.length; i += 6) {
    const y = s.vertices[i + 1];
    if (y > top) top = y;
    if (y < low) low = y;
    const r = Math.hypot(s.vertices[i], s.vertices[i + 2]);
    if (r > reach) reach = r;
  }
  return top >= low ? { top, low, reach } : { top: 0, low: 0, reach: 0 };
}

/**
 * The plants as the renderers take them: `trees` is `PLANT_FLOATS` per tree in any order, `kindOf` each tree's
 * kind, `partOfTree` its breakable object (`LevelPlants.treePart`). A counting sort by (kind, patch), then the entries and their boxes: linear in the trees, done once in the
 * model worker.
 */
export function buildPlants(given: PlantKind[], trees: Float32Array, givenKindOf: Uint16Array, partOfTree?: Uint32Array | null): LevelPlants {
  // The plants' kinds first, then the structures', each in file order: a frame's draws come out in that order.
  const order = given.map((_, i) => i).sort((a, b) => Number(!!given[a].structure) - Number(!!given[b].structure) || a - b);
  const kinds = order.map((i) => given[i]);
  const firstStructure = kinds.findIndex((k) => k.structure);
  const to = new Uint16Array(given.length);
  order.forEach((from, at) => (to[from] = at));
  const kindOf = order.every((from, at) => from === at) ? givenKindOf : givenKindOf.map((k) => to[Math.min(k, given.length - 1)]);
  const count = kindOf.length;
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    const x = trees[i * PLANT_FLOATS + PLANT_X];
    const z = trees[i * PLANT_FLOATS + PLANT_Z];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!count) minX = minZ = maxX = maxZ = 0;
  const grid = plantGrid(count);
  const patches = grid * grid;
  // A hair over the extent, so the furthest tree still falls in the last patch.
  const cell = (Math.max(maxX - minX, maxZ - minZ, 1e-3) / grid) * (1 + 1e-6);
  const key = new Uint32Array(count);
  const slots = kinds.length * patches;
  const counts = new Uint32Array(slots);
  for (let i = 0; i < count; i++) {
    const o = i * PLANT_FLOATS;
    const ix = Math.min(grid - 1, Math.max(0, Math.floor((trees[o + PLANT_X] - minX) / cell)));
    const iz = Math.min(grid - 1, Math.max(0, Math.floor((trees[o + PLANT_Z] - minZ) / cell)));
    const k = Math.min(kinds.length - 1, kindOf[i]);
    key[i] = k * patches + morton(ix, iz);
    counts[key[i]]++;
  }
  // Exclusive prefix sums: where each (kind, patch) begins; the slots with trees are the entries.
  const at = new Uint32Array(slots);
  const entryOf = new Int32Array(slots).fill(-1);
  let run = 0;
  let entries = 0;
  for (let s = 0; s < slots; s++) {
    at[s] = run;
    run += counts[s];
    if (counts[s]) entryOf[s] = entries++;
  }
  const entryKind = new Uint32Array(entries);
  const entryFirst = new Uint32Array(entries);
  const entryCount = new Uint32Array(entries);
  const entryBox = new Float32Array(entries * 6);
  const entryTall = new Float32Array(entries);
  for (let s = 0; s < slots; s++) {
    const e = entryOf[s];
    if (e < 0) continue;
    entryKind[e] = Math.floor(s / patches);
    entryFirst[e] = at[s];
    entryCount[e] = counts[s];
    entryBox.set([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], e * 6);
  }
  const ext = kinds.map((k) => {
    const x = shapeExtent(k.lods[0]);
    return { top: Math.max(k.height, x.top), low: Math.min(k.low ?? 0, x.low, 0), reach: Math.max(k.reach ?? 0, x.reach) };
  });
  const instances = new Float32Array(count * PLANT_FLOATS);
  const treePart = partOfTree?.some((q) => q > 0) ? new Uint32Array(count) : null;
  for (let i = 0; i < count; i++) {
    if (treePart) treePart[at[key[i]]] = partOfTree![i];
    const d = at[key[i]]++ * PLANT_FLOATS;
    const o = i * PLANT_FLOATS;
    for (let f = 0; f < PLANT_FLOATS; f++) instances[d + f] = trees[o + f];
    const e = entryOf[key[i]];
    const x = ext[Math.floor(key[i] / patches)];
    const b = e * 6;
    // The shape's box (reach sideways, low to top) placed: its centre moved, its half sides through |rows|.
    const hy = (x.top - x.low) / 2;
    const cy = (x.top + x.low) / 2;
    for (let a = 0; a < 3; a++) {
      const r = o + a * 4;
      const c = trees[r + 1] * cy + trees[r + 3];
      const h = (Math.abs(trees[r]) + Math.abs(trees[r + 2])) * x.reach + Math.abs(trees[r + 1]) * hy;
      if (c - h < entryBox[b + a]) entryBox[b + a] = c - h;
      if (c + h > entryBox[b + 3 + a]) entryBox[b + 3 + a] = c + h;
    }
    // Its size: the shape's height along its own up or its width across, as placed, whichever is more. A house is
    // wider than tall: by its height alone a town's houses seen from 1.7 km were under `PLANT_SKIP_PX` and left out.
    const across = 2 * x.reach * Math.max(Math.hypot(trees[o], trees[o + 4], trees[o + 8]), Math.hypot(trees[o + 2], trees[o + 6], trees[o + 10]));
    const tall = Math.max((x.top - x.low) * Math.hypot(trees[o + 1], trees[o + 5], trees[o + 9]), across);
    if (tall > entryTall[e]) entryTall[e] = tall;
  }
  return { kinds, firstStructure: firstStructure < 0 ? kinds.length : firstStructure, instances, count, grid, minX, minZ, cell, entries, entryKind, entryFirst, entryCount, entryBox, entryTall, ...(treePart ? { treePart } : {}) };
}

/** Every tree's kind, in the order of `instances`: what `buildPlants` was given, read back from the entries. */
export function plantKindOf(p: LevelPlants): Uint16Array {
  const out = new Uint16Array(p.count);
  for (let e = 0; e < p.entries; e++) out.fill(p.entryKind[e], p.entryFirst[e], p.entryFirst[e] + p.entryCount[e]);
  return out;
}

/**
 * The same plants put elsewhere (a level turned, sized, moved under other data): `rows` changes a copy of the
 * placements in place, `shape` (when the shapes change too) a copy of each shape; sorted into patches anew.
 */
export function changedPlants(p: LevelPlants, rows: (trees: Float32Array) => void, shape?: (s: PlantShape) => void): LevelPlants {
  const trees = p.instances.slice();
  rows(trees);
  let kinds = p.kinds;
  if (shape) {
    const made = new Map<PlantShape, PlantShape>();
    const of = (s: PlantShape): PlantShape => {
      let c = made.get(s);
      if (!c) {
        made.set(s, (c = { ...s, vertices: s.vertices.slice(), indices: s.indices.slice() }));
        shape(c);
      }
      return c;
    };
    kinds = p.kinds.map((k) => ({ ...k, lods: k.lods.map(of) }));
  }
  const out = buildPlants(kinds, trees, plantKindOf(p), p.treePart);
  return { ...out, ...(p.tileRects ? { tileRects: p.tileRects } : {}), ...(p.breakables ? { breakables: p.breakables } : {}) };
}

/** Whether `b` is `a` in all the GPU holds of its shapes and trees: at most its tiles' places in the atlas and what is hidden differ. */
export function samePlantGeometry(a: LevelPlants | null | undefined, b: LevelPlants | null | undefined): boolean {
  return a === b || (!a && !b) || (!!a && !!b && a.kinds === b.kinds && a.instances === b.instances);
}

/** The same shapes and trees with the tiles' places in another atlas (`onlyTexturesChanged`); itself where nothing tiles. */
export function retiledPlants<P extends LevelPlants | null | undefined>(p: P, tileRects: Float32Array | null | undefined): P {
  return p?.tileRects && tileRects ? { ...p, tileRects } : p;
}

/** Each shape once: several kinds, or several levels of one, may share it. */
export function distinctShapes(p: LevelPlants | null | undefined): PlantShape[] {
  return [...new Set(p?.kinds.flatMap((k) => k.lods) ?? [])];
}

/** A level's box with its placed structures' in it; a box of nothing (no vertex) is theirs alone. */
export function withPlaced<B extends { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }>(b: B, p: LevelPlants | null | undefined): B {
  const out = { ...b };
  // No vertex of its own: the plants count too, or there would be no box at all.
  const none = !(b.maxX >= b.minX);
  for (let e = 0; e < (p?.entries ?? 0); e++) {
    if (!none && p!.entryKind[e] < p!.firstStructure) continue;
    const o = e * 6;
    const q = p!.entryBox;
    out.minX = Math.min(out.minX, q[o]);
    out.minY = Math.min(out.minY, q[o + 1]);
    out.minZ = Math.min(out.minZ, q[o + 2]);
    out.maxX = Math.max(out.maxX, q[o + 3]);
    out.maxY = Math.max(out.maxY, q[o + 4]);
    out.maxZ = Math.max(out.maxZ, q[o + 5]);
  }
  return out;
}

/** Whether any shape of the plants is drawn from the atlas: some vertex with a UV or a tile. */
export function plantsTextured(p: LevelPlants | null | undefined): boolean {
  if (!p) return false;
  for (const k of p.kinds) {
    for (const s of k.lods) {
      if (s.tiles?.some((t) => t > 0)) return true;
      if (s.uvs) for (let i = 0; i < s.uvs.length; i += 2) if (s.uvs[i] >= 0) return true;
    }
  }
  return false;
}

/** Whether any kind of the plants is drawn as a structure. */
export function plantStructures(p: LevelPlants | null | undefined): boolean {
  return !!p && p.firstStructure < p.kinds.length;
}

/** The GPU bytes of a level's plants: the instances and every shape. */
export function plantBytes(p: LevelPlants): number {
  let b = p.instances.byteLength;
  const seen = new Set<PlantShape>();
  for (const k of p.kinds) {
    for (const s of k.lods) {
      if (seen.has(s)) continue;
      seen.add(s);
      b += s.vertices.byteLength + s.colours.byteLength + s.indices.byteLength + (s.uvs?.byteLength ?? 0) + (s.tiles?.byteLength ?? 0) * 2;
    }
  }
  return b;
}

/** Triangles of a kind's shapes, finest first. */
export function shapeTriangles(k: PlantKind): number[] {
  return k.lods.map((s) => s.indices.length / 3);
}

/** How a frame sees the world, for the size of a tree on screen: one of the two is non-zero. */
export interface PlantView {
  /** Camera position. */
  camera: ArrayLike<number>;
  /** Focal length in pixels (perspective), else 0. */
  focalPx: number;
  /** World size of a pixel (orthographic), else 0. */
  orthoPx: number;
  /**
   * The level's detail (`levelDetail.ts`): distances are seen as if this many times nearer. 1 the game's own,
   * `Infinity` the finest shape wherever drawn (Full detail), 0 the coarsest (Simplified). Unset: 1.
   */
  bias?: number;
  /** Plan the kinds drawn as plants (the plants switch); unset: yes. */
  plants?: boolean;
  /** Plan the kinds drawn as structures (their faces or their edges shown); unset: yes. */
  structures?: boolean;
}

/** The pixel scale of a projection (`FrameParams.proj`, column-major) at a viewport `height` pixels high. */
export function plantPixels(proj: ArrayLike<number>, height: number, perspective: boolean): { focalPx: number; orthoPx: number } {
  const sy = Math.abs(proj[5]) || 1;
  return perspective ? { focalPx: (sy * height) / 2, orthoPx: 0 } : { focalPx: 0, orthoPx: 2 / (sy * Math.max(1, height)) };
}

/**
 * The shape of a kind at a distance seen as `seen` level units at `LOD_REF_FOCAL_PX` (and `px` pixels tall): the
 * first whose distance it is within, else the last. `was` is the shape it had: a change needs `LOD_HYSTERESIS` more.
 */
export function pickShape(k: PlantKind, seen: number, px: number, was: number): number {
  const last = k.lods.length - 1;
  if (last <= 0) return 0;
  const pick = (d: number, p: number): number => {
    const ds = k.lodDistances;
    if (ds && ds.length) {
      for (let i = 0; i < last && i < ds.length; i++) if (d < ds[i]) return i;
      // Past the game's last distance the game draws its own picture of the thing (a tree's impostor); the
      // extractor's stand-in for it only once the thing is small on screen, its last real shape till then.
      return Math.min(last, ds.length) === last && k.standIn && p >= PLANT_NEAR_PX ? last - 1 : Math.min(last, ds.length);
    }
    return p >= PLANT_NEAR_PX ? 0 : 1;
  };
  const now = pick(seen, px);
  if (was < 0 || was > last || now === was) return now;
  // Finer than it was: only once well inside; coarser: only once well outside.
  const h = now < was ? 1 + LOD_HYSTERESIS : 1 / (1 + LOD_HYSTERESIS);
  const again = pick(seen * h, px / h);
  return now < was ? Math.max(again, now) : Math.min(again, now);
}

/**
 * This frame's draws, rebuilt in place: `list` holds (kind, shape (0 the finest), first tree, trees) four ints a
 * draw, `draws` of them; `trees` how many trees they draw, `triangles` how many triangles. The draws before `split`
 * are of kinds drawn as plants, those from it on of kinds drawn as structures (`LevelPlants.firstStructure`).
 */
export class PlantPlan {
  list = new Int32Array(256 * 4);
  draws = 0;
  split = 0;
  trees = 0;
  triangles = 0;
  /** Each entry's shape last frame (-1 not drawn), for the hysteresis. */
  private shape = new Int8Array(0);
  private plants: LevelPlants | null = null;

  private push(kind: number, shape: number, first: number, n: number, tris: number): void {
    if (n <= 0) return;
    if ((this.draws + 1) * 4 > this.list.length) {
      const grown = new Int32Array(this.list.length * 2);
      grown.set(this.list);
      this.list = grown;
    }
    const o = this.draws * 4;
    this.list[o] = kind;
    this.list[o + 1] = shape;
    this.list[o + 2] = first;
    this.list[o + 3] = n;
    this.draws++;
    this.trees += n;
    this.triangles += n * tris;
  }

  /**
   * Entry by entry: out of view (`planes`, six of `frustumPlanes`), or its tallest tree under `PLANT_SKIP_PX`, left
   * out; else the shape its distance asks for (`pickShape`). Then entries of one kind in a row with one answer, one
   * draw.
   */
  plan(p: LevelPlants, planes: Float32Array | null, view: PlantView): void {
    this.draws = 0;
    this.split = 0;
    this.trees = 0;
    this.triangles = 0;
    const wantPlants = view.plants !== false;
    const wantStructures = view.structures !== false;
    const first = p.firstStructure ?? p.kinds.length;
    if (this.plants !== p || this.shape.length !== p.entries) {
      this.plants = p;
      this.shape = new Int8Array(p.entries).fill(-1);
    }
    const cx = view.camera[0];
    const cy = view.camera[1];
    const cz = view.camera[2];
    const bias = view.bias ?? 1;
    const box = p.entryBox;
    const tris = p.kinds.map(shapeTriangles);
    // The open run: its kind, its shape, its first tree, the end of its trees; shape -1 none.
    let rk = -1;
    let rs = -1;
    let rFirst = 0;
    let rEnd = 0;
    for (let e = 0; e < p.entries; e++) {
      const k = p.entryKind[e];
      const b = e * 6;
      let s = -1;
      const wanted = k < first ? wantPlants : wantStructures;
      if (wanted && !(planes && outside(planes, box[b], box[b + 1], box[b + 2], box[b + 3], box[b + 4], box[b + 5]))) {
        const tall = p.entryTall[e];
        let px: number;
        let seen: number;
        if (view.focalPx > 0) {
          const dx = Math.max(box[b] - cx, 0, cx - box[b + 3]);
          const dy = Math.max(box[b + 1] - cy, 0, cy - box[b + 4]);
          const dz = Math.max(box[b + 2] - cz, 0, cz - box[b + 5]);
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
          px = d < 1e-6 ? Infinity : (tall * view.focalPx) / d;
          seen = (d * LOD_REF_FOCAL_PX) / view.focalPx;
        } else {
          px = view.orthoPx > 0 ? tall / view.orthoPx : Infinity;
          seen = view.orthoPx * LOD_REF_FOCAL_PX;
        }
        if (px >= PLANT_SKIP_PX) {
          const kind = p.kinds[k];
          // Full (Infinity): the game's own distances where the kind has them, as the game draws it; its finest
          // shape where it has none, or where its coarser shapes are the extractor's simplifications.
          s =
            bias === Infinity
              ? kind.lodDistances?.length && !kind.madeLods
                ? pickShape(kind, seen, px, this.shape[e])
                : 0
              : bias <= 0
                ? kind.lods.length - 1
                : pickShape(kind, seen / bias, px * bias, this.shape[e]);
        }
      }
      this.shape[e] = s;
      const at = p.entryFirst[e];
      if (s >= 0 && k === rk && s === rs && at === rEnd) {
        rEnd += p.entryCount[e];
        continue;
      }
      if (rs >= 0) this.push(rk, rs, rFirst, rEnd - rFirst, tris[rk][rs]);
      // Entries come kind by kind, the plants' kinds first: the draws before the first structure's are the plants'.
      if (s >= 0 && k < first) this.split = this.draws + 1;
      rk = k;
      rs = s;
      rFirst = at;
      rEnd = at + p.entryCount[e];
    }
    if (rs >= 0) this.push(rk, rs, rFirst, rEnd - rFirst, tris[rk][rs]);
  }
}

function outside(planes: Float32Array, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): boolean {
  for (let i = 0; i + 3 < planes.length; i += 4) {
    const a = planes[i];
    const b = planes[i + 1];
    const c = planes[i + 2];
    const d = planes[i + 3];
    if (a * (a >= 0 ? x1 : x0) + b * (b >= 0 ? y1 : y0) + c * (c >= 0 ? z1 : z0) + d < 0) return true;
  }
  return false;
}

/** Words a (kind, shape) pair takes in `plantShapes().spans`: its first index, its solid indices, its glass indices. */
export const PLANT_SPAN = 3;

/** The one set of buffers a backend makes of the plants' shapes (`plantShapes`). */
export interface PlantShapes {
  /** Position + normal, 6 floats a vertex. */
  vertices: Float32Array;
  /** 3 floats a vertex. */
  colours: Float32Array;
  /** 2 floats a vertex, -1 where untextured; null when no shape has a texture. */
  uvs: Float32Array | null;
  /** A tile number a vertex (`PlantShape.tiles`); null when no shape tiles. */
  tiles: Uint32Array | null;
  /** Every shape's indices, offset to the shared vertices; a shape's solid triangles, then its glass. */
  indices: Uint32Array;
  /** `PLANT_SPAN` words a (kind, shape): first index, solid index count, glass index count. Kind `k`'s from pair `kindAt[k]`. */
  spans: Uint32Array;
  kindAt: Uint32Array;
}

/**
 * Where each shape lies in the one vertex, colour, UV, tile and index buffer a backend makes of them: `spans`
 * `PLANT_SPAN` words a (kind, shape) - first index, solid index count, glass index count, indices already offset to
 * the shared vertex buffer - kind `k`'s from pair `kindAt[k]`. A draw of (kind, shape) reads pair `kindAt[kind] + shape`.
 */
export function plantShapes(p: LevelPlants): PlantShapes {
  let nv = 0;
  let ni = 0;
  const shapes: PlantShape[] = [];
  const seen = new Set<PlantShape>();
  let pairs = 0;
  let anyUv = false;
  let anyTile = false;
  for (const k of p.kinds) {
    pairs += k.lods.length;
    for (const s of k.lods) {
      if (seen.has(s)) continue;
      seen.add(s);
      shapes.push(s);
      nv += s.vertices.length / 6;
      ni += s.indices.length;
      anyUv ||= !!s.uvs;
      anyTile ||= !!s.tiles;
    }
  }
  const vertices = new Float32Array(nv * 6);
  const colours = new Float32Array(nv * 3);
  const uvs = anyUv ? new Float32Array(nv * 2).fill(-1) : null;
  const tiles = anyTile ? new Uint32Array(nv) : null;
  const indices = new Uint32Array(ni);
  const placed = new Map<PlantShape, [number, number, number]>();
  let v = 0;
  let i = 0;
  for (const s of shapes) {
    const n = s.vertices.length / 6;
    vertices.set(s.vertices, v * 6);
    colours.set(s.colours.subarray(0, n * 3), v * 3);
    if (uvs && s.uvs) uvs.set(s.uvs.subarray(0, n * 2), v * 2);
    if (tiles && s.tiles) tiles.set(s.tiles.subarray(0, n), v);
    for (let j = 0; j < s.indices.length; j++) indices[i + j] = s.indices[j] + v;
    const glass = Math.min(s.glass ?? 0, s.indices.length);
    placed.set(s, [i, s.indices.length - glass, glass]);
    v += n;
    i += s.indices.length;
  }
  const spans = new Uint32Array(pairs * PLANT_SPAN);
  const kindAt = new Uint32Array(p.kinds.length);
  let at = 0;
  p.kinds.forEach((k, n) => {
    kindAt[n] = at;
    for (const s of k.lods) spans.set(placed.get(s)!, (at++) * PLANT_SPAN);
  });
  return { vertices, colours, uvs, tiles, indices, spans, kindAt };
}

/**
 * WebGPU's vertex stages, for a module that has the level's mesh shader (`MESH_WGSL`) - or, for `vsPeelPlant`, its
 * peel shader (`PEEL_WGSL`) - before it: the shape's corner placed by its tree's rows (`PLANT_FLOATS`). The colour,
 * UV and tile go through the level's stand-ins (`meshColour`, `meshUv`, `meshTile`: a level whose shapes have no
 * texture binds a few bytes for the UVs and tiles, and the `backed` flags say so). Every plant pipeline takes the
 * same five vertex buffers: shape (0, 1), colour (2), UV (3), tile (4), tree (5, 6, 7).
 */
export const PLANT_WGSL_VS = /* wgsl */ `
@vertex
fn vsPlant(
  @location(0) position : vec3<f32>,
  @location(1) normal : vec3<f32>,
  @location(2) colour : vec3<f32>,
  @location(3) uv : vec2<f32>,
  @location(4) tile : u32,
  @location(5) row0 : vec4<f32>,
  @location(6) row1 : vec4<f32>,
  @location(7) row2 : vec4<f32>,
) -> MeshOut {
  var out : MeshOut;
  let world = vec3<f32>(dot(row0.xyz, position) + row0.w, dot(row1.xyz, position) + row1.w, dot(row2.xyz, position) + row2.w);
  // Through the same rows and made unit again: exact for a turn and an even size, close for a stretched rock.
  out.normal = normalize(vec3<f32>(dot(row0.xyz, normal), dot(row1.xyz, normal), dot(row2.xyz, normal)) + vec3<f32>(0.0, 1e-6, 0.0));
  out.world = world;
  out.colour = meshColour(colour);
  out.uv = meshUv(uv);
  out.tile = meshTile(tile);
  out.pos = u.viewProj * vec4<f32>(world, 1.0);
  return out;
}
`;

/**
 * The edge lines' vertex stage for the kinds drawn as structures (`plantEdges.ts`), after `WIRE_WGSL`: `vsWire` with
 * the corner placed by its tree's rows. Two vertex buffers: shape (0), tree (5, 6, 7).
 */
export const WIRE_PLANT_WGSL_VS = /* wgsl */ `
@vertex
fn vsWirePlant(
  @location(0) position : vec3<f32>,
  @location(5) row0 : vec4<f32>,
  @location(6) row1 : vec4<f32>,
  @location(7) row2 : vec4<f32>,
) -> WireOut {
  return vsWire(vec3<f32>(dot(row0.xyz, position) + row0.w, dot(row1.xyz, position) + row1.w, dot(row2.xyz, position) + row2.w));
}
`;

/** The peeled layers' vertex stage for the kinds drawn as structures (after `PEEL_WGSL`). */
export const PEEL_PLANT_WGSL_VS = /* wgsl */ `
@vertex
fn vsPeelPlant(
  @location(0) position : vec3<f32>,
  @location(3) uv : vec2<f32>,
  @location(4) tile : u32,
  @location(5) row0 : vec4<f32>,
  @location(6) row1 : vec4<f32>,
  @location(7) row2 : vec4<f32>,
) -> PeelOut {
  var out : PeelOut;
  out.world = vec3<f32>(dot(row0.xyz, position) + row0.w, dot(row1.xyz, position) + row1.w, dot(row2.xyz, position) + row2.w);
  out.pos = u.viewProj * vec4<f32>(out.world, 1.0);
  out.uv = meshUv(uv);
  out.tile = meshTile(tile);
  return out;
}
`;
