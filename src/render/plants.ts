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
 * one draw. A patch of many triangles that reaches from near to far or out of view is gone through tree by tree: on a
 * 400 km map a patch is kilometres wide (`REFINE_TRIANGLES`).
 * The instance buffer is written once, when the level arrives, a slice a frame (`PLANT_UPLOAD_BYTES`);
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

import { thinKind } from './plantThin';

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
  /**
   * Its last this-many shapes are its last own one thinned out for far away, made by the viewer (`plantThin.ts`);
   * their distances follow the file's in `lodDistances`.
   */
  thinned?: number;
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
  /**
   * Per kind its finest shape's top, low and reach, as `buildPlants` boxed its trees: worked out again from every
   * vertex on the page, the first picture with a level's plants took 95 ms longer.
   */
  extents?: Float64Array;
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

/** `LevelPlants.extents` of these kinds. */
function kindExtents(kinds: readonly PlantKind[]): Float64Array {
  const out = new Float64Array(kinds.length * 3);
  kinds.forEach((k, n) => {
    const x = shapeExtent(k.lods[0]);
    out.set([Math.max(k.height, x.top), Math.min(k.low ?? 0, x.low, 0), Math.max(k.reach ?? 0, x.reach)], n * 3);
  });
  return out;
}

/** Cells per side the trees are put in order by (`placeOrder`): 1,024, on a 400 km map under half a kilometre. */
const ORDER_BITS = 10;

/**
 * The trees in Z-order of the map, so those of one patch lie in its buffer run beside those next to them on the
 * ground: where a patch is drawn tree by tree (`PlantPlan`), neighbours with one shape are one draw. A counting sort.
 */
function placeOrder(trees: Float32Array, count: number, minX: number, minZ: number, side: number): Uint32Array {
  const n = 1 << ORDER_BITS;
  const at = new Uint32Array(n * n + 1);
  const key = new Uint32Array(count);
  const f = n / side;
  for (let i = 0; i < count; i++) {
    const ix = Math.min(n - 1, Math.max(0, Math.floor((trees[i * PLANT_FLOATS + PLANT_X] - minX) * f)));
    const iz = Math.min(n - 1, Math.max(0, Math.floor((trees[i * PLANT_FLOATS + PLANT_Z] - minZ) * f)));
    key[i] = morton(ix, iz);
    at[key[i] + 1]++;
  }
  for (let k = 0; k < n * n; k++) at[k + 1] += at[k];
  const out = new Uint32Array(count);
  for (let i = 0; i < count; i++) out[at[key[i]]++] = i;
  return out;
}

/**
 * The plants as the renderers take them: `trees` is `PLANT_FLOATS` per tree in any order, `kindOf` each tree's
 * kind, `partOfTree` its breakable object (`LevelPlants.treePart`). A counting sort by (kind, patch), then the entries and their boxes: linear in the trees, done once in the
 * model worker.
 */
