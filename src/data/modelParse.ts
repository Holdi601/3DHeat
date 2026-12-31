/**
 * Geometry-only model parsing for level backgrounds.
 *
 * Written directly rather than via a scene-graph loader because the requirement
 * is narrow: positions, normals and triangles, welded into one buffer. A general
 * loader would additionally build materials, decode textures and construct a
 * node hierarchy — all of which are unused here, and all of which need DOM APIs
 * that are awkward or unavailable inside a worker.
 */

import { GrowableF32, GrowableI16, GrowableU32 } from './growable';
import { RangeBytes, readRanges, readWhole, type BytesWanted, type ByteSteps } from './rangeBytes';
import { levelFrame, turnBounds, turnMesh, turnPlacements, type LevelSays, type MirroredGame } from './frames';
import { msg, MsgError } from './msg';
import { markTint, tintsTexture } from '../render/levelTint';
import { breakableId } from './breakables';
import { buildPlants, PLANT_FLOATS, shapeExtent, STAND_IN_NAME, withPlaced, type LevelPlants, type PlantKind, type PlantShape } from '../render/plants';

export interface MeshBounds {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

/**
 * One named run of triangles from the source file.
 *
 * Kept because the ground and the things standing on it need to be drawn
 * differently, and the only reliable signal for which is which is the name the
 * exporter gave each mesh.
 */
export interface MeshPart {
  name: string;
  /** Offset into `indices`. */
  start: number;
  count: number;
  /** Fraction of this part's triangle area facing up, 0..1. */
  upFacing: number;
  bounds: MeshBounds;
  /** A see-through part (a glTF `BLEND` material: glass): drawn in the level's see-through pass, never decimated. */
  glass?: boolean;
}

export interface RawMesh {
  /** Interleaved position(3) + normal(3), 24 bytes per vertex. */
  vertices: Float32Array;
  /**
   * Per-vertex colour from the source file's `COLOR_0`, 3 floats per vertex,
   * or null when the file carries none.
   *
   * Its own array rather than a fourth field in the interleaved buffer: most
   * levels have no colour, an engine export never does, and widening the vertex
   * stride for all of them to suit the few that do would cost a third more
   * memory on the largest thing the viewer loads.
   *
   * Only reconstruction exports carry this. A scanned racetrack is mostly one
   * flat surface flowing into its surroundings, and without colour the road is
   * not distinguishable from the verge at any shading angle.
   */
  colours?: Float32Array | null;
  /**
   * Per-vertex texture coordinate, 2 floats per vertex, into the image
   * `imageOf` names for that vertex; null when no part is textured.
   *
   * Carried as the source file's own UVs, one image each, rather than already
   * packed into an atlas: packing needs a canvas to draw into, which a test in
   * Node does not have, and parsing has to stay testable there. The worker packs
   * them - see `atlas.ts`.
   */
  uvs?: Float32Array | null;
  /** Per-vertex index into `images`; -1 where the vertex's part is untextured. */
  imageOf?: Int16Array | null;
  /** The encoded base-colour images the file carries, in file order. */
  images?: RawImage[];
  /**
   * Painted ground that blends its layers per pixel (a material's `extras.layers` with the primitive's
   * `_LAYER_WEIGHTS`): per vertex the index into `blendSets` (-1 none) and the layers' shares as four bytes, the
   * share of a set's layer `slot` k in byte k (little end first). Null when nothing blends. See `blendTable`.
   */
  blendOf?: Int16Array | null;
  blendWeights?: Uint32Array | null;
  blendSets?: RawBlendSet[];
  indices: Uint32Array;
  triangles: number;
  bounds: MeshBounds;
  parts: MeshPart[];
  /** Vertices left out as a broken file's (`dropInsane`): not finite, or absurdly far from the rest. 0 or absent when none. */
  droppedVertices?: number;
  /** The level's climate as the file says it (`asset` or scene `extras.env`: `winter`, `desert`, ...); unset when it does not. */
  env?: string;
  /** The game, where it is one whose files were in mirror image (`frames.ts`): what was kept on such a level is turned. */
  game?: MirroredGame;
  /** `ModelLevel.says`. */
  says?: 'right' | 'scan';
  /** How far the furthest of those finite ones lay from the rest, in the file's units; 0 when none. */
  droppedDistance?: number;
  /** The file's plants (`EXT_mesh_gpu_instancing` nodes, `render/plants.ts`): never part of the triangles above. */
  plants?: LevelPlants | null;
}

/** An image as it sits in the file: still encoded, so it costs its compressed size. */
export interface RawImage {
  mime: string;
  bytes: Uint8Array<ArrayBuffer>;
  /**
   * Set when a material draws this image with `alphaMode` MASK: texels whose
   * alpha is below it are not there at all - the empty corners of a leaf card,
   * the gaps in a fence. Unset, the image is opaque, whatever alpha it carries.
   */
  cutoff?: number;
  /**
   * False when every texture drawing this image clamps along u (or v) rather
   * than repeating; unset means repeat, glTF's default. Only a repeating axis
   * whose UVs leave 0..1 makes the image a tile in the atlas - see
   * `planTiling`.
   */
  repeatU?: boolean;
  repeatV?: boolean;
  /**
   * Set on a base-colour image whose material has a normal, metal/roughness or occlusion map, or its own
   * roughness or metal (`markSurfaces`): what the level's surface atlas holds for the image's cell
   * (`atlas.ts` `composeSurface`).
   */
  surface?: ImageSurface;
}

/**
 * One painted material's layers: each an image of the file, the byte of the vertex's `blendWeights` that holds its
 * share, and the map from the vertex's UV to its own, [a, b, c, d, e, f]: u' = a u + b v + e, v' = c u + d v + f.
 */
export interface RawBlendSet {
  /**
   * `mask`: not a colour layer but the chip mask of the layer at `slot` (an `extras.layers` entry with role "mask"
   * and `shapes`): that layer gives way to the others where the mask is darker than its share asks, chips widening
   * as the game draws plaster over brick, instead of a crossfade (`blendTable`). `tint`: rgb the layer's texels are
   * multiplied by (an entry's `tint`, any value from 0, above 1 too): one picture drawn in the many colours a game
   * paints it, rather than a copy of it per colour; left out where it changes nothing.
   */
  layers: Array<{ image: number; slot: number; uv: number[]; mask?: boolean; tint?: number[] }>;
}

/** Painted materials a file blends per pixel at most (`RawBlendSet`); past that one draws its own texture alone. */
export const MAX_BLEND_SETS = 8192;

/** The highest tint factor a layer keeps; above it an entry's value is taken as this. */
export const LAYER_TINT_MAX = 16;

/** An `extras.layers` entry's `tint` as three factors, or null where it has none, is not three numbers or changes nothing. */
export function layerTint(raw: unknown): number[] | null {
  if (!Array.isArray(raw) || raw.length < 3 || !raw.slice(0, 3).every((x) => typeof x === 'number' && Number.isFinite(x))) return null;
  const t = (raw as number[]).slice(0, 3).map((x) => Math.min(LAYER_TINT_MAX, Math.max(0, x)));
  return t.every((x) => Math.abs(x - 1) < 1e-3) ? null : t;
}

/** A base-colour image's material's other maps (indices into the file's images) and constants. */
export interface ImageSurface {
  normal?: number;
  normalScale: number;
  /** glTF channels: green roughness, blue metal. */
  mr?: number;
  /** Red the occlusion; multiplied into the base colour. */
  ao?: number;
  rough: number;
  metal: number;
}

export type ModelFormat = 'glb' | 'gltf' | 'obj' | 'stl' | 'ply';

export function detectModelFormat(name: string): ModelFormat | null {
  const m = /\.(glb|gltf|obj|stl|ply)$/i.exec(name);
  return m ? (m[1].toLowerCase() as ModelFormat) : null;
}

export const MODEL_EXTENSIONS = '.glb,.gltf,.obj,.stl,.ply';

// ------------------------------------------------------------------ assembly

/** Further from the origin than this (1,000 km in centimetres, 100,000 km in metres) a vertex is a broken file's, not geometry. */
const INSANE = 1e8;

/**
 * Further than this beyond the bulk of the vertices (the middle 98 % along
 * each axis), and further than ten times that bulk's size, a vertex is a
 * broken file's too: one bad transform throws a part tens of thousands of
 * kilometres out while the level is a few dozen wide, and the camera can
 * then frame neither. 1,000 km in metres.
 */
const FAR_FLOOR = 1e6;
/** Only a few vertices can be a broken file's: past this share of them, far geometry is meant (a level that big). */
const FAR_MAX_SHARE = 0.05;

/** The middle 98 % of the vertices along each axis, from a sample of at most ~200k: [lo, hi] for x, y, z. */
function bulkOf(pos: Float32Array, n: number, stride: number): Array<[number, number]> | null {
  const step = Math.max(1, Math.floor(n / 200_000));
  const m = Math.ceil(n / step);
  const out: Array<[number, number]> = [];
  for (let axis = 0; axis < 3; axis++) {
    const s = new Float32Array(m);
    let k = 0;
    for (let i = 0; i < n; i += step) {
      const v = pos[i * stride + axis];
      if (Math.abs(v) <= INSANE) s[k++] = v;
    }
    if (k < 10) return null;
    const a = s.subarray(0, k).sort();
    out.push([a[Math.floor(0.01 * (k - 1))], a[Math.ceil(0.99 * (k - 1))]]);
  }
  return out;
}

/**
 * The triangles that repeat one before them: the same three corners (the same positions, whichever vertices carry
 * them) wound the same way, in any part. Faces back to back (a double-sided face, wound both ways) are not repeats.
 * `drop` marks them (null for none); `probes` is the hash slots looked at, a few a triangle.
 *
 * The hash is MurmurHash3 over the nine coordinates' bits. The FNV steps it replaces carried a word's bits only
 * upwards, so faces on round numbers (ground on a 2 m grid, heights in 1/32 m: most of a game's terrain) collided in
 * whole runs of the table, and the search grew with the square of the triangles: the whole of a 15M-triangle island
 * took 286 s to read in the page (350 s under Node), a 1 km piece of it 2.6 s. The full hash is kept beside each
 * slot, so a run's other faces are passed without comparing their corners.
 */
export function findRepeats(indices: Uint32Array, pos: Float32Array, stride = 3): { drop: Uint8Array | null; repeats: number; probes: number } {
  const nt = Math.floor(indices.length / 3);
  if (nt < 2) return { drop: null, repeats: 0, probes: 0 };
  const bits = new Uint32Array(pos.buffer, pos.byteOffset, pos.length);
  const corner = new Uint32Array(3);
  // The corners from the lowest (x, then y, then z), keeping the winding: the same face the same way round gives
  // the same three, whichever corner it was written from.
  const less = (u: number, v: number): boolean => {
    const p = u * stride;
    const q = v * stride;
    return pos[p] !== pos[q] ? pos[p] < pos[q] : pos[p + 1] !== pos[q + 1] ? pos[p + 1] < pos[q + 1] : pos[p + 2] < pos[q + 2];
  };
  const canon = (t: number, out: Uint32Array): void => {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    if (less(a, b) ? !less(c, a) : !less(c, b)) {
      if (less(a, b)) {
        out[0] = a;
        out[1] = b;
        out[2] = c;
      } else {
        out[0] = b;
        out[1] = c;
        out[2] = a;
      }
    } else {
      out[0] = c;
      out[1] = a;
      out[2] = b;
    }
  };
  const other = new Uint32Array(3);
  const same = (u: Uint32Array, v: Uint32Array): boolean => {
    for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) if (pos[u[k] * stride + c] !== pos[v[k] * stride + c]) return false;
    return true;
  };
  const hashes = new Uint32Array(nt);
  for (let t = 0; t < nt; t++) {
    canon(t, corner);
    let h = 0x9747b28c;
    for (let k = 0; k < 3; k++)
      for (let c = 0; c < 3; c++) {
        let w = Math.imul(bits[corner[k] * stride + c], 0xcc9e2d51);
        w = Math.imul((w << 15) | (w >>> 17), 0x1b873593);
        h ^= w;
        h = (h << 13) | (h >>> 19);
        h = (Math.imul(h, 5) + 0xe6546b64) | 0;
      }
    h ^= 36;
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    hashes[t] = (h ^ (h >>> 16)) >>> 0;
  }
  // In turns by the hash's highest bits, so the table holds one turn's faces only: over all of a 144M-triangle
  // theatre at once it took 4.3 GB beside everything else the level is.
  let turnBits = 0;
  while (turnBits < 4 && nt >> turnBits > REPEATS_A_TURN) turnBits++;
  const turns = 1 << turnBits;
  let size = 1;
  while (size < (nt / turns) * 2) size *= 2;
  let table = new Int32Array(size); // triangle + 1, 0 empty
  let drop: Uint8Array | null = null;
  let repeats = 0;
  let probes = 0;
  for (let turn = 0; turn < turns; turn++) {
    let held = 0;
    if (turn) table.fill(0);
    for (let t = 0; t < nt; t++) {
      const h = hashes[t];
      if (turnBits && h >>> (32 - turnBits) !== turn) continue;
      // More than its share of the faces fell in this turn: a table twice the size, before it fills up.
      if (++held * 4 > size * 3) {
        size *= 2;
        const next = new Int32Array(size);
        for (const o of table) {
          if (o === 0) continue;
          let slot = hashes[o - 1] & (size - 1);
          while (next[slot] !== 0) slot = (slot + 1) & (size - 1);
          next[slot] = o;
        }
        table = next;
      }
      let slot = h & (size - 1);
      let read = false;
      for (;;) {
        probes++;
        const o = table[slot];
        if (o === 0) {
          table[slot] = t + 1;
          break;
        }
        if (hashes[o - 1] === h) {
          if (!read) {
            canon(t, corner);
            read = true;
          }
          canon(o - 1, other);
          if (same(corner, other)) {
            if (!drop) drop = new Uint8Array(nt);
            drop[t] = 1;
            repeats++;
            held--;
            break;
          }
        }
        slot = (slot + 1) & (size - 1);
      }
    }
  }
  return { drop, repeats, probes };
}

/** Faces `findRepeats` looks at in one turn, about; the more there are, the more turns (16 at most). */
const REPEATS_A_TURN = 4_000_000;

