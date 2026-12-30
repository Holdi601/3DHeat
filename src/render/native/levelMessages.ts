/**
 * The level's messages to the native viewport (`viewport_level`, sent in 4 MB parts and one after
 * the other): what the WebGPU renderer uploads in `setLevel`, `uploadMesh`, `loadAtlas` and
 * `setWorldTiles`, as bytes the viewport reads (`native/crates/viewport/src/occlusion.rs`,
 * `LevelMesh::parse` and `Renderer::level_message`).
 *
 * Each message is a kind word, then its body:
 *
 * - `LEVEL_NONE`: no level (and no map);
 * - `LEVEL_MESH`: a mesh id (0 the level, else a world tile), a 10-word head (vertex floats,
 *   ground indices, has colours, structure indices, edge indices, water indices, has UVs (3: and painted ground's layer weights after the tile table, `ModelLevel.uvBlend`), tile
 *   numbers (0 none, 1 u32, 2 u16 padded to a whole word), tile-table floats, the structure
 *   indices' glass at their end (`ModelLevel.structureGlass`) with the top bit set when it is the
 *   same level again with other index sets, its texture kept), the bounds (6 floats), then
 *   positions+normals, colours, UVs, tile numbers, the tile table and the four index sets. The
 *   viewport cuts a big level into slabs of at most `SLAB_BYTES` a buffer (src/render/levelSlabs.ts);
 * - `LEVEL_IMAGE`: a mesh id, width, height, mip count, then each level's RGBA (the level's
 *   atlas, a tile's image), each half the one before;
 * - `LEVEL_SURFACE`: as `LEVEL_IMAGE`, the level's surface atlas (normal, roughness, metal; mesh 0 only);
 * - `LEVEL_MAP`: an image level's picture: width, height, RGBA;
 * - `LEVEL_DROP`: a world tile's id, gone (`0xffffffff`: every tile);
 * - `LEVEL_INDICES`: the level's ground, structure and edge index counts, then the sets, then the
 *   structure set's glass at its end - a new simplification put in place of the old, vertices and
 *   texture kept (`setLevelIndices`).
 */
import { ATLAS_MIP_LEVELS, isRawAtlas, rawAtlasPieces } from '../../data/atlas';
import { levelAtlas, type ModelLevel } from '../level';
import { bytesOf } from './messageParts';

export const LEVEL_NONE = 0;
export const LEVEL_MESH = 1;
export const LEVEL_IMAGE = 2;
export const LEVEL_MAP = 3;
export const LEVEL_DROP = 4;
/** A new simplification of the loaded level (`setLevelIndices`): ground, structure and edge counts, then the three sets. */
export const LEVEL_INDICES = 8;
/** The level's surface atlas (`ModelLevel.surface`: normal, roughness, metal), laid out as `LEVEL_IMAGE`. */
export const LEVEL_SURFACE = 9;
/**
 * The tiles' places (`tileRects`) in the level's next atlas, and whether a surface atlas follows it (`setLevelTextures`):
 * the viewport puts them on the meshes with that atlas, so the old atlas is never drawn by the new places. The placed
 * kinds' own places (`LevelPlants.tileRects`) lie behind the level's: painted ground adds rows to its table alone.
 */
export const LEVEL_TILES = 12;

/**
 * The largest texture side the viewport is sent where the caller names no other (wgpu's default limit); larger ones are
 * scaled down, as `loadAtlas` does on a smaller device. A level's atlas is sent up to the card's own limit.
 */
export const NATIVE_TEXTURE_LIMIT = 8192;

/**
 * What of a model level goes to the viewport (`setLevel`): its mesh when it has triangles of its own (ground,
 * structures or water), and its atlas (`levelAtlas`) either way. A level whose shapes are all
 * placed kinds (`plants.ts`) has no mesh, and its plants draw from the atlas: sent only with a mesh, the app drew
 * such a level grey where the browser drew it textured.
 */
export function levelSends(
  level: Pick<ModelLevel, 'indices' | 'structureIndices' | 'waterIndices' | 'atlas' | 'uvs' | 'plants'>,
): { mesh: boolean; atlas: Blob | null } {
  const mesh = level.indices.length > 0 || (level.structureIndices?.length ?? 0) > 0 || (level.waterIndices?.length ?? 0) > 0;
  return { mesh, atlas: levelAtlas(level) };
}