export function buildPlants(fromFile: PlantKind[], trees: Float32Array, givenKindOf: Uint16Array, partOfTree?: Uint32Array | null): LevelPlants {
  // A wood's last shape thinned out for far away (`plantThin.ts`), by the size its first trees are placed at.
  const size = new Float64Array(fromFile.length);
  const sized = new Uint32Array(fromFile.length);
  for (let i = 0; i < givenKindOf.length; i++) {
    const k = givenKindOf[i];
    if (sized[k] >= 64) continue;
    const o = i * PLANT_FLOATS;
    sized[k]++;
    size[k] += Math.hypot(trees[o], trees[o + 4], trees[o + 8]);
  }
  const given = fromFile.map((k, i) => (sized[i] ? thinKind(k, size[i] / sized[i]) : k));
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
  const extents = kindExtents(kinds);
  const ext = kinds.map((_, n) => ({ top: extents[n * 3], low: extents[n * 3 + 1], reach: extents[n * 3 + 2] }));
  const instances = new Float32Array(count * PLANT_FLOATS);
  const beside = placeOrder(trees, count, minX, minZ, cell * grid);
  const treePart = partOfTree?.some((q) => q > 0) ? new Uint32Array(count) : null;
  for (let n = 0; n < count; n++) {
    const i = beside[n];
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
  return { kinds, firstStructure: firstStructure < 0 ? kinds.length : firstStructure, instances, count, grid, minX, minZ, cell, entries, entryKind, entryFirst, entryCount, entryBox, entryTall, extents, ...(treePart ? { treePart } : {}) };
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
  const all = k.lods.length - 1;
  if (all <= 0) return 0;
  // Its last own shape; the thinned ones behind it go by the distance alone.
  const last = all - (k.thinned ?? 0);
  const pick = (d: number, p: number): number => {
    const ds = k.lodDistances;
    if (ds && ds.length) {
      if (last < all && d >= ds[last]) {
        let i = last + 1;
        while (i < all && d >= ds[i]) i++;
        return i;
      }
      for (let i = 0; i < last && i < ds.length; i++) if (d < ds[i]) return i;
      // Past the game's last distance the game draws its own picture of the thing (a tree's impostor); the
      // extractor's stand-in for it only once the thing is small on screen, its last real shape till then.
      return Math.min(last, ds.length) === last && k.standIn && p >= PLANT_NEAR_PX ? last - 1 : Math.min(last, ds.length);
    }
    return p >= PLANT_NEAR_PX ? 0 : 1;
  };
  const now = pick(seen, px);
  if (was < 0 || was > all || now === was) return now;
  // Finer than it was: only once well inside; coarser: only once well outside.
  const h = now < was ? 1 + LOD_HYSTERESIS : 1 / (1 + LOD_HYSTERESIS);
  const again = pick(seen * h, px / h);
  return now < was ? Math.max(again, now) : Math.min(again, now);
}

/** Entries of one kind next to each other looked at as one first: out of view or too small together, one test. */
const BLOCK = 32;
/**
 * Triangles an entry must be about to draw before its trees are looked at one by one: a patch of a big map is
 * kilometres wide, and the shape its nearest tree asks for drawn for all of it was 30M triangles at once on a 400 km
 * forest (an IL-2 map's blocks of 100 m have 40k triangles up to 350 m).
 */
const REFINE_TRIANGLES = 50_000;

/** What a level's plan needs that does not change with the camera, made once. */
interface PlanData {
  tris: number[][];
  /** Per kind its finest shape's top, low and reach, as `buildPlants` boxes a tree. */
  ext: { mid: number; half: number; reach: number }[];
  /** Blocks of `BLOCK` entries at most, of one kind: first entry, the union of their boxes, their biggest tree. */
  blockFirst: Uint32Array;
  blockBox: Float32Array;
  blockTall: Float32Array;
}

const planData = new WeakMap<Float32Array, PlanData>();

function dataOf(p: LevelPlants): PlanData {
  const had = planData.get(p.entryBox);
  if (had) return had;
  const firsts: number[] = [];
  for (let e = 0; e < p.entries; e++) if (!firsts.length || e - firsts[firsts.length - 1] >= BLOCK || p.entryKind[e] !== p.entryKind[e - 1]) firsts.push(e);
  const n = firsts.length;
  const blockBox = new Float32Array(n * 6);
  const blockTall = new Float32Array(n);
  for (let b = 0; b < n; b++) {
    const o = b * 6;
    blockBox.set([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], o);
    for (let e = firsts[b], end = firsts[b + 1] ?? p.entries; e < end; e++) {
      for (let a = 0; a < 3; a++) {
        blockBox[o + a] = Math.min(blockBox[o + a], p.entryBox[e * 6 + a]);
        blockBox[o + 3 + a] = Math.max(blockBox[o + 3 + a], p.entryBox[e * 6 + 3 + a]);
      }
      blockTall[b] = Math.max(blockTall[b], p.entryTall[e]);
    }
  }
  const extents = p.extents ?? kindExtents(p.kinds);
  const out: PlanData = {
    tris: p.kinds.map(shapeTriangles),
    ext: p.kinds.map((_, n) => {
      const [top, low, reach] = extents.subarray(n * 3, n * 3 + 3);
      return { mid: (top + low) / 2, half: (top - low) / 2, reach };
    }),
    blockFirst: Uint32Array.from([...firsts, p.entries]),
    blockBox,
    blockTall,
  };
  planData.set(p.entryBox, out);
  return out;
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
  /** Each entry's shape last frame (-1 not drawn), for the hysteresis; and each tree's, once an entry is drawn tree by tree. */
  private shape = new Int8Array(0);
  private treeShape: Int8Array | null = null;
  /** Blocks whose entries were all left out last frame (their `shape` is -1 already). */
  private blockOff = new Uint8Array(0);
  private box: Float32Array | null = null;
  // This frame's view.
  private cx = 0;
  private cy = 0;
  private cz = 0;
  private view: PlantView = { camera: [0, 0, 0], focalPx: 0, orthoPx: 0 };
  // The open run: its kind, its shape (-1 none), its first tree, the end of its trees, its shape's triangles.
  private rk = -1;
  private rs = -1;
  private rFirst = 0;
  private rEnd = 0;
  private rTris = 0;
  private first = 0;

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

  /** `n` trees from `first` of a kind with shape `s`: on to the open run, or a new one. */
  private take(k: number, s: number, first: number, n: number, tris: number): void {
    if (k === this.rk && s === this.rs && first === this.rEnd) {
      this.rEnd += n;
      return;
    }
    this.close();
    // Entries come kind by kind, the plants' kinds first: the draws before the first structure's are the plants'.
    if (k < this.first) this.split = this.draws + 1;
    this.rk = k;
    this.rs = s;
    this.rFirst = first;
    this.rEnd = first + n;
    this.rTris = tris;
  }

  private close(): void {
    if (this.rs >= 0) this.push(this.rk, this.rs, this.rFirst, this.rEnd - this.rFirst, this.rTris);
    this.rs = -1;
  }

  /** The distance from the camera to a box, or with `far` to its farthest corner. */
  private distance(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, far = false): number {
    const { cx, cy, cz } = this;
    const dx = far ? Math.max(Math.abs(cx - x0), Math.abs(cx - x1)) : Math.max(x0 - cx, 0, cx - x1);
    const dy = far ? Math.max(Math.abs(cy - y0), Math.abs(cy - y1)) : Math.max(y0 - cy, 0, cy - y1);
    const dz = far ? Math.max(Math.abs(cz - z0), Math.abs(cz - z1)) : Math.max(z0 - cz, 0, cz - z1);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  /** The shape at distance `d` of something `tall`, -1 for too small to draw; `was` the one it had. */
  private at(kind: PlantKind, d: number, tall: number, was: number): number {
    const v = this.view;
    let px: number;
    let seen: number;
    if (v.focalPx > 0) {
      px = d < 1e-6 ? Infinity : (tall * v.focalPx) / d;
      seen = (d * LOD_REF_FOCAL_PX) / v.focalPx;
    } else {
      px = v.orthoPx > 0 ? tall / v.orthoPx : Infinity;
      seen = v.orthoPx * LOD_REF_FOCAL_PX;
    }
    if (px < PLANT_SKIP_PX) return -1;
    const bias = v.bias ?? 1;
    // Full (Infinity): the game's own distances where the kind has them, as the game draws it; its finest
    // shape where it has none, or where its coarser shapes are the extractor's simplifications.
    if (bias === Infinity) return kind.lodDistances?.length && !kind.madeLods ? pickShape(kind, seen, px, was) : 0;
    if (bias <= 0) return Math.max(kind.lods.length - 1 - (kind.thinned ?? 0), pickShape(kind, seen, px, was));
    return pickShape(kind, seen / bias, px * bias, was);
  }

  /**
   * Entry by entry: out of view (`planes`, six of `frustumPlanes`), or its tallest tree under `PLANT_SKIP_PX`, left
   * out; else the shape its distance asks for (`pickShape`). An entry of many triangles whose near and far ends ask
   * for different shapes, or that is only partly in view, is gone through tree by tree instead (`refine`). Then trees
   * of one kind in a row with one answer, one draw.
   */
  plan(p: LevelPlants, planes: Float32Array | null, view: PlantView): void {
    this.draws = 0;
    this.split = 0;
    this.trees = 0;
    this.triangles = 0;
    this.rk = this.rs = -1;
    const wantPlants = view.plants !== false;
    const wantStructures = view.structures !== false;
    const first = (this.first = p.firstStructure ?? p.kinds.length);
    const { tris, blockFirst, blockBox, blockTall } = dataOf(p);
    const blocks = blockTall.length;
    if (this.box !== p.entryBox) {
      this.box = p.entryBox;
      this.shape = new Int8Array(p.entries).fill(-1);
      this.blockOff = new Uint8Array(blocks).fill(1);
      this.treeShape = null;
    }
    this.view = view;
    this.cx = view.camera[0];
    this.cy = view.camera[1];
    this.cz = view.camera[2];
    const box = p.entryBox;
    for (let q = 0; q < blocks; q++) {
      const from = blockFirst[q];
      const end = blockFirst[q + 1];
      const k = p.entryKind[from];
      const u = q * 6;
      const kind = p.kinds[k];
      const off =
        !(k < first ? wantPlants : wantStructures) ||
        (!!planes && outside(planes, blockBox[u], blockBox[u + 1], blockBox[u + 2], blockBox[u + 3], blockBox[u + 4], blockBox[u + 5])) ||
        this.at(kind, this.distance(blockBox[u], blockBox[u + 1], blockBox[u + 2], blockBox[u + 3], blockBox[u + 4], blockBox[u + 5]), blockTall[q], -1) < 0;
      if (off) {
        if (!this.blockOff[q]) this.shape.fill(-1, from, end);
        this.blockOff[q] = 1;
        continue;
      }
      this.blockOff[q] = 0;
      for (let e = from; e < end; e++) {
        const b = e * 6;
        if (planes && outside(planes, box[b], box[b + 1], box[b + 2], box[b + 3], box[b + 4], box[b + 5])) {
          this.shape[e] = -1;
          continue;
        }
        const tall = p.entryTall[e];
        const s = this.at(kind, this.distance(box[b], box[b + 1], box[b + 2], box[b + 3], box[b + 4], box[b + 5]), tall, this.shape[e]);
        this.shape[e] = s;
        if (s < 0) continue;
        const n = p.entryCount[e];
        if (n > 1 && n * tris[k][s] > REFINE_TRIANGLES) {
          const there = this.at(kind, this.distance(box[b], box[b + 1], box[b + 2], box[b + 3], box[b + 4], box[b + 5], true), tall, s);
          if (there !== s || (planes && !inside(planes, box[b], box[b + 1], box[b + 2], box[b + 3], box[b + 4], box[b + 5]))) {
            this.refine(p, planes, e);
            continue;
          }
        }
        this.take(k, s, p.entryFirst[e], n, tris[k][s]);
      }
    }
    this.close();
  }

  /** Entry `e` tree by tree: each in view and big enough with the shape of its own distance. */
  private refine(p: LevelPlants, planes: Float32Array | null, e: number): void {
    const { tris, ext } = dataOf(p);
    const k = p.entryKind[e];
    const kind = p.kinds[k];
    const x = ext[k];
    const m = p.instances;
    const had = (this.treeShape ??= new Int8Array(p.count).fill(-1));
    for (let i = p.entryFirst[e], end = i + p.entryCount[e]; i < end; i++) {
      const o = i * PLANT_FLOATS;
      // Its box as `buildPlants` makes it.
      const x0 = m[o + 1] * x.mid + m[o + 3];
      const y0 = m[o + 5] * x.mid + m[o + 7];
      const z0 = m[o + 9] * x.mid + m[o + 11];
      const hx = (Math.abs(m[o]) + Math.abs(m[o + 2])) * x.reach + Math.abs(m[o + 1]) * x.half;
      const hy = (Math.abs(m[o + 4]) + Math.abs(m[o + 6])) * x.reach + Math.abs(m[o + 5]) * x.half;
      const hz = (Math.abs(m[o + 8]) + Math.abs(m[o + 10])) * x.reach + Math.abs(m[o + 9]) * x.half;
      if (planes && outside(planes, x0 - hx, y0 - hy, z0 - hz, x0 + hx, y0 + hy, z0 + hz)) {
        had[i] = -1;
        continue;
      }
      const s = this.at(kind, this.distance(x0 - hx, y0 - hy, z0 - hz, x0 + hx, y0 + hy, z0 + hz), 2 * Math.max(hx, hy, hz), had[i]);
      had[i] = s;
      if (s >= 0) this.take(k, s, i, 1, tris[k][s]);
    }
  }
}

/** Whether a box is wholly on the inner side of every plane. */
function inside(planes: Float32Array, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): boolean {
  for (let i = 0; i + 3 < planes.length; i += 4) {
    const a = planes[i];
    const b = planes[i + 1];
    const c = planes[i + 2];
    if (a * (a >= 0 ? x0 : x1) + b * (b >= 0 ? y0 : y1) + c * (c >= 0 ? z0 : z1) + planes[i + 3] < 0) return false;
  }
  return true;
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

/** Bytes of shapes and trees written to the GPU a frame at most while a level's plants arrive, and milliseconds spent on it. */
export const PLANT_FRAME_BYTES = 16 * 1024 * 1024;
export const PLANT_FRAME_MS = 4;
/** Corners in one slab of the shapes' buffers: its biggest buffer is then 24 MB, all five some 60 MB. */
export const PLANT_SLAB_CORNERS = 1 << 20;
/** Corners and indices one step of `plantShapeSteps` writes at most: about a megabyte and a half, about one. */
const STEP_CORNERS = 1 << 15;
const STEP_INDICES = 1 << 18;

/** A run of whole shapes with buffers of their own: its corners and indices in the numbering all shapes share. */
export interface PlantSlab {
  corner: number;
  corners: number;
  index: number;
  indices: number;
}

/** Where every shape lies: what a backend needs to make its buffers and draw, before anything is copied. */
export interface PlantLayout {
  shapes: PlantShape[];
  slabs: PlantSlab[];
  /** The slab of each (kind, shape) pair. */
  slabAt: Uint16Array;
  /** `PlantShapes.spans` and `kindAt`; the first index counts through all slabs. */
  spans: Uint32Array;
  kindAt: Uint32Array;
  corners: number;
  indices: number;
  /** Whether a shape has a texture, and whether one draws it by tiles. */
  uvs: boolean;
  tiles: boolean;
}

/** The shapes of `p`, each once, laid one after the other in slabs of `most` corners (a bigger shape is a slab alone). */
export function plantLayout(p: LevelPlants, most = PLANT_SLAB_CORNERS): PlantLayout {
  const shapes = distinctShapes(p);
  const slabs: PlantSlab[] = [];
  const placed = new Map<PlantShape, [number, number, number, number]>();
  let corners = 0;
  let indices = 0;
  for (const s of shapes) {
    const n = s.vertices.length / 6;
    let slab = slabs[slabs.length - 1];
    if (!slab || (slab.corners > 0 && slab.corners + n > most)) slabs.push((slab = { corner: corners, corners: 0, index: indices, indices: 0 }));
    const glass = Math.min(s.glass ?? 0, s.indices.length);
    placed.set(s, [indices, s.indices.length - glass, glass, slabs.length - 1]);
    slab.corners += n;
    slab.indices += s.indices.length;
    corners += n;
    indices += s.indices.length;
  }
  const pairs = p.kinds.reduce((a, k) => a + k.lods.length, 0);
  const spans = new Uint32Array(pairs * PLANT_SPAN);
  const slabAt = new Uint16Array(pairs);
  const kindAt = new Uint32Array(p.kinds.length);
  let at = 0;
  p.kinds.forEach((k, n) => {
    kindAt[n] = at;
    for (const s of k.lods) {
      const [first, solid, glass, slab] = placed.get(s)!;
      spans.set([first, solid, glass], at * PLANT_SPAN);
      slabAt[at++] = slab;
    }
  });
  return { shapes, slabs, slabAt, spans, kindAt, corners, indices, uvs: shapes.some((s) => !!s.uvs), tiles: shapes.some((s) => !!s.tiles) };
}

/** Bytes the slabs' buffers take. */
export function layoutBytes(l: PlantLayout, tiles = l.tiles): number {
  return l.corners * (36 + (l.uvs ? 8 : 0) + (tiles ? 4 : 0)) + l.indices * 4;
}

/** Where `plantShapeSteps` puts the shapes. */
export interface PlantShapeSink {
  /** Slab `k` comes next: its buffers are to be made. */
  slab(k: number, s: PlantSlab): void;
  /** Corners of slab `k` from its corner `at` on. UVs -1 where untextured; null when no shape has any (as the tiles). */
  corners(k: number, at: number, vertices: Float32Array, colours: Float32Array, uvs: Float32Array | null, tiles: Uint32Array | null): void;
  /** Indices of slab `k` from its index `at` on, numbered from the slab's first corner. */
  indices(k: number, at: number, data: Uint32Array): void;
}

/**
 * Hands the shapes to `sink`, a megabyte or so a step, each step's bytes yielded. Joined in one go and uploaded at once
 * they held a frame for a second and more: a big level is nearly all placed shapes, 0.5 to 1.9 GB of them.
 */
export function* plantShapeSteps(l: PlantLayout, sink: PlantShapeSink): Generator<number, void, void> {
  let k = -1;
  let corner = 0;
  let index = 0;
  for (const s of l.shapes) {
    if (k < 0 || (k + 1 < l.slabs.length && corner >= l.slabs[k + 1].corner && index >= l.slabs[k + 1].index)) sink.slab(++k, l.slabs[k]);
    const from = corner - l.slabs[k].corner;
    const n = s.vertices.length / 6;
    for (let a = 0; a < n; a += STEP_CORNERS) {
      const b = Math.min(n, a + STEP_CORNERS);
      const uvs = !l.uvs ? null : (s.uvs?.subarray(a * 2, b * 2) ?? new Float32Array((b - a) * 2).fill(-1));
      const tiles = !l.tiles ? null : s.tiles ? Uint32Array.from(s.tiles.subarray(a, b)) : new Uint32Array(b - a);
      sink.corners(k, from + a, s.vertices.subarray(a * 6, b * 6), s.colours.subarray(a * 3, b * 3), uvs, tiles);
      yield (b - a) * (36 + (uvs ? 8 : 0) + (tiles ? 4 : 0));
    }
    const at = index - l.slabs[k].index;
    for (let a = 0; a < s.indices.length; a += STEP_INDICES) {
      const data = s.indices.slice(a, a + STEP_INDICES);
      if (from) for (let i = 0; i < data.length; i++) data[i] += from;
      sink.indices(k, at + a, data);
      yield data.byteLength;
    }
    corner += n;
    index += s.indices.length;
  }
}

/** The slab that holds index `first` of the shared numbering. */
export function slabOfIndex(l: PlantLayout, first: number): number {
  let k = 0;
  while (k + 1 < l.slabs.length && first >= l.slabs[k + 1].index) k++;
  return k;
}

/**
 * Corner numbers of the shared numbering (`plantEdges.ts`, `plantHides.ts`) as the slabs hold them, each from its slab's
 * first corner. `data` runs through the shapes in their order; the noughts of a hidden run stay.
 */
export function slabCorners(l: PlantLayout, data: Uint32Array): Uint32Array {
  if (l.slabs.length < 2) return data;
  const out = new Uint32Array(data.length);
  let k = 0;
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (!v) continue;
    while (k > 0 && v < l.slabs[k].corner) k--;
    while (k + 1 < l.slabs.length && v >= l.slabs[k + 1].corner) k++;
    out[i] = v - l.slabs[k].corner;
  }
  return out;
}

/**
 * Every shape in the one vertex, colour, UV, tile and index buffer: `spans` `PLANT_SPAN` words a (kind, shape) - first
 * index, solid index count, glass index count, indices already offset to the shared vertex buffer - kind `k`'s from pair
 * `kindAt[k]`. A draw of (kind, shape) reads pair `kindAt[kind] + shape`.
 */
export function plantShapes(p: LevelPlants): PlantShapes {
  const l = plantLayout(p, Infinity);
  const vertices = new Float32Array(l.corners * 6);
  const colours = new Float32Array(l.corners * 3);
  const uvs = l.uvs ? new Float32Array(l.corners * 2) : null;
  const tiles = l.tiles ? new Uint32Array(l.corners) : null;
  const indices = new Uint32Array(l.indices);
  const steps = plantShapeSteps(l, {
    slab: () => undefined,
    corners: (_, at, v, c, uv, t) => {
      vertices.set(v, at * 6);
      colours.set(c, at * 3);
      if (uv) uvs!.set(uv, at * 2);
      if (t) tiles!.set(t, at);
    },
    indices: (_, at, d) => indices.set(d, at),
  });
  while (!steps.next().done);
  return { vertices, colours, uvs, tiles, indices, spans: l.spans, kindAt: l.kindAt };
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
  out.near = vec3<f32>(dot(row0.xyz, position) + (row0.w - u.camera.x), dot(row1.xyz, position) + (row1.w - u.camera.y), dot(row2.xyz, position) + (row2.w - u.camera.z));
  out.colour = meshColour(colour);
  out.uv = meshUv(uv);
  out.tile = meshTile(tile);
  out.pos = u.viewProj * vec4<f32>(out.near, 1.0);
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
  var out : WireOut;
  out.world = vec3<f32>(dot(row0.xyz, position) + row0.w, dot(row1.xyz, position) + row1.w, dot(row2.xyz, position) + row2.w);
  out.distanceFade = 1.0 - smoothstep(u.cfg.x, u.cfg.y, distance(out.world, u.camera.xyz));
  out.pos = u.viewProj * vec4<f32>(vec3<f32>(dot(row0.xyz, position) + (row0.w - u.camera.x), dot(row1.xyz, position) + (row1.w - u.camera.y), dot(row2.xyz, position) + (row2.w - u.camera.z)), 1.0);
  return out;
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
  out.pos = u.viewProj * vec4<f32>(vec3<f32>(dot(row0.xyz, position) + (row0.w - u.camera.x), dot(row1.xyz, position) + (row1.w - u.camera.y), dot(row2.xyz, position) + (row2.w - u.camera.z)), 1.0);
  out.uv = meshUv(uv);
  out.tile = meshTile(tile);
  return out;
}
`;