/**
 * Accumulates triangles from any source into one interleaved buffer.
 *
 * Positions are transformed on the way in, because glTF geometry is only correct
 * once each node's world matrix has been applied, and doing it here avoids
 * carrying a hierarchy through to the renderer.
 */
class MeshBuilder {
  // Typed arrays, not plain ones. A large level is tens of millions of
  // vertices, and a plain array stops growing at a length the browser chooses:
  // 134M elements in Chrome, 64M in Thorium, where a 23.6M-vertex course export
  // failed at its 71M position coordinates with "Invalid array length". A
  // plain array of numbers also holds each as a double, twice the float it
  // ends up as.
  //
  // Position and normal side by side, six floats a vertex, as the level is drawn: put together at the end from a
  // column each, a big theatre held its vertices twice.
  private verts = new GrowableF32(1);
  /** What `reserve` was told is coming; 0 when not known. */
  private room = 0;
  /** Made by the first part with colour; every vertex before it is grey. Null keeps a colourless file colourless. */
  private col: GrowableF32 | null = null;
  /** Made by the first textured part; untextured vertices are (0, 0) on image -1. Null keeps an untextured file untextured. */
  private uv: GrowableF32 | null = null;
  private img: GrowableI16 | null = null;
  /** Made by the first blended part (`RawMesh.blendOf`); null keeps a file without painted ground without them. */
  private blendSet: GrowableI16 | null = null;
  private blendW: GrowableU32 | null = null;
  blendSets: RawBlendSet[] = [];
  private idx = new GrowableU32(1);
  /** False when no source supplied usable normals, so they must be derived. */
  private hasNormals = false;
  /** The file is in mirror image (`frames.ts`): turned once it is whole. */
  mirrored = false;
  /** Metres a unit of the file, where it is laid out in a game's own world and not in metres. */
  unit = 1;
  /** The file's images, set by the glTF reader before `finish`. */
  images: RawImage[] = [];

  /**
   * Room for a whole file's vertices and indices, where the file says how many they are: the columns are then made
   * once at their size, not grown and copied on the way there.
   */
  reserve(vertices: number, indices: number): void {
    if (this.vertexCount || this.idx.length) return;
    this.room = vertices;
    this.verts = new GrowableF32(vertices * 6);
    this.idx = new GrowableU32(indices);
  }

  /** The colour column, made on first use with grey for the vertices already in. */
  private colours(): GrowableF32 {
    if (!this.col) {
      const n = this.vertexCount * 3;
      this.col = new GrowableF32(Math.max(1, n, this.room * 3));
      const at = this.col.extend(n);
      this.col.raw().fill(0.5, at, at + n);
    }
    return this.col;
  }

  /** The UV and image columns, made on first use with no texture for the vertices already in. */
  private textures(): [GrowableF32, GrowableI16] {
    if (!this.uv || !this.img) {
      const n = this.vertexCount;
      this.uv = new GrowableF32(Math.max(1, n * 2, this.room * 2));
      this.uv.pad(n * 2);
      this.img = new GrowableI16(Math.max(1, n, this.room));
      this.img.fill(-1, n);
    }
    return [this.uv, this.img];
  }

  /** The blend columns, made on first use with no blend for the vertices already in. */
  private blends(): [GrowableI16, GrowableU32] {
    if (!this.blendSet || !this.blendW) {
      const n = this.vertexCount;
      this.blendSet = new GrowableI16(Math.max(1, n, this.room));
      this.blendSet.fill(-1, n);
      this.blendW = new GrowableU32(Math.max(1, n, this.room));
      this.blendW.pad(n);
    }
    return [this.blendSet, this.blendW];
  }

  /** A part's blend (or none) into the blend columns, once they exist. */
  private pushBlend(count: number, blend: { set: number; weights: Uint32Array } | null): void {
    if (blend && blend.weights.length >= count) this.blends();
    if (!this.blendSet || !this.blendW) return;
    if (blend && blend.weights.length >= count) {
      this.blendSet.fill(blend.set, count);
      this.blendW.pushAll(blend.weights, count);
    } else {
      this.blendSet.fill(-1, count);
      this.blendW.pad(count);
    }
  }

  private readonly partSpans: Array<{ name: string; start: number; count: number; glass?: boolean }> = [];

  addTriangleSoup(
    positions: Float32Array,
    normals: Float32Array | null,
    indices: Uint32Array | null,
    matrix: Float32Array | null,
    name = 'mesh',
    colours: Float32Array | null = null,
    uvs: Float32Array | null = null,
    image = -1,
    glass = false,
    blend: { set: number; weights: Uint32Array } | null = null,
  ): void {
    const base = this.vertexCount;
    const start = this.idx.length;
    this.addCorners(positions, normals, matrix, colours, uvs, image, blend);
    if (indices) this.addIndices(indices, base);
    else this.addRun(base, positions.length / 3);
    this.endPart(name, start, glass);
  }

  /** Vertices of a part, or of a slice of a big one, whose triangles follow (`addIndices`, `endPart`). */
  addCorners(
    positions: Float32Array,
    normals: Float32Array | null,
    matrix: Float32Array | null,
    colours: Float32Array | null = null,
    uvs: Float32Array | null = null,
    image = -1,
    blend: { set: number; weights: Uint32Array } | null = null,
  ): void {
    const count = positions.length / 3;
    if (normals && !this.hasNormals) {
      for (let i = 0; i < normals.length; i++) {
        if (normals[i] !== 0) {
          this.hasNormals = true;
          break;
        }
      }
    }
    // A texture with no coordinates, or coordinates for a different vertex
    // count, is a file that cannot be drawn textured; it falls back to
    // untextured rather than sampling garbage.
    const textured = image >= 0 && uvs !== null && uvs.length >= count * 2;
    if (textured) this.textures();
    if (colours) this.colours();
    if (this.uv && this.img) {
      if (textured) {
        const at = this.uv.extend(count * 2);
        this.uv.raw().set(uvs!.subarray(0, count * 2), at);
        this.img.fill(image, count);
      } else {
        this.uv.pad(count * 2);
        this.img.fill(-1, count);
      }
    }
    // Blending needs the vertex's own texture to blend from.
    this.pushBlend(count, textured ? blend : null);

    const col = this.col;
    if (col) {
      const cb = col.extend(count * 3);
      const C = col.raw();
      // Mid-grey for a part with no colour in a file where other parts have
      // some. Black would read as a hole once colour is switched on.
      if (colours && colours.length >= count * 3) C.set(colours.subarray(0, count * 3), cb);
      else if (colours) for (let i = 0; i < count * 3; i++) C[cb + i] = colours[i];
      else C.fill(0.5, cb, cb + count * 3);
    }

    // Whole parts at a time into the columns' own stores, not a value at a time: a 47M-triangle theatre spent
    // seconds in the calls alone.
    const vb = this.verts.extend(count * 6);
    const P = this.verts.raw();
    const m = matrix;
    if (!m) {
      for (let i = 0, o = vb; i < count * 3; i += 3, o += 6) {
        P[o] = positions[i];
        P[o + 1] = positions[i + 1];
        P[o + 2] = positions[i + 2];
      }
    } else {
      for (let i = 0; i < count; i++) {
        const x = positions[i * 3];
        const y = positions[i * 3 + 1];
        const z = positions[i * 3 + 2];
        const w = m[3] * x + m[7] * y + m[11] * z + m[15] || 1;
        P[vb + i * 6] = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
        P[vb + i * 6 + 1] = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
        P[vb + i * 6 + 2] = (m[2] * x + m[6] * y + m[10] * z + m[14]) / w;
      }
    }
    // Without normals the part's stay zero (derived in `finish` when no part has any).
    if (!normals) return;
    for (let i = 0; i < count; i++) {
      let nx = normals[i * 3];
      let ny = normals[i * 3 + 1];
      let nz = normals[i * 3 + 2];
      if (m) {
        // Rotation part only; a normal is a direction, not a position.
        const tx = m[0] * nx + m[4] * ny + m[8] * nz;
        const ty = m[1] * nx + m[5] * ny + m[9] * nz;
        const tz = m[2] * nx + m[6] * ny + m[10] * nz;
        const len = Math.sqrt(tx * tx + ty * ty + tz * tz) || 1;
        nx = tx / len;
        ny = ty / len;
        nz = tz / len;
      }
      P[vb + i * 6 + 3] = nx;
      P[vb + i * 6 + 4] = ny;
      P[vb + i * 6 + 5] = nz;
    }
  }

  /** Triangles over the vertices from `base` on. */
  addIndices(indices: Uint32Array, base: number): void {
    const n = indices.length;
    const ib = this.idx.extend(n);
    const I = this.idx.raw();
    if (base === 0) I.set(indices, ib);
    else for (let i = 0; i < n; i++) I[ib + i] = base + indices[i];
  }

  /** Triangles of `count` vertices from `base` on, three after three: a part without indices. */
  addRun(base: number, count: number): void {
    const ib = this.idx.extend(count);
    const I = this.idx.raw();
    for (let i = 0; i < count; i++) I[ib + i] = base + i;
  }

  /** Names the triangles added since the index `start` (`indexCount` then) as one part. */
  endPart(name: string, start: number, glass = false): void {
    this.partSpans.push({ name, start, count: this.idx.length - start, ...(glass ? { glass } : {}) });
  }

  get indexCount(): number {
    return this.idx.length;
  }