export interface MeshSource {
  vertices: Float32Array;
  colours?: Float32Array | null;
  uvs?: Float32Array | null;
  uvTiles?: ArrayLike<number> | null;
  tileRects?: Float32Array | null;
  /** Painted ground's layer weights (`ModelLevel.uvBlend`), sent only with the tiles. */
  uvBlend?: Uint32Array | null;
  indices: Uint32Array;
  structureIndices?: Uint32Array | null;
  /** The structure indices' glass at their end (`ModelLevel.structureGlass`). */
  structureGlass?: number;
  structureEdges?: Uint32Array | null;
  waterIndices?: Uint32Array | null;
  bounds?: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number } | null;
}

const NONE = new Uint32Array(0);

/**
 * `LEVEL_MESH`: the mesh as `uploadMesh` takes it (colours, UVs and tiles only when whole), as its
 * pieces in order (`MessageBytes`): the head, then views of the level's own arrays, which the
 * parts copy from directly. A 1.45 GB theatre made into one message first was a 400 ms frame.
 */
export function meshMessage(id: number, m: MeshSource, keepTexture = false): Uint8Array[] {
  const nv = m.vertices.length - (m.vertices.length % 6);
  const n = nv / 6;
  const colours = m.colours && m.colours.length >= n * 3 ? m.colours.subarray(0, n * 3) : null;
  const uvs = m.uvs && m.uvs.length >= n * 2 ? m.uvs.subarray(0, n * 2) : null;
  const tiles = uvs && m.uvTiles && m.uvTiles.length >= n && m.tileRects ? m.uvTiles : null;
  const rects = tiles ? m.tileRects! : null;
  const blend = tiles && m.uvBlend && m.uvBlend.length >= n ? m.uvBlend.subarray(0, n) : null;
  const sets = [m.indices, m.structureIndices ?? NONE, m.structureEdges ?? NONE, m.waterIndices ?? NONE];
  const head = new ArrayBuffer(18 * 4);
  const u = new Uint32Array(head);
  const f = new Float32Array(head);
  u.set([LEVEL_MESH, id >>> 0, nv, sets[0].length, colours ? 1 : 0, sets[1].length, sets[2].length, sets[3].length, uvs ? (blend ? 3 : 1) : 0, tiles ? 1 : 0, rects?.length ?? 0, (Math.min(sets[1].length, m.structureGlass ?? 0) | (keepTexture ? 0x8000_0000 : 0)) >>> 0]);
  const b = m.bounds;
  if (b) f.set([b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ], 12);
  else f.set([-Infinity, -Infinity, -Infinity, Infinity, Infinity, Infinity], 12);
  const out = [new Uint8Array(head), bytesOf(m.vertices.subarray(0, nv))];
  if (colours) out.push(bytesOf(colours));
  if (uvs) out.push(bytesOf(uvs));
  if (tiles) {
    // 16-bit ones as they are (2 in the head), the viewport widens them: widened here, a 1 GB map's held the frame 20 ms.
    if (tiles instanceof Uint16Array) {
      u[9] = 2;
      out.push(bytesOf(tiles.subarray(0, n)));
      if (n % 2) out.push(new Uint8Array(2));
    } else {
      const wide = tiles instanceof Uint32Array ? tiles.subarray(0, n) : Uint32Array.from(Array.prototype.slice.call(tiles, 0, n) as number[]);
      out.push(bytesOf(wide));
    }
  }
  if (rects) out.push(bytesOf(rects));
  if (blend) out.push(bytesOf(blend));
  for (const s of sets) if (s.length) out.push(bytesOf(s));
  return out;
}

/** A bitmap's RGBA, as `copyExternalImageToTexture` takes it (not premultiplied). */
export function bitmapPixels(b: ImageBitmap): Uint8Array {
  const c = new OffscreenCanvas(b.width, b.height);
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) throw new Error('no 2d context');
  g.drawImage(b, 0, 0);
  const d = g.getImageData(0, 0, b.width, b.height);
  return new Uint8Array(d.data.buffer, d.data.byteOffset, d.data.byteLength);
}

/**
 * `LEVEL_IMAGE` or `LEVEL_MAP` from its levels' pixels (the first the full size), in parts: the
 * levels go as they lie. Copied into one message, an 8k atlas's 360 MB held the page for 370 ms.
 */
export function imageMessage(kind: typeof LEVEL_IMAGE | typeof LEVEL_MAP | typeof LEVEL_SURFACE, id: number, width: number, height: number, levels: (Uint8Array | Blob)[]): (Uint8Array | Blob)[] {
  const head = kind === LEVEL_MAP ? [kind, width, height] : [kind, id >>> 0, width, height, levels.length];
  return [new Uint8Array(new Uint32Array(head).buffer), ...levels];
}