  /**
   * Add vertices without any triangles, returning their base index.
   *
   * OBJ shares one vertex list across every `o`/`g` block, so the vertices go in
   * once and each named object contributes only indices — calling
   * `addTriangleSoup` per object would duplicate the whole vertex list per part.
   */
  addVertices(positions: ArrayLike<number>, normals: ArrayLike<number> | null): number {
    const base = this.vertexCount;
    const count = positions.length / 3;
    if (normals) {
      for (let i = 0; i < normals.length; i++) {
        if (normals[i] !== 0) {
          this.hasNormals = true;
          break;
        }
      }
    }
    const vb = this.verts.extend(count * 6);
    const P = this.verts.raw();
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < 3; k++) {
        P[vb + i * 6 + k] = positions[i * 3 + k];
        if (normals) P[vb + i * 6 + 3 + k] = normals[i * 3 + k];
      }
    }
    // Vertices from here carry no texture or colour of their own.
    if (this.uv && this.img) {
      this.uv.pad(count * 2);
      this.img.fill(-1, count);
    }
    this.pushBlend(count, null);
    if (this.col) for (let i = 0; i < count * 3; i++) this.col.push(0.5);
    return base;
  }

  /** Record one named run of triangles over already-added vertices. */
  addPart(name: string, indices: ArrayLike<number>, base: number): void {
    if (indices.length === 0) return;
    const start = this.idx.length;
    for (let i = 0; i < indices.length; i++) this.idx.push(base + indices[i]);
    this.partSpans.push({ name, start, count: indices.length });
  }

  get vertexCount(): number {
    return this.verts.length / 6;
  }

  /** Vertices `dropInsane` found unusable, left out of the bounds; null when there were none. */
  private insane: Uint8Array | null = null;
  private dropped = 0;
  private droppedDistance = 0;

  /**
   * The index buffer without triangles that touch an unusable vertex: one not
   * finite, or further than INSANE along an axis. A broken exporter writes
   * such vertices (an empty box's 1e32 corners); kept, they stretch the bounds
   * past anything the camera, the depth range or the spatial index can hold,
   * and the page stops responding. Such vertices are set to the origin so no
   * later pass over the vertex list meets them either.
   */
  private dropInsane(indices: Uint32Array, pos: Float32Array, n: number): Uint32Array {
    let bad: Uint8Array | null = null;
    // Absurdly far from the bulk (`FAR_FLOOR`): the box past which a vertex is a broken one.
    const bulk = bulkOf(pos, n, 6);
    let lo = [-INSANE, -INSANE, -INSANE];
    let hi = [INSANE, INSANE, INSANE];
    if (bulk) {
      const size = Math.max(...bulk.map(([a, b]) => b - a), 1);
      const margin = Math.max(FAR_FLOOR, 10 * size);
      lo = bulk.map(([a]) => Math.max(-INSANE, a - margin));
      hi = bulk.map(([, b]) => Math.min(INSANE, b + margin));
      let far = 0;
      for (let i = 0; i < n; i++) {
        const x = pos[i * 6];
        const y = pos[i * 6 + 1];
        const z = pos[i * 6 + 2];
        if (!(x >= lo[0] && x <= hi[0] && y >= lo[1] && y <= hi[1] && z >= lo[2] && z <= hi[2])) far++;
      }
      // Too many to be a broken part: far geometry the level means. Only the unusable then.
      if (far > FAR_MAX_SHARE * n) {
        lo = [-INSANE, -INSANE, -INSANE];
        hi = [INSANE, INSANE, INSANE];
      }
    }
    let dropped = 0;
    let furthest = 0;
    for (let i = 0; i < n; i++) {
      const x = pos[i * 6];
      const y = pos[i * 6 + 1];
      const z = pos[i * 6 + 2];
      if (x >= lo[0] && x <= hi[0] && y >= lo[1] && y <= hi[1] && z >= lo[2] && z <= hi[2]) continue; // NaN fails this too
      if (!bad) bad = new Uint8Array(n);
      bad[i] = 1;
      dropped++;
      if (bulk && Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        const d = Math.max(bulk[0][0] - x, x - bulk[0][1], bulk[1][0] - y, y - bulk[1][1], bulk[2][0] - z, z - bulk[2][1]);
        if (d > furthest) furthest = d;
      }
      pos[i * 6] = 0;
      pos[i * 6 + 1] = 0;
      pos[i * 6 + 2] = 0;
    }
    if (!bad) return indices;
    this.insane = bad;
    this.dropped = dropped;
    this.droppedDistance = furthest;
    // Into the front of the array itself: what is kept only ever moves towards it.
    const kept = indices;
    let k = 0;
    for (const span of this.partSpans) {
      const start = k;
      for (let i = span.start; i < span.start + span.count; i += 3) {
        const a = indices[i];
        const b = indices[i + 1];
        const c = indices[i + 2];
        if (bad[a] || bad[b] || bad[c]) continue;
        kept[k++] = a;
        kept[k++] = b;
        kept[k++] = c;
      }
      span.start = start;
      span.count = k - start;
    }
    if (k < 3) throw new MsgError(msg('data.modelParse.noTriangles'));
    return kept.subarray(0, k);
  }

  /** Triangles `dropRepeats` left out: the same corners facing the same way as one before them. */
  repeats = 0;

  /**
   * The index buffer without repeated triangles (`findRepeats`): the first of each is kept. A level placing two
   * models on one spot (a door's whole and broken model, two levels of detail of one floor) or one model twice draws
   * each such face twice at exactly one depth; which of the two wins changes from frame to frame and from pixel to
   * pixel - the ground flickers and looks shattered, and the see-through pass doubles it.
   */
  private dropRepeats(indices: Uint32Array, pos: Float32Array): Uint32Array {
    const { drop, repeats } = findRepeats(indices, pos, 6);
    this.repeats += repeats;
    if (!drop) return indices;
    const kept = indices;
    let k = 0;
    for (const span of this.partSpans) {
      const start = k;
      for (let i = span.start; i < span.start + span.count; i += 3) {
        if (drop[i / 3]) continue;
        kept[k++] = indices[i];
        kept[k++] = indices[i + 1];
        kept[k++] = indices[i + 2];
      }
      span.start = start;
      span.count = k - start;
    }
    return kept.subarray(0, k);
  }

  /**
   * Fallback ground (`fallbackGround`): a level's wide sheets that only stand in for the ground where nothing else
   * is (Rainbow Six Siege's untextured ground plates, which run under, through and over the real floors: drawn
   * whole they cover stairwells and sunken rooms and fight the floors they lie in). Cut along a grid of `cell`
   * squares (seen from above), only the pieces over a square no other `ground:` triangle reaches are kept.
   */
  addFallbackGround(sheets: Array<{ name: string; positions: Float32Array; indices: Uint32Array | null; matrix: Float32Array | null }>, cell: number): void {
    if (!sheets.length) return;
    // The map's spots (cell x cell, seen from above) that a real ground triangle reaches.
    const taken = new Set<number>();
    const key = (x: number, z: number): number => (Math.floor(x / cell) + 1048576) * 2097152 + (Math.floor(z / cell) + 1048576);
    const P = this.verts.raw();
    const I = this.idx.raw();
    for (const span of this.partSpans) {
      if (!span.name.startsWith('ground:')) continue;
      for (let i = span.start; i < span.start + span.count; i += 3) {
        let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        for (let k = 0; k < 3; k++) {
          const v = I[i + k] * 6;
          x0 = Math.min(x0, P[v]);
          x1 = Math.max(x1, P[v]);
          z0 = Math.min(z0, P[v + 2]);
          z1 = Math.max(z1, P[v + 2]);
        }
        if (!(x1 - x0 < cell * 64 && z1 - z0 < cell * 64)) continue;
        for (let gx = Math.floor(x0 / cell); gx <= Math.floor(x1 / cell); gx++)
          for (let gz = Math.floor(z0 / cell); gz <= Math.floor(z1 / cell); gz++) taken.add(key(gx * cell, gz * cell));
      }
    }
    for (const sh of sheets) {
      const n = sh.positions.length / 3;
      const w = new Float32Array(n * 3);
      const m = sh.matrix;
      for (let i = 0; i < n; i++) {
        const x = sh.positions[i * 3], y = sh.positions[i * 3 + 1], z = sh.positions[i * 3 + 2];
        w[i * 3] = m ? m[0] * x + m[4] * y + m[8] * z + m[12] : x;
        w[i * 3 + 1] = m ? m[1] * x + m[5] * y + m[9] * z + m[13] : y;
        w[i * 3 + 2] = m ? m[2] * x + m[6] * y + m[10] * z + m[14] : z;
      }
      const idx = sh.indices ?? Uint32Array.from({ length: n }, (_, i) => i);
      const out: number[] = [];
      for (let t = 0; t + 2 < idx.length; t += 3) {
        const tri = [idx[t], idx[t + 1], idx[t + 2]].map((v) => [w[v * 3], w[v * 3 + 1], w[v * 3 + 2]]);
        const x0 = Math.min(tri[0][0], tri[1][0], tri[2][0]), x1 = Math.max(tri[0][0], tri[1][0], tri[2][0]);
        const z0 = Math.min(tri[0][2], tri[1][2], tri[2][2]), z1 = Math.max(tri[0][2], tri[1][2], tri[2][2]);
        if (!(x1 - x0 < cell * 4096 && z1 - z0 < cell * 4096)) continue;
        // Each free cell's share of the triangle: the triangle clipped to the cell's square (seen from above),
        // heights following the triangle's plane.
        for (let gx = Math.floor(x0 / cell); gx <= Math.floor(x1 / cell); gx++)
          for (let gz = Math.floor(z0 / cell); gz <= Math.floor(z1 / cell); gz++) {
            if (taken.has(key(gx * cell, gz * cell))) continue;
            let poly = tri;
            for (const [axis, bound, keepBelow] of [[0, gx * cell, false], [0, (gx + 1) * cell, true], [2, gz * cell, false], [2, (gz + 1) * cell, true]] as const) {
              const next: number[][] = [];
              for (let k = 0; k < poly.length; k++) {
                const p0 = poly[k], p1 = poly[(k + 1) % poly.length];
                const in0 = keepBelow ? p0[axis] <= bound : p0[axis] >= bound;
                const in1 = keepBelow ? p1[axis] <= bound : p1[axis] >= bound;
                if (in0) next.push(p0);
                if (in0 !== in1) {
                  const f = (bound - p0[axis]) / (p1[axis] - p0[axis]);
                  next.push([p0[0] + (p1[0] - p0[0]) * f, p0[1] + (p1[1] - p0[1]) * f, p0[2] + (p1[2] - p0[2]) * f]);
                }
              }
              poly = next;
              if (poly.length < 3) break;
            }
            for (let k = 1; k + 1 < poly.length; k++) out.push(...poly[0], ...poly[k], ...poly[k + 1]);
          }
      }
      if (out.length) this.addTriangleSoup(new Float32Array(out), null, null, null, sh.name);
    }
  }

  /** `placed`: the file has placed things besides (`plants`), so a level without a triangle of its own is a level too. */
  finish(placed = false): RawMesh {
    const n = this.vertexCount;
    if (!placed && (n === 0 || this.idx.length < 3)) {
      throw new MsgError(msg('data.modelParse.noTriangles'));
    }
    const vertices = this.verts.finish();
    const indices = this.dropRepeats(this.dropInsane(this.idx.finish(), vertices, n), vertices);
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    for (let i = 0; i < n; i++) {
      const x = vertices[i * 6] * this.unit;
      const y = vertices[i * 6 + 1] * this.unit;
      const z = vertices[i * 6 + 2] * this.unit;
      if (this.unit !== 1) {
        vertices[i * 6] = x;
        vertices[i * 6 + 1] = y;
        vertices[i * 6 + 2] = z;
      }
      if (this.insane && this.insane[i]) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }

    if (!this.hasNormals) {
      computeNormals(vertices, indices);
      if (woundInsideOut(vertices, indices, { minX, minY, minZ, maxX, maxY, maxZ })) for (let i = 0; i < vertices.length; i += 6) for (let k = 3; k < 6; k++) vertices[i + k] = -vertices[i + k];
    }
    let bounds: MeshBounds = { minX, minY, minZ, maxX, maxY, maxZ };
    if (this.mirrored) {
      turnMesh(vertices, indices);
      bounds = turnBounds(bounds);
    }

    return {
      vertices,
      colours: this.col ? this.col.finish() : null,
      uvs: this.uv ? this.uv.finish() : null,
      imageOf: this.img ? this.img.finish() : null,
      images: this.uv ? this.images : [],
      ...(this.blendSet && this.blendW && this.uv
        ? { blendOf: this.blendSet.finish(), blendWeights: this.blendW.finish(), blendSets: this.blendSets }
        : {}),
      indices,
      triangles: indices.length / 3,
      bounds,
      parts: this.partSpans.map((span) => describePart(span, vertices, indices)),
      ...(this.dropped ? { droppedVertices: this.dropped, droppedDistance: this.droppedDistance } : {}),
    };
  }
}

/**
 * Measure a part so it can be classified.
 *
 * `upFacing` is area-weighted rather than a triangle count: terrain is a few
 * large flat polygons while a building is many small ones, so counting
 * triangles would call a house "mostly flat" as soon as it has a roof.
 */
function describePart(
  span: { name: string; start: number; count: number; glass?: boolean },
  vertices: Float32Array,
  indices: Uint32Array,
): MeshPart {
  let up = 0;
  let total = 0;
  // Locals, no array per triangle: this runs over every triangle of the file (1.7 s of a 47M-triangle theatre).
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  const end = span.start + span.count;
  for (let i = span.start; i < end; i++) {
    const o = indices[i] * 6;
    const x = vertices[o];
    const y = vertices[o + 1];
    const z = vertices[o + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  for (let i = span.start; i < end; i += 3) {
    const a = indices[i] * 6;
    const c = indices[i + 1] * 6;
    const d = indices[i + 2] * 6;
    const e1x = vertices[c] - vertices[a];
    const e1y = vertices[c + 1] - vertices[a + 1];
    const e1z = vertices[c + 2] - vertices[a + 2];
    const e2x = vertices[d] - vertices[a];
    const e2y = vertices[d + 1] - vertices[a + 1];
    const e2z = vertices[d + 2] - vertices[a + 2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const area = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (!(area > 0)) continue;
    total += area;
    // ny/area is the cosine between the face normal and world up.
    if (Math.abs(ny) / area > 0.7) up += area;
  }
  const b: MeshBounds = { minX, minY, minZ, maxX, maxY, maxZ };

  return {
    name: span.name,
    start: span.start,
    count: span.count,
    upFacing: total > 0 ? up / total : 0,
    bounds: b,
    ...(span.glass ? { glass: true } : {}),
  };
}

/**
 * Area-weighted vertex normals, for sources that ship none.
 *
 * Area weighting rather than a plain average: level geometry mixes large floor
 * quads with small trim, and an unweighted average lets the trim dominate the
 * shading of the surface it sits on.
 */
/**
 * COLOR_0 as three floats per vertex, whatever width it arrived in.
 *
 * glTF allows VEC3 or VEC4 here, so a reader that assumes one of them silently
 * mis-strides on the other and produces colours shifted by a channel per vertex
 * — which looks like a plausible palette rather than like a bug.
 */
function asRgb(raw: Float32Array, vertices: number): Float32Array | null {
  if (vertices <= 0) return null;
  const stride = Math.round(raw.length / vertices);
  if (stride === 3) return raw;
  if (stride !== 4) return null;
  const out = new Float32Array(vertices * 3);
  for (let i = 0; i < vertices; i++) {
    out[i * 3] = raw[i * 4];
    out[i * 3 + 1] = raw[i * 4 + 1];
    out[i * 3 + 2] = raw[i * 4 + 2];
  }
  return out;
}

/** Cells across the ground `woundInsideOut` looks down on. */
const LOOK_DOWN = 64;

/**
 * Whether a level without normals of its own is wound the other way round: seen from above, most of what lies on top
 * faces down. Its normals are turned then, or it is lit from below, and a cut through it shows its floors as the
 * insides of walls (`render/planLook.ts`). A sheet or two the wrong way round decides nothing.
 */
export function woundInsideOut(vertices: Float32Array, indices: Uint32Array, b: MeshBounds): boolean {
  const sx = LOOK_DOWN / Math.max(1e-6, b.maxX - b.minX);
  const sz = LOOK_DOWN / Math.max(1e-6, b.maxZ - b.minZ);
  const top = new Float32Array(LOOK_DOWN * LOOK_DOWN).fill(-Infinity);
  const faces = new Int8Array(LOOK_DOWN * LOOK_DOWN);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const [p, q, r] = [indices[i] * 6, indices[i + 1] * 6, indices[i + 2] * 6];
    const e1x = vertices[q] - vertices[p];
    const e1y = vertices[q + 1] - vertices[p + 1];
    const e1z = vertices[q + 2] - vertices[p + 2];
    const e2x = vertices[r] - vertices[p];
    const e2y = vertices[r + 1] - vertices[p + 1];
    const e2z = vertices[r + 2] - vertices[p + 2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    // Lying flat, more or less.
    if (!(ny * ny > nx * nx + nz * nz)) continue;
    const cx = Math.min(LOOK_DOWN - 1, Math.floor(((vertices[p] + vertices[q] + vertices[r]) / 3 - b.minX) * sx));
    const cz = Math.min(LOOK_DOWN - 1, Math.floor(((vertices[p + 2] + vertices[q + 2] + vertices[r + 2]) / 3 - b.minZ) * sz));
    const c = cz * LOOK_DOWN + cx;
    const y = (vertices[p + 1] + vertices[q + 1] + vertices[r + 1]) / 3;
    if (!(y > top[c])) continue;
    top[c] = y;
    faces[c] = ny > 0 ? 1 : -1;
  }
  let up = 0;
  let down = 0;
  for (const f of faces) if (f > 0) up++;
  else if (f < 0) down++;
  return down >= 8 && down > 3 * up;
}

export function computeNormals(vertices: Float32Array, indices: Uint32Array): void {
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 6;
    const b = indices[i + 1] * 6;
    const c = indices[i + 2] * 6;
    const ax = vertices[a];
    const ay = vertices[a + 1];
    const az = vertices[a + 2];
    const e1x = vertices[b] - ax;
    const e1y = vertices[b + 1] - ay;
    const e1z = vertices[b + 2] - az;
    const e2x = vertices[c] - ax;
    const e2y = vertices[c + 1] - ay;
    const e2z = vertices[c + 2] - az;
    // Un-normalised cross product: its length is twice the triangle area.
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    // Written out, no array per triangle (a 47M-triangle theatre has no normals of its own).
    vertices[a + 3] += nx;
    vertices[a + 4] += ny;
    vertices[a + 5] += nz;
    vertices[b + 3] += nx;
    vertices[b + 4] += ny;
    vertices[b + 5] += nz;
    vertices[c + 3] += nx;
    vertices[c + 4] += ny;
    vertices[c + 5] += nz;
  }
  for (let i = 0; i < vertices.length; i += 6) {
    const x = vertices[i + 3];
    const y = vertices[i + 4];
    const z = vertices[i + 5];
    const len = Math.sqrt(x * x + y * y + z * z);
    if (len > 1e-20) {
      vertices[i + 3] /= len;
      vertices[i + 4] /= len;
      vertices[i + 5] /= len;
    } else {
      vertices[i + 4] = 1;
    }
  }
}

// ---------------------------------------------------------------------- glTF

const GLB_MAGIC = 0x46546c67; // 'glTF'

interface GltfPrimitive {
  attributes: Record<string, number>;
  indices?: number;
  mode?: number;
  material?: number;
}

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
  /** Integer components standing for -1..1 or 0..1: quantised normals, UVs, colours. */
  normalized?: boolean;
}

const COMPONENT_SIZE: Record<number, number> = {
  5120: 1, // BYTE
  5121: 1, // UNSIGNED_BYTE
  5122: 2, // SHORT
  5123: 2, // UNSIGNED_SHORT
  5125: 4, // UNSIGNED_INT
  5126: 4, // FLOAT
};
const TYPE_COMPONENTS: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT4: 16,
};

/** What of a file to read: `structures` keeps only its placed objects (`structure:*` nodes), for a tiled terrain's level. */
export interface ParseOptions {
  only?: 'structures';
  /** Bytes of the level's file read so far, of its size, as ranges come in (the load line, `load/register.ts`). */
  onBytes?: (done: number, total: number) => void;
  /**
   * A level's surface maps (`<level>.surfaces.glb`, `readSurfaceSidecar`), its bytes: merged into the level's
   * materials by name (`mergeSurfaces`) before its surfaces are marked. Only asked for at Level detail: Full.
   */
  surfaceBytes?: ArrayBuffer | null;
}

/** A node the contract names a structure (`structure:*`, or `structure|*`). */
export function isStructureNode(name: string | undefined): boolean {
  return !!name && /^structure[:|]/i.test(name);
}

export function parseGlb(buffer: ArrayBuffer, opts: ParseOptions = {}): RawMesh {
  const view = new DataView(buffer);
  if (view.byteLength < 12) throw new MsgError(msg('data.modelParse.glbTooShort'));
  if (view.getUint32(0, true) !== GLB_MAGIC) {
    // A .gltf JSON file, or something else entirely.
    return parseGltfJson(new TextDecoder().decode(buffer), null, opts);
  }
  const { json, bin } = glbChunks(buffer);
  if (!json) throw new MsgError(msg('data.modelParse.glbNoJson'));
  return parseGltfJson(json, bin, opts);
}

/** A .glb's JSON, and its binary chunk where it lies in the file's own buffer (no second copy of the file). */
function glbChunks(buffer: ArrayBuffer): { json: string | null; bin: Uint8Array<ArrayBuffer> | null } {
  const { json, bin } = readWhole(chunkSteps(buffer.byteLength), new Uint8Array(buffer));
  return { json, bin: bin && new Uint8Array(buffer, bin.start, bin.length) };
}

/** Finds a .glb's chunks, asking for their heads and the JSON only. */
function* chunkSteps(size: number): ByteSteps<{ json: string | null; bin: { start: number; length: number } | null }> {
  const word = (b: Uint8Array, at: number): number => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(at, true);
  const length = word((yield { start: 0, length: 12 }).bytes, 8);
  let offset = 12;
  let json: string | null = null;
  let bin: { start: number; length: number } | null = null;

  while (offset + 8 <= Math.min(length, size)) {
    const head = (yield { start: offset, length: 8 }).bytes;
    const chunkLength = word(head, 0);
    const chunkType = word(head, 4);
    const start = offset + 8;
    if (start + chunkLength > size) break;
    if (chunkType === 0x4e4f534a) json = new TextDecoder().decode((yield { start, length: chunkLength }).bytes);
    else if (chunkType === 0x004e4942) bin = { start, length: chunkLength };
    // Chunks are 4-byte aligned.
    offset = start + chunkLength + ((4 - (chunkLength % 4)) % 4);
  }
  return { json, bin };
}

/**
 * A big .glb read by ranges (`rangeBytes.ts`): only what its parts name, each piece let go once it is in the level.
 * Null for a file that is no .glb.
 */
export async function parseGlbRanges(file: RangeBytes, opts: ParseOptions = {}): Promise<RawMesh | null> {
  if (file.size < 12) return null;
  const magic = (await file.read({ start: 0, length: 4 })).bytes;
  if (new DataView(magic.buffer, magic.byteOffset, 4).getUint32(0, true) !== GLB_MAGIC) return null;
  const { json, bin } = await readRanges(chunkSteps(file.size), file, 0, file.size);
  if (!json) throw new MsgError(msg('data.modelParse.glbNoJson'));
  return readRanges(gltfSteps(json, bin ? bin.length : null, opts), file, bin?.start ?? 0, bin?.length ?? 0);
}

/** A level's surface maps (`<level>.surfaces.glb`, any game): its materials by name, the textures and images they name. */
export interface SurfaceSidecar {
  materials: Map<string, SurfaceMaterial>;
  textures: Array<{ source?: number }>;
  images: RawImage[];
}

/** A surface file read; null for one that is none (no glb, no materials). */
export function readSurfaceSidecar(buffer: ArrayBuffer): SurfaceSidecar | null {
  if (buffer.byteLength < 12 || new DataView(buffer).getUint32(0, true) !== GLB_MAGIC) return null;
  const { json, bin } = glbChunks(buffer);
  if (!json) return null;
  try {
    const g = JSON.parse(json) as {
      materials?: Array<SurfaceMaterial & { name?: string }>;
      textures?: Array<{ source?: number }>;
      images?: Array<{ bufferView?: number; mimeType?: string; uri?: string }>;
      bufferViews?: Array<{ buffer: number; byteOffset?: number; byteLength: number }>;
    };
    const materials = new Map<string, SurfaceMaterial>();
    for (const m of g.materials ?? []) if (typeof m.name === 'string' && m.name) materials.set(m.name, m);
    if (!materials.size) return null;
    return { materials, textures: g.textures ?? [], images: readWhole(readImages(g.images ?? [], g.bufferViews ?? [], [bin ? { bytes: null, length: bin.length } : null]), bin ?? new Uint8Array(0)) };
  } catch {
    return null;
  }
}

/**
 * The level's materials with their surface maps (`readSurfaceSidecar`) joined by name: each one's normal and
 * metal/roughness maps (and factors) as the sidecar gives them, its images added to `images`, and where the sidecar
 * has a finer colour map, the level's image of it replaced by that (its cut-out and wrapping kept). New arrays; the
 * level's own are left as they are, but for `images`, which takes the sidecar's.
 */
export function mergeSurfaces<M extends SurfaceMaterial & { name?: string }>(
  materials: M[],
  textures: Array<{ source?: number; sampler?: number }>,
  images: RawImage[],
  side: SurfaceSidecar,
): { materials: M[]; textures: Array<{ source?: number; sampler?: number }> } {
  const base = images.length;
  for (const im of side.images) images.push(im);
  const texs = textures.slice();
  const added = new Map<number, number>();
  const texture = (t: { index: number; texCoord?: number } | undefined): { index: number; texCoord?: number } | undefined => {
    const source = t ? side.textures[t.index]?.source : undefined;
    if (!t || source === undefined || !side.images[source]?.bytes.length) return undefined;
    let i = added.get(t.index);
    if (i === undefined) {
      i = texs.length;
      texs.push({ source: base + source });
      added.set(t.index, i);
    }
    return { index: i, ...(t.texCoord !== undefined ? { texCoord: t.texCoord } : {}) };
  };
  const out = materials.map((m) => {
    const s = m.name ? side.materials.get(m.name) : undefined;
    if (!s) return m;
    const pbr = m.pbrMetallicRoughness ?? {};
    const sp = s.pbrMetallicRoughness ?? {};
    const finer = texture(sp.baseColorTexture);
    const own = pbr.baseColorTexture ? textures[pbr.baseColorTexture.index]?.source : undefined;
    if (finer && own !== undefined && images[own]) {
      const fine = images[texs[finer.index].source!];
      images[own] = { ...images[own], mime: fine.mime, bytes: fine.bytes };
    }
    const normal = texture(s.normalTexture);
    const mr = texture(sp.metallicRoughnessTexture);
    return {
      ...m,
      ...(normal ? { normalTexture: { ...normal, ...(s.normalTexture?.scale !== undefined ? { scale: s.normalTexture.scale } : {}) } } : {}),
      pbrMetallicRoughness: {
        ...pbr,
        ...(mr ? { metallicRoughnessTexture: mr } : {}),
        ...(sp.metallicFactor !== undefined ? { metallicFactor: sp.metallicFactor } : {}),
        ...(sp.roughnessFactor !== undefined ? { roughnessFactor: sp.roughnessFactor } : {}),
      },
    };
  });
  return { materials: out, textures: texs };
}

function parseGltfJson(jsonText: string, bin: Uint8Array<ArrayBuffer> | null, opts: ParseOptions = {}): RawMesh {
  return readWhole(gltfSteps(jsonText, bin ? bin.length : null, opts), bin ?? new Uint8Array(0));
}

/** One of a glTF's buffers: its bytes (written into the JSON), or null for the file's own binary part, asked for. */
interface GltfBuffer {
  bytes: Uint8Array<ArrayBuffer> | null;
  length: number;
}

/**
 * A primitive past this many vertices is read and added in slices of so many, an index list past so many indices
 * likewise: a theatre's ground is one primitive of 43 million vertices, 1.5 GB of columns beside the level's own.
 */
export const SLICE_VERTICES = 1 << 20;
export const SLICE_INDICES = 3 << 21;