/** `LEVEL_TILES`: the tiles' rectangles in the next atlas, and whether a surface atlas follows. */
export function tilesMessage(rects: Float32Array | null | undefined, surface: boolean, plants?: Float32Array | null): Uint8Array {
  const n = rects?.length ?? 0;
  const out = new Uint8Array(12 + (n + (plants?.length ?? 0)) * 4);
  new Uint32Array(out.buffer, 0, 3).set([LEVEL_TILES, n, surface ? 1 : 0]);
  if (rects) new Float32Array(out.buffer, 12, n).set(rects);
  if (plants) new Float32Array(out.buffer, 12 + n * 4).set(plants);
  return out;
}

/**
 * `LEVEL_SURFACE` for a level's surface atlas (normal, roughness, metal; `ModelLevel.surface`), raw as the model
 * worker makes it (`composeSurface`): its levels as they lie, up to `limit`; null for none, an encoded one (the
 * library's copy, drawn without its maps) or when `stale` turns true on the way. A level's surface maps file
 * (`<Level>.surfaces.glb`) reaches the app's viewport by this, as it reaches the web renderers by `level.surface`.
 */
export async function levelSurfaceMessage(
  surface: Blob | null | undefined,
  mipCap: number,
  stale: () => boolean,
  limit = NATIVE_TEXTURE_LIMIT,
): Promise<(Uint8Array | Blob)[] | null> {
  if (!surface || !isRawAtlas(surface)) return null;
  const img = await imageLevels(surface, mipCap, stale, true, limit);
  return img && !stale() ? imageMessage(LEVEL_SURFACE, 0, img.width, img.height, img.levels) : null;
}

/**
 * `loadAtlas`'s levels: the atlas decoded, shrunk to `limit`, and each mip level from the one
 * above by the browser's scaler, `ATLAS_MIP_LEVELS` at most (`mipCap`), as RGBA. Null if `stale`
 * turns true on the way.
 */
export async function imageLevels(
  source: Blob | ImageBitmap,
  mipCap: number,
  stale: () => boolean,
  chain = true,
  limit = NATIVE_TEXTURE_LIMIT,
): Promise<{ width: number; height: number; levels: (Uint8Array | Blob)[] } | null> {
  if (source instanceof Blob && isRawAtlas(source)) {
    // A raw atlas (`RAW_ATLAS_TYPE`) has its levels already: nothing decoded or scaled here.
    // Pieces of the Blob, read a window at a time as they are copied (`messageParts.ts`), never whole here.
    const raw = await rawAtlasPieces(source, limit, Math.max(1, mipCap));
    if (!raw || stale()) return null;
    return raw;
  }
  // Every bitmap made here is closed at the end; a bitmap passed in belongs to its caller.
  const made: ImageBitmap[] = [];
  const make = async (from: ImageBitmap | Blob, opts: ImageBitmapOptions) => {
    const b = await createImageBitmap(from, opts);
    made.push(b);
    return b;
  };
  try {
    let level = source instanceof ImageBitmap ? source : await make(source, { imageOrientation: 'none' });
    if (level.width < 1 || level.height < 1) return null;
    if (level.width > limit || level.height > limit) {
      const scale = limit / Math.max(level.width, level.height);
      level = await make(level, { resizeWidth: Math.floor(level.width * scale), resizeHeight: Math.floor(level.height * scale), resizeQuality: 'high' });
    }
    const top = level;
    const mips = Math.min(mipCap, Math.floor(Math.log2(Math.max(top.width, top.height))) + 1);
    const levels: Uint8Array[] = [];
    let width = top.width;
    let height = top.height;
    for (let mip = 0; mip < mips; mip++) {
      if (stale()) return null;
      levels.push(bitmapPixels(level).slice());
      if (mip + 1 === mips) break;
      width = Math.max(1, width >> 1);
      height = Math.max(1, height >> 1);
      // As `loadAtlas`, the atlas's levels each from the one above; as `uploadTileImage`, a
      // tile's from its full size (`chain` false).
      level = await make(chain ? level : top, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' });
    }
    return { width: top.width, height: top.height, levels };
  } finally {
    for (const b of made) b.close();
  }
}

export { ATLAS_MIP_LEVELS };

/** `LEVEL_INDICES` from a simplification's sets. */
export function indicesMessage(sets: { ground: Uint32Array; structure: Uint32Array; glass?: number; edges: Uint32Array }): Uint8Array {
  const n = 5 + sets.ground.length + sets.structure.length + sets.edges.length;
  const u = new Uint32Array(n);
  u.set([LEVEL_INDICES, sets.ground.length, sets.structure.length, sets.edges.length]);
  let at = 4;
  for (const s of [sets.ground, sets.structure, sets.edges]) {
    u.set(s, at);
    at += s.length;
  }
  u[at] = Math.min(sets.structure.length, sets.glass ?? 0);
  return new Uint8Array(u.buffer);
}