/** Reads a glTF, asking for the parts of its binary data as it needs them (`binLength` long; null without any). */
function* gltfSteps(jsonText: string, binLength: number | null, opts: ParseOptions = {}): ByteSteps<RawMesh> {
  const gltf = JSON.parse(jsonText) as {
    meshes?: Array<{
      name?: string;
      primitives: GltfPrimitive[];
    }>;
    materials?: Array<SurfaceMaterial & {
      pbrMetallicRoughness?: { baseColorTexture?: { index: number; texCoord?: number }; baseColorFactor?: number[] };
      alphaMode?: string;
      alphaCutoff?: number;
    }>;
    extras?: { unit_metres?: unknown };
    asset?: { generator?: unknown; extras?: { env?: unknown } & LevelSays };
    textures?: Array<{ source?: number; sampler?: number }>;
    samplers?: Array<{ wrapS?: number; wrapT?: number }>;
    images?: Array<{ bufferView?: number; mimeType?: string; uri?: string }>;
    nodes?: Array<{
      name?: string;
      mesh?: number;
      children?: number[];
      matrix?: number[];
      translation?: number[];
      rotation?: number[];
      scale?: number[];
      /** A plants node (`render/plants.ts`): its trees' places, turns and sizes. */
      extensions?: { EXT_mesh_gpu_instancing?: { attributes?: Record<string, number> } };
      extras?: { kind?: unknown; lods?: unknown; lodDistances?: unknown; levels?: unknown; drawAs?: unknown; lodSource?: unknown; breakables?: unknown; fallbackGround?: unknown; r6?: { plate?: unknown } };
    }>;
    scenes?: Array<{ nodes?: number[]; extras?: { env?: unknown } }>;
    scene?: number;
    accessors?: GltfAccessor[];
    bufferViews?: Array<{ buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }>;
    buffers?: Array<{ byteLength: number; uri?: string }>;
  };

  if (!gltf.meshes?.length) throw new MsgError(msg('data.modelParse.noMeshes'));

  const buffers: Array<GltfBuffer | null> = (gltf.buffers ?? []).map((b, i) => {
    if (!b.uri) return i === 0 && binLength !== null ? { bytes: null, length: binLength } : null;
    if (b.uri.startsWith('data:')) {
      const comma = b.uri.indexOf(',');
      const bytes = base64ToBytes(b.uri.slice(comma + 1));
      return { bytes, length: bytes.length };
    }
    // External .bin files would need to be picked alongside the .gltf; a single
    // .glb avoids the problem entirely and is what exporters produce by default.
    return null;
  });

  /** An accessor's values, all or `take` of them from the `from`th on. */
  function* readAccessor(index: number | undefined, from = 0, take = Infinity): Generator<BytesWanted, Float32Array | Uint32Array | null, { bytes: Uint8Array<ArrayBuffer>; own: boolean }> {
    if (index === undefined) return null;
    const acc = gltf.accessors?.[index];
    if (!acc || acc.bufferView === undefined) return null;
    const bv = gltf.bufferViews?.[acc.bufferView];
    if (!bv) return null;
    const buf = buffers[bv.buffer];
    if (!buf) {
      throw new MsgError(msg('data.modelParse.externalBuffer'));
    }
    const comps = TYPE_COMPONENTS[acc.type] ?? 1;
    const compSize = COMPONENT_SIZE[acc.componentType] ?? 4;
    const stride = bv.byteStride ?? comps * compSize;
    const count = Math.max(0, Math.min(take, acc.count - from));
    const total = count * comps;
    if (!count) return acc.componentType === 5126 || acc.normalized ? new Float32Array(0) : new Uint32Array(0);
    const start = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0) + from * stride;
    const length = (count - 1) * stride + comps * compSize;
    if (start + length > buf.length) throw new RangeError('the file ends before what it says it holds');
    const got = buf.bytes ? { bytes: buf.bytes.subarray(start, start + length), own: false } : yield { start, length, again: stride !== comps * compSize };
    const at = got.bytes;
    // Tightly packed (the usual case): the bytes copied whole, as the little-endian values they are, not read one
    // at a time (seconds on a gigabyte file). A copy starts its own buffer, so any offset is aligned; bytes read
    // for this alone are that already.
    if (stride === comps * compSize && !acc.normalized) {
      const own = (): ArrayBuffer => (got.own && at.byteOffset === 0 && at.byteLength === at.buffer.byteLength ? at.buffer : at.slice().buffer);
      if (acc.componentType === 5126) return new Float32Array(own());
      if (acc.componentType === 5125) return new Uint32Array(own());
      if (acc.componentType === 5123) return new Uint32Array(new Uint16Array(own()));
      if (acc.componentType === 5121) return new Uint32Array(at);
    }
    const dv = new DataView(at.buffer, at.byteOffset, at.byteLength);
    const base = 0;

    // Interleaved buffer views are legal and common, so read element by element
    // rather than assuming a tight typed-array view.
    if (acc.componentType === 5126) {
      const out = new Float32Array(total);
      for (let i = 0; i < count; i++) {
        for (let c = 0; c < comps; c++) {
          out[i * comps + c] = dv.getFloat32(base + i * stride + c * 4, true);
        }
      }
      return out;
    }
    // Normalised integers (glTF core for UVs and colours, KHR_mesh_quantization
    // for normals) come back as the floats they stand for, so everything that
    // reads an attribute keeps reading floats. A large extracted course stores
    // its normals in bytes and its UVs in shorts, a third off a gigabyte file.
    if (acc.normalized) {
      const out = new Float32Array(total);
      const read =
        acc.componentType === 5120
          ? (o: number) => Math.max(dv.getInt8(o) / 127, -1)
          : acc.componentType === 5121
            ? (o: number) => dv.getUint8(o) / 255
            : acc.componentType === 5122
              ? (o: number) => Math.max(dv.getInt16(o, true) / 32767, -1)
              : (o: number) => dv.getUint16(o, true) / 65535;
      for (let i = 0; i < count; i++) {
        for (let c = 0; c < comps; c++) {
          out[i * comps + c] = read(base + i * stride + c * compSize);
        }
      }
      return out;
    }
    const out = new Uint32Array(total);
    for (let i = 0; i < count; i++) {
      for (let c = 0; c < comps; c++) {
        const o = base + i * stride + c * compSize;
        out[i * comps + c] =
          acc.componentType === 5125
            ? dv.getUint32(o, true)
            : acc.componentType === 5123
              ? dv.getUint16(o, true)
              : dv.getUint8(o);
      }
    }
    return out;
  }

  const builder = new MeshBuilder();
  const frame = levelFrame(gltf.asset?.extras, (gltf.nodes ?? []).map((n) => n.name), gltf.asset?.generator);
  builder.mirrored = frame.turn;
  // A scan laid out in the game's own world is written in centimetres; the game's laps are in metres.
  const unit = Number(gltf.extras?.unit_metres);
  if (frame.game && unit > 0) builder.unit = unit;
  builder.images = yield* readImages(gltf.images ?? [], gltf.bufferViews ?? [], buffers);
  markCutouts(gltf.materials ?? [], gltf.textures ?? [], builder.images);
  markWrapping(gltf.materials ?? [], gltf.textures ?? [], gltf.samplers ?? [], builder.images);
  // The level's surface maps beside it, at Level detail: Full (`ParseOptions.surfaceBytes`).
  const side = opts.surfaceBytes ? readSurfaceSidecar(opts.surfaceBytes) : null;
  const surfaced = side ? mergeSurfaces(gltf.materials ?? [], gltf.textures ?? [], builder.images, side) : null;
  markSurfaces(surfaced?.materials ?? gltf.materials ?? [], surfaced?.textures ?? gltf.textures ?? [], builder.images);

  /**
   * A primitive with no COLOR_0 takes its material's baseColorFactor as its
   * vertex colour, so a level whose materials carry only a colour (a track's
   * road, kerbs and grass) shows them under Colours instead of all grey. The
   * factor is used as stored, in the same space extractors write COLOR_0 in;
   * white (glTF's default) adds nothing. Where the part is textured the
   * texture is drawn and this colour stays its fallback, as COLOR_0 is.
   */
  const factorColours = (prim: { material?: number }, vertices: number): Float32Array | null => {
    const f = gltf.materials?.[prim.material ?? -1]?.pbrMetallicRoughness?.baseColorFactor;
    if (!Array.isArray(f) || f.length < 3 || vertices <= 0) return null;
    const rgb = [f[0], f[1], f[2]].map((c) => (typeof c === 'number' && Number.isFinite(c) ? Math.min(1, Math.max(0, c)) : 1));
    if (rgb.every((c) => c === 1)) return null;
    const out = new Float32Array(vertices * 3);
    for (let i = 0; i < vertices; i++) out.set(rgb, i * 3);
    return out;
  };

  /**
   * The image a primitive's base colour comes from, and the UVs that address it.
   *
   * Only the base-colour texture. Coordinates stored as normalised shorts or
   * bytes arrive here already as floats (see `readAccessor`); anything else is
   * not a texture coordinate this can use.
   */
  type Steps<T> = Generator<BytesWanted, T, { bytes: Uint8Array<ArrayBuffer>; own: boolean }>;
  function* textureOf(
    prim: { attributes: Record<string, number>; material?: number },
    from = 0,
    take = Infinity,
  ): Steps<{ image: number; uvs: Float32Array | null }> {
    const slot = gltf.materials?.[prim.material ?? -1]?.pbrMetallicRoughness?.baseColorTexture;
    if (!slot) return { image: -1, uvs: null };
    const source = gltf.textures?.[slot.index]?.source;
    if (source === undefined || !builder.images[source]?.bytes.length) return { image: -1, uvs: null };
    const raw = yield* readAccessor(prim.attributes[`TEXCOORD_${slot.texCoord ?? 0}`], from, take);
    if (!(raw instanceof Float32Array)) return { image: -1, uvs: null };
    return { image: source, uvs: raw };
  }

  /**
   * A painted primitive's blend: its material's layers (`extras.layers`: texture, slot, uv map) as a set of
   * `builder.blendSets`, one per material, and its `_LAYER_WEIGHTS` as four bytes a vertex. Null for any other
   * primitive, and for one whose layers name no image the file carries (it is drawn in its own texture alone).
   */
  const blendSetOf = new Map<number, number>();
  function* blendOf(prim: { attributes: Record<string, number>; material?: number }, image: number, from = 0, take = Infinity): Steps<{ set: number; weights: Uint32Array } | null> {
    if (image < 0 || prim.attributes._LAYER_WEIGHTS === undefined || prim.material === undefined) return null;
    let set = blendSetOf.get(prim.material);
    if (set === undefined) {
      set = -1;
      const raw = (gltf.materials?.[prim.material] as { extras?: { layers?: unknown } } | undefined)?.extras?.layers;
      const layers: RawBlendSet['layers'] = [];
      if (Array.isArray(raw)) {
        for (const l of raw as Array<{ texture?: unknown; slot?: unknown; uv?: unknown; role?: unknown; shapes?: unknown; tint?: unknown }>) {
          const source = typeof l?.texture === 'number' ? gltf.textures?.[l.texture]?.source : undefined;
          const mask = l?.role === 'mask';
          const slot = mask ? (typeof l?.shapes === 'number' ? l.shapes : -1) : typeof l?.slot === 'number' ? l.slot : -1;
          const uv = Array.isArray(l?.uv) && l.uv.length === 6 && l.uv.every((x) => typeof x === 'number' && Number.isFinite(x)) ? (l.uv as number[]) : null;
          if (source === undefined || !builder.images[source]?.bytes.length || !uv || slot < 0 || slot > 3) continue;
          const tint = !mask ? layerTint(l?.tint) : null;
          layers.push(mask ? { image: source, slot, uv, mask } : tint ? { image: source, slot, uv, tint } : { image: source, slot, uv });
        }
        // A mask alone, or one whose layer is not there, shapes nothing.
        for (let i = layers.length - 1; i >= 0; i--) {
          const m = layers[i];
          if (m.mask && !layers.some((l) => !l.mask && l.slot === m.slot)) layers.splice(i, 1);
        }
      }
      // MAX_BLEND_SETS at most: past that a painted material draws its own texture alone.
      if (layers.length && builder.blendSets.length < MAX_BLEND_SETS) {
        set = builder.blendSets.length;
        builder.blendSets.push({ layers });
      }
      blendSetOf.set(prim.material, set);
    }
    if (set < 0) return null;
    const w = yield* readAccessor(prim.attributes._LAYER_WEIGHTS, from, take);
    if (!(w instanceof Float32Array) || w.length % 4) return null;
    const n = w.length / 4;
    const weights = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      const b = (k: number) => Math.min(255, Math.max(0, Math.round(w[i * 4 + k] * 255)));
      weights[i] = (b(0) | (b(1) << 8) | (b(2) << 16) | (b(3) << 24)) >>> 0;
    }
    return { set, weights };
  }

  // The plants: per kind its shapes, and every tree as PLANT_FLOATS with its kind.
  const plantKinds: PlantKind[] = [];
  const plantTrees: Float32Array[] = [];
  const plantKindOf: Uint16Array[] = [];
  // The breakable objects of placed structures (`LevelPlants.breakables`): their ids over all nodes, each tree's, and
  // the shapes whose vertices name theirs by their node's list.
  const breakableIds: string[] = [];
  const plantPartOf: Uint32Array[] = [];
  const ownParts = new Set<PlantShape>();
  const plantMeshes = new Set<number>();
  const shapeCache = new Map<number, PlantShape | null>();
  // Whether any plant shape is drawn from an image: then the file's images go to the worker's atlas whatever the level has.
  /**
   * A primitive's colours, marked as a tint where its material multiplies its drawn texture by its `COLOR_0`
   * (`levelTint.ts`). Given only its own vertex colour: a material's factor, or the grey a shape without either
   * gets, stays the fallback it always was.
   */
  const tintOf = (
    prim: { material?: number },
    col: Float32Array | null,
    tex: { image: number; uvs: Float32Array | null },
  ): Float32Array | null =>
    col && tex.image >= 0 && tex.uvs && tintsTexture(gltf.materials?.[prim.material ?? -1]) ? markTint(col) : col;

  let plantImages = false;
  /**
   * A mesh as one shape: every triangle primitive of it (a model's bark and leaves, a house's walls, roof and
   * windows), their vertices one after the other, the solid ones' triangles first and the glass's (`isGlass`) last.
   * Each primitive's colour, or its material's (`factorColours`), and its texture's UVs and image (`textureOf`).
   */
  function* plantShape(meshIndex: number): Steps<PlantShape | null> {
    if (shapeCache.has(meshIndex)) return shapeCache.get(meshIndex)!;
    let named = false;
    const parts: { part: Float32Array | Uint32Array | null; pos: Float32Array; nrm: Float32Array | null; idx: Uint32Array; col: Float32Array; bare: boolean; uvs: Float32Array | null; image: number; glass: boolean }[] = [];
    for (const prim of gltf.meshes?.[meshIndex]?.primitives ?? []) {
      if (prim.mode !== undefined && prim.mode !== 4) continue;
      const pos = yield* readAccessor(prim.attributes.POSITION);
      if (!(pos instanceof Float32Array) || pos.length < 9) continue;
      const n = pos.length / 3;
      const idxRaw = yield* readAccessor(prim.indices);
      const idx = idxRaw instanceof Uint32Array ? idxRaw : idxRaw ? new Uint32Array(idxRaw) : Uint32Array.from({ length: n - (n % 3) }, (_, i) => i);
      const nrmRaw = yield* readAccessor(prim.attributes.NORMAL);
      const colRaw = yield* readAccessor(prim.attributes.COLOR_0);
      const tex = yield* textureOf(prim);
      const uvs = tex.uvs && tex.uvs.length >= n * 2 ? tex.uvs : null;
      const own = colRaw instanceof Float32Array ? asRgb(colRaw, n) : null;
      const said = (own && uvs ? tintOf(prim, own, tex) : own) ?? factorColours(prim, n);
      const col = said ?? new Float32Array(n * 3).fill(0.6);
      const part = yield* readAccessor(prim.attributes._BREAKABLE);
      named ||= !!part && part.length >= n;
      parts.push({ part: part && part.length >= n ? part : null, pos, nrm: nrmRaw instanceof Float32Array && nrmRaw.length >= n * 3 ? nrmRaw : null, idx, col, bare: !said, uvs, image: uvs ? tex.image : -1, glass: isGlass(gltf.materials?.[prim.material ?? -1]) });
    }
    let out: PlantShape | null = null;
    if (parts.length) {
      const nv = parts.reduce((a, q) => a + q.pos.length / 3, 0);
      const ni = parts.reduce((a, q) => a + q.idx.length, 0);
      const textured = parts.some((q) => q.uvs);
      const vertices = new Float32Array(nv * 6);
      const colours = new Float32Array(nv * 3);
      const indices = new Uint32Array(ni);
      const uvs = textured ? new Float32Array(nv * 2).fill(-1) : null;
      const imageOf = textured ? new Int16Array(nv).fill(-1) : null;
      const partOf = named ? new Uint32Array(nv) : null;
      let v = 0;
      let i = 0;
      let glass = 0;
      // The solid primitives' triangles first, then the glass's.
      for (const pass of [false, true]) {
        for (const q of parts) {
          if (q.glass !== pass) continue;
          const n = q.pos.length / 3;
          const at = new Float32Array(n * 6);
          for (let k = 0; k < n; k++) {
            at[k * 6] = q.pos[k * 3];
            at[k * 6 + 1] = q.pos[k * 3 + 1];
            at[k * 6 + 2] = q.pos[k * 3 + 2];
            if (q.nrm) {
              at[k * 6 + 3] = q.nrm[k * 3];
              at[k * 6 + 4] = q.nrm[k * 3 + 1];
              at[k * 6 + 5] = q.nrm[k * 3 + 2];
            }
          }
          if (!q.nrm) computeNormals(at, q.idx);
          vertices.set(at, v * 6);
          colours.set(q.col.subarray(0, n * 3), v * 3);
          if (partOf && q.part) partOf.set(q.part.subarray(0, n), v);
          if (uvs && imageOf && q.uvs) {
            uvs.set(q.uvs.subarray(0, n * 2), v * 2);
            imageOf.fill(q.image, v, v + n);
          }
          for (let k = 0; k < q.idx.length; k++) indices[i + k] = q.idx[k] + v;
          i += q.idx.length;
          if (pass) glass += q.idx.length;
          v += n;
        }
      }
      out = { vertices, colours, indices, ...(uvs ? { uvs, imageOf } : {}), ...(glass ? { glass } : {}), ...(parts.every((q) => q.bare) ? { bare: true } : {}), ...(partOf ? { partOf } : {}) };
      if (uvs) plantImages = true;
    }
    shapeCache.set(meshIndex, out);
    return out;
  }
  function* plantNode(node: NonNullable<typeof gltf.nodes>[number], world: Float32Array): Steps<void> {
    plantMeshes.add(node.mesh!);
    const near = yield* plantShape(node.mesh!);
    const at = node.extensions!.EXT_mesh_gpu_instancing!.attributes ?? {};
    const t = yield* readAccessor(at.TRANSLATION);
    if (!near || !(t instanceof Float32Array) || t.length < 3) return;
    const lods = Array.isArray(node.extras?.lods) ? (node.extras!.lods as unknown[]).filter((m): m is number => typeof m === 'number') : [];
    lods.forEach((m) => plantMeshes.add(m));
    // Its shapes finest first: the node's mesh, then `extras.lods` (a kind without any keeps its one shape far off too).
    const shapes = [near];
    for (const m of lods) {
      const shape = yield* plantShape(m);
      if (shape) shapes.push(shape);
    }
    if (shapes.length === 1) shapes.push(near);
    const ext = shapeExtent(near);
    const kind = plantKinds.length;
    if (kind >= 0xffff) return;
    const name = typeof node.extras?.kind === 'string' && node.extras.kind ? node.extras.kind : (node.name ?? `plants ${kind}`);
    // The game's own distances, one per shape but the last, rising (`plants.ts`, `lodDistances`); else the pixel rule.
    const rawD = node.extras?.lodDistances;
    const dists = Array.isArray(rawD) && rawD.every((d) => typeof d === 'number' && Number.isFinite(d) && d > 0) ? (rawD as number[]).slice(0, shapes.length - 1) : null;
    // A building, a wall, furniture: drawn as the level's structures are (see-through, sealed, sliced), not as a plant.
    const structure = node.extras?.drawAs === 'structure';
    // Its last shape the extractor's own stand-in (`extras.levels` names it "glyph"), not one of the game's: drawn
    // only small on screen (`plants.ts`, `PlantKind.standIn`).
    const names = node.extras?.levels;
    const standIn = lods.length > 0 && shapes.length === lods.length + 1 && Array.isArray(names) && names.length === shapes.length && STAND_IN_NAME.test(String(names[names.length - 1]));
    // Its coarser shapes simplified by the extractor, not the game's (`PlantKind.madeLods`): Full keeps the finest.
    const madeLods = node.extras?.lodSource === 'simplified';
    plantKinds.push({ name, height: Math.max(ext.top, 1e-3), low: ext.low, reach: ext.reach, lods: shapes, lodDistances: dists && dists.length ? dists : null, ...(structure ? { structure } : {}), ...(standIn ? { standIn } : {}), ...(madeLods ? { madeLods } : {}) });
    const count = t.length / 3;
    const r = yield* readAccessor(at.ROTATION);
    const sc = yield* readAccessor(at.SCALE);
    // Each tree's placement (translation, rotation, scale: glTF's T * R * S), then the node's own on top (identity, as
    // the contract has it), as the three rows of `PLANT_FLOATS`.
    const m = world;
    const hasR = r instanceof Float32Array && r.length >= count * 4;
    const hasS = sc instanceof Float32Array && sc.length >= count * 3;
    // A placement's exact affine rows (`_ROW0`.. `_ROW2`, vec4 each) where the file has them: a tile stretched along
    // the world's axes after turning, which T * R * S cannot say; they win over the three.
    const rows = [yield* readAccessor(at._ROW0), yield* readAccessor(at._ROW1), yield* readAccessor(at._ROW2)];
    const hasRows = rows.every((q) => q instanceof Float32Array && q.length >= count * 4);
    const trees = new Float32Array(count * PLANT_FLOATS);
    const a = new Float64Array(9);
    const foot = new Float64Array(3);
    for (let i = 0; i < count; i++) {
      if (hasRows) {
        for (let k = 0; k < 3; k++) {
          const q = rows[k] as Float32Array;
          a[k * 3] = q[i * 4];
          a[k * 3 + 1] = q[i * 4 + 1];
          a[k * 3 + 2] = q[i * 4 + 2];
          foot[k] = q[i * 4 + 3];
        }
      } else {
        let qx = 0;
        let qy = 0;
        let qz = 0;
        let qw = 1;
        if (hasR) {
          qx = r[i * 4];
          qy = r[i * 4 + 1];
          qz = r[i * 4 + 2];
          qw = r[i * 4 + 3];
          const ql = Math.hypot(qx, qy, qz, qw) || 1;
          qx /= ql;
          qy /= ql;
          qz /= ql;
          qw /= ql;
        }
        const sx = hasS ? sc[i * 3] : 1;
        const sy = hasS ? sc[i * 3 + 1] : 1;
        const sz = hasS ? sc[i * 3 + 2] : 1;
        // R * diag(S), row by row.
        a[0] = (1 - 2 * (qy * qy + qz * qz)) * sx;
        a[1] = 2 * (qx * qy - qz * qw) * sy;
        a[2] = 2 * (qx * qz + qy * qw) * sz;
        a[3] = 2 * (qx * qy + qz * qw) * sx;
        a[4] = (1 - 2 * (qx * qx + qz * qz)) * sy;
        a[5] = 2 * (qy * qz - qx * qw) * sz;
        a[6] = 2 * (qx * qz - qy * qw) * sx;
        a[7] = 2 * (qy * qz + qx * qw) * sy;
        a[8] = (1 - 2 * (qx * qx + qy * qy)) * sz;
        foot[0] = t[i * 3];
        foot[1] = t[i * 3 + 1];
        foot[2] = t[i * 3 + 2];
      }
      const x = foot[0];
      const y = foot[1];
      const z = foot[2];
      const o = i * PLANT_FLOATS;
      // The node's matrix (column-major m) times this one: row k of the product, and the foot moved by it.
      for (let k = 0; k < 3; k++) {
        const r0 = m[k];
        const r1 = m[4 + k];
        const r2 = m[8 + k];
        trees[o + k * 4] = r0 * a[0] + r1 * a[3] + r2 * a[6];
        trees[o + k * 4 + 1] = r0 * a[1] + r1 * a[4] + r2 * a[7];
        trees[o + k * 4 + 2] = r0 * a[2] + r1 * a[5] + r2 * a[8];
        trees[o + k * 4 + 3] = r0 * x + r1 * y + r2 * z + m[12 + k];
      }
    }
    // What of it the game can break: `extras.breakables` ids, counted from 1 by the placements' or the vertices'
    // `_BREAKABLE`; or the one placement of a node named as a baked breakable part is.
    const ids = Array.isArray(node.extras?.breakables) ? (node.extras!.breakables as unknown[]).map(String) : [];
    const base = breakableIds.length;
    const treeParts = new Uint32Array(count);
    const said = yield* readAccessor(at._BREAKABLE);
    if (said && said.length >= count) for (let i = 0; i < count; i++) treeParts[i] = said[i] >= 1 && said[i] <= ids.length ? base + said[i] : 0;
    const single = count === 1 && !ids.length ? breakableId(node.name ?? '') : null;
    if (single !== null) {
      ids.push(single);
      treeParts[0] = base + 1;
    }
    for (const s of new Set(shapes)) {
      if (!s.partOf) continue;
      // Of a shape two nodes share, or placed several times, a vertex names no one object.
      if (ownParts.has(s) || count !== 1) s.partOf = null;
      else for (let v = 0; v < s.partOf.length; v++) s.partOf[v] = s.partOf[v] >= 1 && s.partOf[v] <= ids.length ? base + s.partOf[v] : 0;
      ownParts.add(s);
    }
    breakableIds.push(...ids);
    // A structure placed twice on one spot is there once, as a baked level's repeated faces are: a shell drawn twice is
    // twice as dense.
    const kept = structure ? distinctPlacements(trees, PLANT_FLOATS) : null;
    plantPartOf.push(kept ? kept.map((i) => treeParts[i]) : treeParts);
    plantTrees.push(kept ? pickRows(trees, PLANT_FLOATS, kept) : trees);
    plantKindOf.push(new Uint16Array(kept?.length ?? count).fill(kind));
  }

  const fallback: Parameters<MeshBuilder['addFallbackGround']>[0] = [];
  /**
   * A triangle primitive into the level: in slices where it is a big one and all its attributes count alike, so
   * only a slice of it is in memory beside the level's own columns.
   */
  function* addPrimitive(prim: GltfPrimitive, world: Float32Array | null, name: string, painted: boolean): Steps<void> {
    const at = prim.attributes;
    const accessor = (i: number | undefined) => (i === undefined ? undefined : gltf.accessors?.[i]);
    const n = accessor(at.POSITION)?.count ?? 0;
    const slot = gltf.materials?.[prim.material ?? -1]?.pbrMetallicRoughness?.baseColorTexture;
    const alike = [at.NORMAL, at.COLOR_0, at._LAYER_WEIGHTS, ...(slot ? [at[`TEXCOORD_${slot.texCoord ?? 0}`]] : [])].every((i) => i === undefined || accessor(i)?.count === n);
    const slice = alike && accessor(at.POSITION)?.type === 'VEC3' && n > SLICE_VERTICES ? SLICE_VERTICES : Infinity;
    const base = builder.vertexCount;
    const start = builder.indexCount;
    for (let from = 0; ; from += slice) {
      const pos = yield* readAccessor(at.POSITION, from, slice);
      if (!(pos instanceof Float32Array)) return;
      const nrm = yield* readAccessor(at.NORMAL, from, slice);
      // COLOR_0 is optional and, per the specification, may be VEC3 or VEC4.
      // Only the colour channels are wanted; alpha on a level surface would
      // mean "see through the ground", which is not what a capture is saying.
      const colRaw = yield* readAccessor(at.COLOR_0, from, slice);
      const tex = yield* textureOf(prim, from, slice);
      const own = colRaw instanceof Float32Array ? asRgb(colRaw, pos.length / 3) : null;
      const col = own ? tintOf(prim, own, tex) : factorColours(prim, pos.length / 3);
      builder.addCorners(
        pos,
        nrm instanceof Float32Array ? nrm : null,
        world,
        col,
        tex.uvs,
        tex.image,
        painted ? yield* blendOf(prim, tex.uvs ? tex.image : -1, from, slice) : null,
      );
      if (!(from + slice < n)) break;
    }
    const indices = accessor(prim.indices)?.count ?? 0;
    for (let from = 0; ; from += SLICE_INDICES) {
      const idx = yield* readAccessor(prim.indices, from, SLICE_INDICES);
      if (idx) builder.addIndices(idx instanceof Uint32Array ? idx : new Uint32Array(idx), base);
      else builder.addRun(base, builder.vertexCount - base);
      if (!(from + SLICE_INDICES < indices) || !idx) break;
    }
    builder.endPart(name, start, isGlass(gltf.materials?.[prim.material ?? -1]));
  }

  /** What a node's mesh is to the level: placed copies, nothing (a helper), a stand-in for the ground, a part of it, or left out. */
  const roleOf = (node: NonNullable<typeof gltf.nodes>[number]): 'plants' | 'fallback' | 'part' | null => {
    if (node.mesh === undefined) return null;
    if (node.extensions?.EXT_mesh_gpu_instancing) return 'plants';
    if (isHelperMesh(node.name, gltf.meshes?.[node.mesh]?.name)) return null;
    if (!opts.only && isFallbackGround(node)) return 'fallback';
    return opts.only !== 'structures' || isStructureNode(node.name) ? 'part' : null;
  };

  /** Room for every part's vertices and indices, as the file counts them (never more than its bytes can hold). */
  const reserve = (roots: number[]): void => {
    const holds = (i: number | undefined): number => {
      const acc = i === undefined ? undefined : gltf.accessors?.[i];
      const bv = acc?.bufferView === undefined ? undefined : gltf.bufferViews?.[acc.bufferView];
      if (!acc || !bv) return 0;
      const size = bv.byteStride ?? (TYPE_COMPONENTS[acc.type] ?? 1) * (COMPONENT_SIZE[acc.componentType] ?? 4);
      return Math.max(0, Math.min(acc.count, Math.ceil(Math.min(bv.byteLength, buffers[bv.buffer]?.length ?? 0) / size))) || 0;
    };
    let vertices = 0;
    let indices = 0;
    const count = (nodeIndex: number, depth: number): void => {
      const node = depth > 64 ? undefined : gltf.nodes?.[nodeIndex];
      if (!node) return;
      if (roleOf(node) === 'part') {
        for (const prim of gltf.meshes?.[node.mesh!]?.primitives ?? []) {
          if (prim.mode !== undefined && prim.mode !== 4) continue;
          const n = holds(prim.attributes.POSITION);
          vertices += n;
          indices += prim.indices === undefined ? n : holds(prim.indices);
        }
      }
      for (const child of node.children ?? []) count(child, depth + 1);
    };
    for (const root of roots) count(root, 0);
    if (vertices) builder.reserve(vertices, indices);
  };

  function* visit(nodeIndex: number, parent: Float32Array | null, depth: number): Steps<void> {
    if (depth > 64) return;
    const node = gltf.nodes?.[nodeIndex];
    if (!node) return;
    const local = nodeMatrix(node);
    const world = parent ? multiply(parent, local) : local;

    const role = roleOf(node);
    if (role === 'plants') {
      // Its trees, kept apart and drawn instanced (`render/plants.ts`), never in the triangles.
      yield* plantNode(node, world);
    } else if (role) {
      // Collision, sound and visibility helpers the game never draws have no role: left out, so no grey slab stands in a room.
      const mesh = gltf.meshes?.[node.mesh!];
      for (const prim of mesh?.primitives ?? []) {
        // mode 4 is TRIANGLES; anything else is lines or points, not surface.
        if (prim.mode !== undefined && prim.mode !== 4) continue;
        const name = partName(node, mesh, nodeIndex);
        if (role === 'part') {
          yield* addPrimitive(prim, world, name, true);
          continue;
        }
        // A sheet that stands in for the ground only where nothing else is: cut once every other part is in.
        const pos = yield* readAccessor(prim.attributes.POSITION);
        if (!(pos instanceof Float32Array)) continue;
        const idxRaw = yield* readAccessor(prim.indices);
        fallback.push({ name, positions: pos, indices: idxRaw ? new Uint32Array(idxRaw) : null, matrix: world });
      }
    }
    for (const child of node.children ?? []) yield* visit(child, world, depth + 1);
  }

  const sceneIndex = gltf.scene ?? 0;
  let roots = gltf.scenes?.[sceneIndex]?.nodes ?? gltf.nodes?.map((_, i) => i) ?? [];
  // A tiled terrain's placed objects in order of place, so the renderers can cut them into patches of the map
  // and leave out those out of view (`ModelLevel.cullStructures`).
  if (opts.only === 'structures') roots = byPlace(roots, gltf.nodes ?? []);
  reserve(roots);
  for (const r of roots) yield* visit(r, null, 0);
  builder.addFallbackGround(fallback, FALLBACK_CELL);

  if (builder.vertexCount === 0 && !opts.only) {
    // No usable scene graph; fall back to every mesh at the origin.
    for (const [mi, mesh] of (gltf.meshes ?? []).entries()) {
      if (plantMeshes.has(mi)) continue;
      for (const prim of mesh.primitives) {
        if (prim.mode !== undefined && prim.mode !== 4) continue;
        yield* addPrimitive(prim, null, 'mesh', false);
      }
    }
  }
  const mesh = builder.finish(plantKinds.length > 0);
  if (plantKinds.length) {
    const count = plantKindOf.reduce((a, k) => a + k.length, 0);
    const trees = new Float32Array(count * PLANT_FLOATS);
    const kindOf = new Uint16Array(count);
    const partOf = new Uint32Array(count);
    let at = 0;
    plantTrees.forEach((tr, i) => {
      trees.set(tr, at * PLANT_FLOATS);
      kindOf.set(plantKindOf[i], at);
      partOf.set(plantPartOf[i], at);
      at += plantKindOf[i].length;
    });
    // In the file's own units until here: the level's are metres where the file says so.
    const unit = builder.unit;
    if (unit !== 1) {
      for (let i = 0; i < trees.length; i++) trees[i] *= unit;
      for (const k of plantKinds) k.lodDistances = k.lodDistances?.map((d) => d * unit);
    }
    if (builder.mirrored) {
      for (const shape of shapeCache.values()) if (shape) turnMesh(shape.vertices, shape.indices);
      turnPlacements(trees, PLANT_FLOATS);
    }
    mesh.plants = buildPlants(plantKinds, trees, kindOf, partOf);
    if (breakableIds.length) mesh.plants.breakables = breakableIds;
    // The placed buildings are the level's extent as baked ones are.
    mesh.bounds = withPlaced(mesh.bounds, mesh.plants);
    // Their images go to the worker's atlas too, packed with the level's (`modelWorker.ts`).
    if (plantImages && !mesh.images?.length) mesh.images = builder.images;
  }
  const env = gltf.scenes?.[sceneIndex]?.extras?.env ?? gltf.asset?.extras?.env;
  if (typeof env === 'string' && env.trim()) mesh.env = env.trim().toLowerCase();
  if (frame.game) mesh.game = frame.game;
  if (frame.says) mesh.says = frame.says;
  return mesh;
}

/**
 * Whether a material is see-through glass: `alphaMode` BLEND, as the level contract writes glass (and any part its
 * file says is glass, `extras.kind`). Drawn in the level's see-through pass (`LEVEL_GLASS_OPACITY`), not opaque. A
 * BLEND image with alpha that is not glass (a decal, a sign) is cut out at its alpha instead (`markCutouts`).
 */
/** The rows of `floats` numbers without those equal to one before them: their places; null when none repeats. */
export function distinctPlacements(rows: Float32Array, floats: number): Uint32Array | null {
  const n = rows.length / floats;
  const bits = new Uint32Array(rows.buffer, rows.byteOffset, rows.length);
  let size = 16;
  while (size < n * 2) size *= 2;
  const slots = new Int32Array(size).fill(-1);
  const out = new Uint32Array(n);
  let m = 0;
  for (let i = 0; i < n; i++) {
    let h = 0;
    for (let k = 0; k < floats; k++) h = Math.imul(h ^ bits[i * floats + k], 0x9e3779b1) ^ (h >>> 13);
    let s = (h ^ (h >>> 16)) & (size - 1);
    const same = (j: number) => {
      for (let k = 0; k < floats; k++) if (bits[i * floats + k] !== bits[j * floats + k]) return false;
      return true;
    };
    while (slots[s] >= 0 && !same(slots[s])) s = (s + 1) & (size - 1);
    if (slots[s] >= 0) continue;
    slots[s] = i;
    out[m++] = i;
  }
  return m === n ? null : out.slice(0, m);
}

function pickRows(rows: Float32Array, floats: number, at: Uint32Array): Float32Array {
  const out = new Float32Array(at.length * floats);
  at.forEach((i, k) => out.set(rows.subarray(i * floats, (i + 1) * floats), k * floats));
  return out;
}

/** How finely a fallback ground sheet is cut to fill only the free spots (`MeshBuilder.addFallbackGround`), metres. */
export const FALLBACK_CELL = 2;

/**
 * A node that is ground only where nothing else is: `extras.fallbackGround`, or Rainbow Six Siege's ground plates
 * (`extras.r6.plate`, heat3d-r6-maps): wide untextured sheets under, through and over the real floors.
 */
export function isFallbackGround(node: { extras?: { fallbackGround?: unknown; r6?: { plate?: unknown } } }): boolean {
  return node.extras?.fallbackGround === true || node.extras?.r6?.plate === true;
}

/** Names of helper meshes a game keeps for physics, sound or visibility and never draws (navigation meshes, `nav:`, are kept for clicks). */
const HELPER_MESH = /(collision|audioblocker|occluder)/i;

/** Whether a node is such a helper (`HELPER_MESH`, by node or mesh name): never drawn as level geometry. */
export function isHelperMesh(nodeName: string | undefined, meshName: string | undefined): boolean {
  return HELPER_MESH.test(nodeName ?? '') || HELPER_MESH.test(meshName ?? '');
}

export function isGlass(material: { alphaMode?: string; extras?: { kind?: unknown }; pbrMetallicRoughness?: { baseColorFactor?: number[] } } | undefined): boolean {
  if (!material) return false;
  if (material.extras?.kind === 'glass') return true;
  if (material.alphaMode !== 'BLEND') return false;
  const a = material.pbrMetallicRoughness?.baseColorFactor?.[3];
  return typeof a === 'number' && a < 0.99;
}

/** What `markSurfaces` reads of a glTF material. */
export interface SurfaceMaterial {
  pbrMetallicRoughness?: {
    baseColorTexture?: { index: number; texCoord?: number };
    metallicRoughnessTexture?: { index: number; texCoord?: number };
    metallicFactor?: number;
    roughnessFactor?: number;
  };
  normalTexture?: { index: number; texCoord?: number; scale?: number };
  occlusionTexture?: { index: number; texCoord?: number };
  extras?: { normalTexCoord?: number; kind?: unknown };
}

/**
 * Give each base-colour image its material's normal, metal/roughness and occlusion maps and its own roughness
 * and metal (`ImageSurface`), where it has any.
 *
 * Per image, as the cutoff: the atlas works in images; the first material drawing it wins. A map read with
 * another texture coordinate than the base colour is left out (its texels would not line up in the cell). As
 * on the figures, a material without a metal/roughness map is not metal unless it says so: glTF's default
 * factor 1 would make every exported surface a mirror.
 */
export function markSurfaces(materials: SurfaceMaterial[], textures: Array<{ source?: number }>, images: RawImage[]): void {
  const seen = new Set<number>();
  const fin = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d);
  for (const material of materials) {
    const pbr = material.pbrMetallicRoughness;
    const slot = pbr?.baseColorTexture;
    const source = slot ? textures[slot.index]?.source : undefined;
    if (source === undefined || !images[source] || seen.has(source)) continue;
    const set = slot!.texCoord ?? 0;
    const map = (t: { index: number; texCoord?: number } | undefined, texCoord = t?.texCoord ?? 0) => {
      const i = t && texCoord === set ? textures[t.index]?.source : undefined;
      return i !== undefined && i !== source && images[i]?.bytes.length ? i : undefined;
    };
    const normal = map(material.normalTexture, material.extras?.normalTexCoord ?? material.normalTexture?.texCoord ?? 0);
    const mr = map(pbr?.metallicRoughnessTexture);
    const ao = map(material.occlusionTexture);
    const rough = pbr?.roughnessFactor;
    const metal = pbr?.metallicFactor;
    if (normal === undefined && mr === undefined && ao === undefined && rough === undefined && metal === undefined) continue;
    seen.add(source);
    images[source].surface = {
      ...(normal !== undefined ? { normal } : {}),
      normalScale: typeof material.normalTexture?.scale === 'number' && Number.isFinite(material.normalTexture.scale) ? material.normalTexture.scale : 1,
      ...(mr !== undefined ? { mr } : {}),
      ...(ao !== undefined ? { ao } : {}),
      rough: fin(rough, 1),
      metal: fin(metal, mr !== undefined ? 1 : 0),
    };
  }
}

/**
 * Give each image a MASK material draws its cutoff (glTF's default, 0.5, when
 * the material states none).
 *
 * Per image rather than per material because the atlas works in images: the
 * cutoff is applied to the image's texels there, once, and the shaders then
 * test every textured fragment against one fixed threshold. An image some
 * material draws opaque and another masked is treated as masked.
 */
export function markCutouts(
  materials: Array<{
    pbrMetallicRoughness?: { baseColorTexture?: { index: number }; baseColorFactor?: number[] };
    alphaMode?: string;
    alphaCutoff?: number;
    extras?: { kind?: unknown };
  }>,
  textures: Array<{ source?: number }>,
  images: RawImage[],
): void {
  for (const material of materials) {
    // A see-through image that is not glass (a decal, a sign: BLEND at full opacity) is cut out at half its alpha.
    if (material.alphaMode !== 'MASK' && !(material.alphaMode === 'BLEND' && !isGlass(material))) continue;
    const slot = material.pbrMetallicRoughness?.baseColorTexture;
    const source = slot ? textures[slot.index]?.source : undefined;
    if (source === undefined || !images[source]) continue;
    // A JPEG has no alpha to cut at: left opaque, so the atlas stays a JPEG.
    if (material.alphaMode === 'BLEND' && /jpe?g/i.test(images[source].mime)) continue;
    images[source].cutoff = material.alphaCutoff ?? 0.5;
  }
}

/** glTF's CLAMP_TO_EDGE; REPEAT (10497) is the default, MIRRORED_REPEAT (33648) is drawn as REPEAT. */
const CLAMP_TO_EDGE = 33071;

/**
 * Note, per image, whether its base-colour textures repeat along each axis.
 *
 * Per image for the same reason as the cutoff: the atlas works in images. An
 * image one texture repeats and another clamps is treated as repeating; it
 * only becomes a tile where its UVs actually leave 0..1, which a clamping
 * material's do not need to.
 */
export function markWrapping(
  materials: Array<{ pbrMetallicRoughness?: { baseColorTexture?: { index: number } } }>,
  textures: Array<{ source?: number; sampler?: number }>,
  samplers: Array<{ wrapS?: number; wrapT?: number }>,
  images: RawImage[],
): void {
  const seen = new Set<number>();
  for (const material of materials) {
    const slot = material.pbrMetallicRoughness?.baseColorTexture;
    const texture = slot ? textures[slot.index] : undefined;
    const source = texture?.source;
    if (source === undefined || !images[source]) continue;
    const sampler = texture?.sampler !== undefined ? samplers[texture.sampler] : undefined;
    const u = (sampler?.wrapS ?? 10497) !== CLAMP_TO_EDGE;
    const v = (sampler?.wrapT ?? 10497) !== CLAMP_TO_EDGE;
    const image = images[source];
    image.repeatU = seen.has(source) ? image.repeatU || u : u;
    image.repeatV = seen.has(source) ? image.repeatV || v : v;
    seen.add(source);
  }
}

/**
 * The file's images, still encoded.
 *
 * Embedded ones only - a buffer view, or a `data:` URI. An image referenced by
 * a relative path would have to be picked alongside the file, and a missing one
 * leaves its slot empty so every later image keeps its index.
 */
function* readImages(
  images: Array<{ bufferView?: number; mimeType?: string; uri?: string }>,
  views: Array<{ buffer: number; byteOffset?: number; byteLength: number }>,
  buffers: Array<GltfBuffer | null>,
): ByteSteps<RawImage[]> {
  const out: RawImage[] = [];
  for (const image of images) {
    if (image.bufferView !== undefined) {
      const view = views[image.bufferView];
      const buffer = view ? buffers[view.buffer] : null;
      const start = Math.min(view?.byteOffset ?? 0, buffer?.length ?? 0);
      const length = buffer ? Math.min(view.byteLength, buffer.length - start) : 0;
      let bytes: Uint8Array<ArrayBuffer> = new Uint8Array(0);
      if (buffer?.bytes) bytes = buffer.bytes.slice(start, start + length);
      else if (length) {
        const got = yield { start, length };
        bytes = got.own ? got.bytes : got.bytes.slice();
      }
      out.push({ mime: image.mimeType ?? '', bytes });
    } else if (image.uri?.startsWith('data:')) {
      const comma = image.uri.indexOf(',');
      const header = image.uri.slice(5, comma);
      out.push({ mime: image.mimeType ?? header.split(';')[0], bytes: base64ToBytes(image.uri.slice(comma + 1)) });
    } else out.push({ mime: image.mimeType ?? '', bytes: new Uint8Array(0) });
  }
  return out;
}

/**
 * Best available name for a primitive, for classification.
 *
 * Node name first: exporters put the meaningful label there ("Terrain",
 * "House_03") while mesh names are often generic. Falls back to an index so
 * every part is at least distinguishable.
 */
function partName(
  node: { name?: string },
  mesh: { name?: string } | undefined,
  nodeIndex: number,
): string {
  return node.name || mesh?.name || `node_${nodeIndex}`;
}

/**
 * Nodes in order of place: by the Z-order (Morton) code of the 256 m cell their
 * translation (x, z) falls in, so nodes near each other come together.
 */
export function byPlace(roots: number[], nodes: Array<{ matrix?: number[]; translation?: number[] }>): number[] {
  const CELL = 256;
  const spread = (v: number) => {
    let x = Math.max(0, Math.min(0xffff, v)) >>> 0;
    x = (x | (x << 8)) & 0x00ff00ff;
    x = (x | (x << 4)) & 0x0f0f0f0f;
    x = (x | (x << 2)) & 0x33333333;
    x = (x | (x << 1)) & 0x55555555;
    return x >>> 0;
  };
  const keyed = roots.map((r, i) => {
    const n = nodes[r];
    const x = n?.matrix ? n.matrix[12] : (n?.translation?.[0] ?? 0);
    const z = n?.matrix ? n.matrix[14] : (n?.translation?.[2] ?? 0);
    // Offset so a map either side of the origin stays in range (+-8 M metres).
    const cx = Math.floor((Number.isFinite(x) ? x : 0) / CELL) + 0x8000;
    const cz = Math.floor((Number.isFinite(z) ? z : 0) / CELL) + 0x8000;
    return { r, i, k: (spread(cx) | (spread(cz) << 1)) >>> 0 };
  });
  keyed.sort((a, b) => a.k - b.k || a.i - b.i);
  return keyed.map((e) => e.r);
}

function nodeMatrix(node: {
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}): Float32Array {
  if (node.matrix) return new Float32Array(node.matrix);
  const t = node.translation ?? [0, 0, 0];
  const r = node.rotation ?? [0, 0, 0, 1];
  const s = node.scale ?? [1, 1, 1];
  const [x, y, z, w] = r;
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  // Column-major, matching glTF's own convention.
  return new Float32Array([
    (1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
    (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
    (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ]);
}

function multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ----------------------------------------------------------------------- OBJ

export function parseObj(text: string): RawMesh {
  // Typed, as in `MeshBuilder`: a plain array stops growing at a length the
  // browser chooses, as low as 64M elements.
  const pos = new GrowableF32();
  const nrm = new GrowableF32();
  const outPos = new GrowableF32();
  const outNrm = new GrowableF32();
  // One index list per `o`/`g` block. Object names are the strongest signal for
  // telling terrain from the buildings standing on it, so they are preserved
  // rather than flattened into a single mesh.
  const groups: Array<{ name: string; idx: GrowableU32 }> = [];
  let current: { name: string; idx: GrowableU32 } = { name: 'mesh', idx: new GrowableU32(1024) };
  groups.push(current);
  // Vertex/normal pairs are deduplicated so shared corners stay shared, which is
  // what lets the simplifier collapse across them later.
  const cache = new Map<string, number>();

  /** Component `c` of item `i` in a column of triples; 0 past its end. */
  const read = (column: GrowableF32, i: number, c: number): number =>
    i >= 0 && i * 3 + c < column.length ? column.raw()[i * 3 + c] : 0;

  const emit = (vRef: number, nRef: number): number => {
    const key = `${vRef}/${nRef}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const id = outPos.length / 3;
    for (let c = 0; c < 3; c++) outPos.push(read(pos, vRef, c));
    for (let c = 0; c < 3; c++) outNrm.push(nRef >= 0 ? read(nrm, nRef, c) : 0);
    cache.set(key, id);
    return id;
  };

  const resolve = (raw: number, count: number) => (raw < 0 ? count + raw : raw - 1);

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (line.length === 0 || line[0] === '#') continue;
    const sp = line.indexOf(' ');
    const tag = sp < 0 ? line : line.slice(0, sp);
    if (tag === 'o' || tag === 'g') {
      const name = sp < 0 ? '' : line.slice(sp + 1).trim();
      // Reuse the initial group if nothing has been emitted into it yet, so a
      // file that opens with `o Terrain` does not leave an empty part behind.
      if (current.idx.length === 0) {
        current.name = name || current.name;
      } else {
        current = { name: name || `group_${groups.length}`, idx: new GrowableU32(1024) };
        groups.push(current);
      }
    } else if (tag === 'v') {
      const p = line.slice(sp + 1).trim().split(/\s+/);
      for (let c = 0; c < 3; c++) pos.push(Number(p[c]) || 0);
    } else if (tag === 'vn') {
      const p = line.slice(sp + 1).trim().split(/\s+/);
      for (let c = 0; c < 3; c++) nrm.push(Number(p[c]) || 0);
    } else if (tag === 'f') {
      const parts = line.slice(sp + 1).trim().split(/\s+/);
      const corners: number[] = [];
      for (const part of parts) {
        const bits = part.split('/');
        const v = resolve(Number(bits[0]), pos.length / 3);
        const n = bits[2] ? resolve(Number(bits[2]), nrm.length / 3) : -1;
        corners.push(emit(v, n));
      }
      // Fan-triangulate: OBJ faces are arbitrary convex polygons.
      for (let i = 2; i < corners.length; i++) {
        current.idx.push(corners[0]);
        current.idx.push(corners[i - 1]);
        current.idx.push(corners[i]);
      }
    }
  }

  const builder = new MeshBuilder();
  const base = builder.addVertices(outPos.finish(), outNrm.finish());
  for (const g of groups) builder.addPart(g.name, g.idx.finish(), base);
  return builder.finish();
}

// ----------------------------------------------------------------------- STL

export function parseStl(buffer: ArrayBuffer): RawMesh {
  const view = new DataView(buffer);
  // Binary STL: 80-byte header, then a u32 count, then 50 bytes per triangle.
  const expected = (n: number) => 84 + n * 50;
  const asciiish = new TextDecoder().decode(new Uint8Array(buffer, 0, Math.min(256, buffer.byteLength)));
  if (buffer.byteLength >= 84) {
    const count = view.getUint32(80, true);
    if (expected(count) === buffer.byteLength) return parseStlBinary(view, count);
  }
  if (/^\s*solid/i.test(asciiish)) return parseStlAscii(new TextDecoder().decode(buffer));
  if (buffer.byteLength >= 84) return parseStlBinary(view, view.getUint32(80, true));
  throw new MsgError(msg('data.modelParse.badStl'));
}

function parseStlBinary(view: DataView, count: number): RawMesh {
  const positions = new Float32Array(count * 9);
  const normals = new Float32Array(count * 9);
  let o = 84;
  for (let t = 0; t < count; t++) {
    if (o + 50 > view.byteLength) break;
    const nx = view.getFloat32(o, true);
    const ny = view.getFloat32(o + 4, true);
    const nz = view.getFloat32(o + 8, true);
    for (let v = 0; v < 3; v++) {
      const p = o + 12 + v * 12;
      positions[t * 9 + v * 3] = view.getFloat32(p, true);
      positions[t * 9 + v * 3 + 1] = view.getFloat32(p + 4, true);
      positions[t * 9 + v * 3 + 2] = view.getFloat32(p + 8, true);
      normals[t * 9 + v * 3] = nx;
      normals[t * 9 + v * 3 + 1] = ny;
      normals[t * 9 + v * 3 + 2] = nz;
    }
    o += 50;
  }
  const builder = new MeshBuilder();
  builder.addTriangleSoup(positions, normals, null, null);
  return builder.finish();
}

function parseStlAscii(text: string): RawMesh {
  const positions: number[] = [];
  const normals: number[] = [];
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (line.startsWith('facet normal')) {
      const p = line.split(/\s+/);
      nx = Number(p[2]) || 0;
      ny = Number(p[3]) || 0;
      nz = Number(p[4]) || 0;
    } else if (line.startsWith('vertex')) {
      const p = line.split(/\s+/);
      positions.push(Number(p[1]) || 0, Number(p[2]) || 0, Number(p[3]) || 0);
      normals.push(nx, ny, nz);
    }
  }
  const builder = new MeshBuilder();
  builder.addTriangleSoup(new Float32Array(positions), new Float32Array(normals), null, null);
  return builder.finish();
}

// ----------------------------------------------------------------------- PLY

export function parsePly(buffer: ArrayBuffer): RawMesh {
  const head = new TextDecoder().decode(new Uint8Array(buffer, 0, Math.min(4096, buffer.byteLength)));
  const endIdx = head.indexOf('end_header');
  if (endIdx < 0) throw new MsgError(msg('data.modelParse.noPlyHeader'));
  const header = head.slice(0, endIdx);
  if (!/format\s+ascii/i.test(header)) {
    throw new MsgError(msg('data.modelParse.binaryPly'));
  }
  const text = new TextDecoder().decode(buffer);
  const bodyStart = text.indexOf('\n', text.indexOf('end_header')) + 1;
  const vertexCount = Number(/element\s+vertex\s+(\d+)/i.exec(header)?.[1] ?? 0);
  const faceCount = Number(/element\s+face\s+(\d+)/i.exec(header)?.[1] ?? 0);
  const lines = text.slice(bodyStart).split('\n');

  const positions = new Float32Array(vertexCount * 3);
  for (let i = 0; i < vertexCount; i++) {
    const p = (lines[i] ?? '').trim().split(/\s+/);
    positions[i * 3] = Number(p[0]) || 0;
    positions[i * 3 + 1] = Number(p[1]) || 0;
    positions[i * 3 + 2] = Number(p[2]) || 0;
  }
  const idx: number[] = [];
  for (let f = 0; f < faceCount; f++) {
    const p = (lines[vertexCount + f] ?? '').trim().split(/\s+/);
    const n = Number(p[0]) || 0;
    for (let i = 2; i < n; i++) {
      idx.push(Number(p[1]), Number(p[i]), Number(p[i + 1]));
    }
  }
  const builder = new MeshBuilder();
  builder.addTriangleSoup(positions, null, new Uint32Array(idx), null);
  return builder.finish();
}

/**
 * A model the worker reads from an address itself (a level of the levels
 * folder): straight into its own memory, never held as a Blob. A page's Blobs
 * live in the browser's blob store, which a few gigabytes of levels one after
 * another fill (it frees one only when the page lets go of its File), and then
 * every next fetch of a level failed.
 */
export interface ModelUrl {
  name: string;
  url: string;
}

/**
 * A response's bytes, read piece by piece into one buffer of its length: the
 * browser's own `arrayBuffer()` gives up past about 2 GB, and a big theatre's
 * level is more.
 */
async function bodyBytes(r: Response): Promise<ArrayBuffer> {
  const len = Number(r.headers.get('content-length'));
  if (!r.body || !(len > 0)) return r.arrayBuffer();
  const out = new Uint8Array(len);
  const reader = r.body.getReader();
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > len) throw new Error('the file is longer than the server said');
    out.set(value, at);
    at += value.length;
  }
  return at === len ? out.buffer : out.slice(0, at).buffer;
}

/**
 * A picked file's bytes, read a slice at a time into one buffer of its size:
 * `File.arrayBuffer()` fails past about 2 GB ("The requested file could not be
 * read"), and a big theatre's level is more.
 */
export async function fileBytes(file: Blob, slice = 64 * 1024 * 1024): Promise<ArrayBuffer> {
  if (file.size <= slice) return file.arrayBuffer();
  const out = new Uint8Array(file.size);
  for (let at = 0; at < file.size; at += slice) {
    out.set(new Uint8Array(await file.slice(at, Math.min(file.size, at + slice)).arrayBuffer()), at);
  }
  return out.buffer;
}

/** A file up to this size is read whole, a bigger .glb by ranges. */
export const WHOLE_BYTES = 64 * 1024 * 1024;

/**
 * A model behind a URL: its bytes, or its ranges where it is bigger than `WHOLE_BYTES` and the server gives ranges
 * (a server that does not answers with the whole file, which is then read).
 */
/** A range reader that says how many bytes came in, of the file's size. */
function counted(size: number, read: (start: number, length: number) => Promise<ArrayBuffer>, onBytes?: (done: number, total: number) => void, had = 0) {
  if (!onBytes) return read;
  let got = had;
  return async (start: number, length: number) => {
    const b = await read(start, length);
    got += b.byteLength;
    onBytes(Math.min(got, size), size);
    return b;
  };
}

async function openUrl(url: string, onBytes?: (done: number, total: number) => void): Promise<ArrayBuffer | RangeBytes> {
  let r = await fetch(url, { headers: { Range: `bytes=0-${WHOLE_BYTES - 1}` } });
  const size = r.status === 206 ? Number(/\/(\d+)$/.exec(r.headers.get('content-range') ?? '')?.[1] ?? NaN) : NaN;
  // An empty file has no range; and a part of a file of unknown size says nothing of the rest.
  if (r.status === 416 || (r.status === 206 && !(size > 0))) r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const head = await bodyBytes(r);
  if (!(size > head.byteLength)) return head;
  onBytes?.(head.byteLength, size);
  return new RangeBytes(
    size,
    counted(
      size,
      async (start, length) => {
        const part = await fetch(url, { headers: { Range: `bytes=${start}-${start + length - 1}` } });
        if (part.status !== 206) throw new Error(part.ok ? 'the server gave no range' : `HTTP ${part.status}`);
        return bodyBytes(part);
      },
      onBytes,
      head.byteLength,
    ),
    head,
  );
}

/**
 * Parse by extension. `surfaces`: the level's surface maps beside it (`ParseOptions.surfaceBytes`); one that cannot
 * be read leaves the level as it is, without them.
 */
export async function parseModel(file: File | ModelUrl, opts: ParseOptions = {}, surfaces?: File | ModelUrl | null): Promise<RawMesh> {
  if (surfaces && !opts.surfaceBytes) {
    let bytes: ArrayBuffer | null = null;
    try {
      if ('url' in surfaces) {
        const r = await fetch(surfaces.url);
        bytes = r.ok ? await bodyBytes(r) : null;
      } else bytes = await fileBytes(surfaces);
    } catch {
      bytes = null;
    }
    if (bytes) opts = { ...opts, surfaceBytes: bytes };
  }
  const format = detectModelFormat(file.name);
  if (!format) throw new MsgError(msg('data.modelParse.unsupported', { file: file.name }));
  let buffer: ArrayBuffer;
  const glb = format === 'glb' || format === 'gltf';
  if (glb) {
    const src =
      'url' in file
        ? await openUrl(file.url, opts.onBytes)
        : file.size > WHOLE_BYTES
          ? new RangeBytes(file.size, counted(file.size, (start, length) => file.slice(start, start + length).arrayBuffer(), opts.onBytes))
          : await fileBytes(file);
    if (src instanceof RangeBytes) {
      const mesh = await parseGlbRanges(src, opts);
      if (mesh) return mesh;
      // Not a .glb after all (a .gltf of text): whole.
      buffer = (await src.read({ start: 0, length: src.size })).bytes.slice().buffer;
    } else buffer = src;
    return parseGlb(buffer, opts);
  }
  if ('url' in file) {
    const r = await fetch(file.url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    buffer = await bodyBytes(r);
  } else {
    if (format === 'obj') return parseObj(await file.text());
    buffer = await fileBytes(file);
  }
  if (format === 'obj') return parseObj(new TextDecoder().decode(buffer));
  if (format === 'stl') return parseStl(buffer);
  return parsePly(buffer);
}
