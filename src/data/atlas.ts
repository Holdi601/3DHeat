/**
 * Packing a level's textures into one image.
 *
 * A level can carry any number of textures - an extracted racetrack carries one
 * per 512-metre tile - and drawing each with its own binding would mean a draw
 * call per texture and a second bind-group layout for WebGPU's level pipeline.
 * One atlas keeps the level at one draw, one sampler and one UV attribute, and
 * every renderer change down to the shader is "sample this, if the UV is valid".
 *
 * A texture that repeats - a brick wall drawn with a UV running 0 to 40 along
 * its length - cannot be clamped into its cell, and the atlas sampler cannot
 * wrap it either: wrapping happens at the edge of the whole atlas, not of one
 * cell. Such an image becomes a *tile*: its vertices keep their own UVs, carry
 * the tile's number, and the shaders wrap the UV into the tile's rectangle
 * themselves (see `planTiling`).
 *
 * Planning and UV remapping are pure and live here with the tests; drawing the
 * pixels needs a canvas, which only a browser has, so `composeAtlas` is the one
 * function that does not run in Node.
 *
 * The size ceiling is 8192, WebGPU's default limit for a 2D texture. That is
 * sixteen 2048-pixel tiles at full resolution; past that each cell shrinks, so
 * a larger cut of map keeps all its ground at somewhat coarser detail rather
 * than failing to load.
 */

import type { ImageSurface, RawImage } from './modelParse';

export const ATLAS_MAX = 8192;

/**
 * The desktop app's ceiling. The app has no browser caps, only the graphics card's: it takes what the card allows, up
 * to this (a 16384 atlas is 1 GiB of pixels before its mip levels, and the largest a 2D canvas may be).
 */
export const APP_ATLAS_MAX = 16384;

/**
 * The atlas ceiling where the level is drawn: a browser keeps `ATLAS_MAX`; the app (`app`) the card's own texture
 * limit (`gpuMax`, the renderer's), up to `APP_ATLAS_MAX`, never under `ATLAS_MAX`.
 */
export function atlasCeiling(app: boolean, gpuMax: number | null | undefined): number {
  if (!app || !gpuMax || gpuMax <= ATLAS_MAX) return ATLAS_MAX;
  return Math.min(APP_ATLAS_MAX, gpuMax);
}

/**
 * Pixels of each cell given over to a copy of the image's own edge.
 *
 * Without it, sampling near a cell's border at a coarse mip blends in whatever
 * image sits next to it in the atlas - which is not the ground next to it in
 * the world - and every tile boundary shows a seam in a colour from elsewhere.
 */
export const GUTTER = 16;

/**
 * Mip levels the atlas may be sampled at: as many as the gutter protects.
 *
 * Each level halves the gutter. At level log2(GUTTER) it is one texel wide and
 * still keeps a bilinear read inside the image's own edge colour; one level
 * more and a small texture's cell reads its neighbours - a billboard in the
 * distance picked up another model's black tyre tread as dark strokes across
 * its face. Coarser levels than this are not generated; far off, the texture
 * aliases a little instead of borrowing from the next cell.
 */
export const ATLAS_MIP_LEVELS = Math.log2(GUTTER) + 1;

export interface AtlasCell {
  /** The cell's inner rectangle, where the image itself sits. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AtlasPlan {
  width: number;
  height: number;
  /** One per source image, in the same order; null for an image with nothing to draw. */
  cells: Array<AtlasCell | null>;
}

/**
 * How far past 0..1 a UV may stray before its image is drawn as a tile.
 *
 * Exported UVs on a texture meant to cover a face once land a hair outside
 * their range - 1.0002, -0.0001 - from rounding. Clamped, as before, those
 * read the image's edge; wrapped, they would read a sliver of the opposite
 * edge, which is correct and invisible but costs a tile for nothing.
 */
export const TILE_SLACK = 1 / 256;

/**
 * The images drawn as repeating tiles, and where each one is in the atlas.
 *
 * An image tiles along an axis when its glTF sampler repeats along it (the
 * glTF default) and some vertex's UV actually leaves 0..1 along it. One that
 * stays inside its range on both axes is drawn as it always was, clamped into
 * its cell, whatever its sampler says - which keeps a terrain tile's edges
 * blending into the next tile's rather than into its own opposite edge.
 */
export interface AtlasTiling {
  /** Per image: its tile number, from 1, or 0 for an image drawn clamped. */
  tileOf: Uint16Array;
  /** Per image: 1 if it repeats along u, 2 along v, 3 both, 0 neither. */
  axes: Uint8Array;
  /**
   * Four floats per tile, tile 1 first: the cell's x, y, width and height as
   * fractions of the atlas. A negative width or height marks an axis that
   * clamps rather than repeats - a texture that repeats along a wall's length
   * but not up its height.
   */
  rects: Float32Array;
}

/**
 * A tile-table entry whose width is at least this is a painted ground's blend set, not a tile: x is the table index
 * (from 0) of its first layer, z this plus the number of layers. A tile's width is a fraction of the atlas, at most 1.
 */
export const BLEND_MARK = 16;

/** Vec4s a blend set's layer takes in the tile table: its tile's rectangle, the UV map's a b c d, then e f, its slot and its kind. */
export const BLEND_LAYER_VEC4 = 3;

/**
 * A blend layer's kind (the w of its third vec4) when it is the chip mask of the layer at its slot (`RawBlendSet`):
 * the shaders then show that layer only where the mask (red) is above `chipEdge` of the layer's share, the others
 * where it is below, a soft step of `BLEND_MASK_SOFT` wide. 0 is a colour layer.
 */
export const BLEND_MASK = 1;
/** The width of the step between a masked layer and the rest, in the mask's 0-1. */
export const BLEND_MASK_SOFT = 0.06;

/**
 * Where the mask's step lies for a masked layer with this share of the vertex (0-1): above 1 at no share (nothing of
 * the layer), one half at all of it (the chips as the layer's own picture has them baked in), and in between the
 * chips widen from the mask's darkest places. Every renderer uses this line (`blendMaskCoverage` in the shaders).
 */
export function chipEdge(share: number): number {
  return 1 + BLEND_MASK_SOFT - (0.5 + BLEND_MASK_SOFT) * Math.min(1, Math.max(0, share));
}

/** The share of a pixel the masked layer covers: its mask value against `chipEdge`, the shaders' smoothstep. */
export function chipCover(mask: number, share: number): number {
  const e = chipEdge(share);
  const t = Math.min(1, Math.max(0, (mask - (e - BLEND_MASK_SOFT / 2)) / BLEND_MASK_SOFT));
  return t * t * (3 - 2 * t);
}

/**
 * Painted ground's blend sets (`RawMesh.blendSets`) appended to the tile table: per set a head (`BLEND_MARK`) and per
 * layer its tile's rectangle, the map from the vertex's UV to the layer's (a b c d, then e f) and the byte of the
 * vertex's weights that is its share (`BLEND_LAYER_VEC4`). A vertex of a set carries the set's head's tile number
 * instead of its image's; the shaders blend the layers by its weights (`sampleAtlasBlend`), and a reader without the
 * weights - the alpha passes - draws its first layer. A layer whose image did not become a tile is left out; a set
 * with none left gets tile 0 (its vertices keep their own image's tile).
 */
export function blendTable(
  sets: ReadonlyArray<{ layers: ReadonlyArray<{ image: number; slot: number; uv: readonly number[]; mask?: boolean }> }>,
  tileOfImage: (image: number) => number,
  rects: Float32Array,
): { rects: Float32Array; setTile: Uint16Array } {
  const out: number[] = Array.from(rects);
  const setTile = new Uint16Array(sets.length);
  sets.forEach((set, s) => {
    const layers = set.layers.filter((l) => tileOfImage(l.image) > 0 && l.slot >= 0 && l.slot < 4 && l.uv.length === 6);
    const head = out.length / 4;
    if (!layers.length || head + 1 + layers.length * BLEND_LAYER_VEC4 > 0xffff) return;
    out.push(head + 1, 0, BLEND_MARK + layers.length, 0);
    for (const l of layers) {
      const t = tileOfImage(l.image) - 1;
      out.push(rects[t * 4], rects[t * 4 + 1], rects[t * 4 + 2], rects[t * 4 + 3]);
      out.push(l.uv[0], l.uv[1], l.uv[2], l.uv[3], l.uv[4], l.uv[5], l.slot, l.mask ? BLEND_MASK : 0);
    }
    setTile[s] = head + 1;
  });
  return { rects: new Float32Array(out), setTile };
}

/**
 * The images a blend set draws, each with two corner UVs, (0, 0) and (2, 2), to join the vertices the atlas is planned
 * from: every layer then gets its cell and, repeating, its tile, also a layer that wins no triangle of its own.
 */
export function blendImageUvs(sets: ReadonlyArray<{ layers: ReadonlyArray<{ image: number }> }>): { uvs: Float32Array; imageOf: Int16Array } {
  const images = [...new Set(sets.flatMap((s) => s.layers.map((l) => l.image)))];
  const uvs = new Float32Array(images.length * 4);
  const imageOf = new Int16Array(images.length * 2);
  images.forEach((img, i) => {
    uvs.set([0, 0, 2, 2], i * 4);
    imageOf[i * 2] = img;
    imageOf[i * 2 + 1] = img;
  });
  return { uvs, imageOf };
}

/** Decide which images tile, from their samplers and the UVs that address them. */
export function planTiling(
  uvs: Float32Array,
  imageOf: Int16Array,
  images: Array<Pick<RawImage, 'repeatU' | 'repeatV'>>,
  plan: AtlasPlan,
): AtlasTiling {
  const n = images.length;
  const lo = new Float32Array(n * 2).fill(Infinity);
  const hi = new Float32Array(n * 2).fill(-Infinity);
  for (let v = 0; v < imageOf.length; v++) {
    const i = imageOf[v];
    if (i < 0 || i >= n) continue;
    const u = uvs[v * 2];
    const w = uvs[v * 2 + 1];
    if (u < lo[i * 2]) lo[i * 2] = u;
    if (u > hi[i * 2]) hi[i * 2] = u;
    if (w < lo[i * 2 + 1]) lo[i * 2 + 1] = w;
    if (w > hi[i * 2 + 1]) hi[i * 2 + 1] = w;
  }
  const outside = (i: number, axis: number) =>
    lo[i * 2 + axis] < -TILE_SLACK || hi[i * 2 + axis] > 1 + TILE_SLACK;
  const tileOf = new Uint16Array(n);
  const axes = new Uint8Array(n);
  const rects: number[] = [];
  for (let i = 0; i < n; i++) {
    const cell = plan.cells[i];
    // Tile numbers are 16 bits per vertex; past that an image stays clamped.
    if (!cell || rects.length / 4 >= 0xffff) continue;
    const a =
      (images[i].repeatU !== false && outside(i, 0) ? 1 : 0) |
      (images[i].repeatV !== false && outside(i, 1) ? 2 : 0);
    if (a === 0) continue;
    axes[i] = a;
    tileOf[i] = rects.length / 4 + 1;
    rects.push(
      cell.x / plan.width,
      cell.y / plan.height,
      ((a & 1 ? 1 : -1) * cell.width) / plan.width,
      ((a & 2 ? 1 : -1) * cell.height) / plan.height,
    );
  }
  // Where anything tiles (so the vertices carry tile numbers anyway), every other image gets a rectangle too,
  // clamped both ways: its vertices keep the image's own UVs, which do not change with where the plan puts its cell.
  // A level read again with finer images (its surface maps file) then has the same UVs, and only its atlas and the
  // rectangles are swapped (`levelSurfaces.ts` `surfacedLevel`).
  if (rects.length > 0) {
    for (let i = 0; i < n; i++) {
      const cell = plan.cells[i];
      if (!cell || tileOf[i] > 0 || rects.length / 4 >= 0xffff) continue;
      tileOf[i] = rects.length / 4 + 1;
      rects.push(cell.x / plan.width, cell.y / plan.height, -cell.width / plan.width, -cell.height / plan.height);
    }
  }
  return { tileOf, axes, rects: new Float32Array(rects) };
}

/**
 * Per-vertex tile numbers: the vertex's image's, 0 where it is drawn clamped.
 *
 * Null when nothing tiles, so a level without a repeating texture carries no
 * extra array at all.
 */
export function tileVertices(imageOf: Int16Array, tiling: AtlasTiling): Uint16Array | null {
  if (tiling.rects.length === 0) return null;
  const out = new Uint16Array(imageOf.length);
  for (let v = 0; v < imageOf.length; v++) {
    const i = imageOf[v];
    out[v] = i >= 0 && i < tiling.tileOf.length ? tiling.tileOf[i] : 0;
  }
  return out;
}

/**
 * Where each image goes.
 *
 * Shelves: images sorted tallest first, laid left to right in rows, each at its
 * own size. A grid of equal cells - what this used to be - is right while every
 * image is a terrain tile of one size, and badly wrong the moment they differ:
 * two 2048-pixel ground tiles beside eighty 256-pixel guardrail and sign
 * textures made a ten-by-nine grid, and every cell, the ground's included,
 * shrank to 800 pixels. The ground lost more than half its resolution to make
 * room for textures a tenth its size.
 *
 * Only if the shelves will not fit within `max` both ways is everything scaled
 * down, by one factor for all, until they do.
 */
export function planAtlas(
  sizes: Array<{ width: number; height: number } | null>,
  max = ATLAS_MAX,
): AtlasPlan {
  const order = sizes
    .map((s, i) => ({ s, i }))
    .filter((e): e is { s: { width: number; height: number }; i: number } => !!e.s && e.s.width > 0 && e.s.height > 0)
    .sort((a, b) => b.s.height - a.s.height || b.s.width - a.s.width);
  if (order.length === 0) return { width: 0, height: 0, cells: sizes.map(() => null) };

  let scale = 1;
  for (let attempt = 0; attempt < 64; attempt++) {
    const packed = shelves(order, scale, max);
    if (packed) {
      const cells: Array<AtlasCell | null> = sizes.map(() => null);
      for (const { i, cell } of packed.cells) cells[i] = cell;
      return { width: packed.width, height: packed.height, cells };
    }
    scale *= 0.9;
  }
  // Unreachable for any real input: at 0.9^64 every image is a pixel.
  return { width: 0, height: 0, cells: sizes.map(() => null) };
}

/** One packing attempt at `scale`, or null if it does not fit in `max`. */
function shelves(
  order: Array<{ s: { width: number; height: number }; i: number }>,
  scale: number,
  max: number,
): { width: number; height: number; cells: Array<{ i: number; cell: AtlasCell }> } | null {
  const boxes = order.map(({ s, i }) => {
    const width = Math.max(1, Math.round(s.width * scale));
    const height = Math.max(1, Math.round(s.height * scale));
    return { i, width, height, outerW: width + 2 * GUTTER, outerH: height + 2 * GUTTER };
  });
  const widest = Math.max(...boxes.map((b) => b.outerW));
  if (widest > max) return null;
  // Aim for a square: the shelf width that the total area would need, but never
  // narrower than the widest image, nor wider than the ceiling.
  const area = boxes.reduce((sum, b) => sum + b.outerW * b.outerH, 0);
  const shelfWidth = Math.min(max, Math.max(widest, Math.ceil(Math.sqrt(area * 1.15))));

  const cells: Array<{ i: number; cell: AtlasCell }> = [];
  let x = 0;
  let y = 0;
  let shelfHeight = 0;
  let usedWidth = 0;
  for (const b of boxes) {
    if (x + b.outerW > shelfWidth) {
      y += shelfHeight;
      x = 0;
      shelfHeight = 0;
    }
    if (y + b.outerH > max) return null;
    cells.push({ i: b.i, cell: { x: x + GUTTER, y: y + GUTTER, width: b.width, height: b.height } });
    x += b.outerW;
    usedWidth = Math.max(usedWidth, x);
    shelfHeight = Math.max(shelfHeight, b.outerH);
  }
  return { width: usedWidth, height: y + shelfHeight, cells };
}

/**
 * Per-vertex UVs into the atlas.
 *
 * `-1` in both components marks a vertex with no texture, which the shaders
 * test for. Source UVs are clamped to their own image first: a UV a hair past
 * 1.0 is harmless on its own texture with clamp-to-edge, and in an atlas it
 * would reach into the neighbour.
 *
 * A vertex whose image tiles keeps its own UV, unclamped: the shaders wrap it
 * into the tile's rectangle per pixel, which no per-vertex mapping can do.
 */
export function remapUvs(
  uvs: Float32Array,
  imageOf: Int16Array,
  plan: AtlasPlan,
  tiling?: AtlasTiling,
): Float32Array {
  const out = new Float32Array(uvs.length);
  for (let v = 0; v < imageOf.length; v++) {
    const cell = imageOf[v] >= 0 ? plan.cells[imageOf[v]] : null;
    if (!cell) {
      out[v * 2] = -1;
      out[v * 2 + 1] = -1;
      continue;
    }
    if (tiling && tiling.tileOf[imageOf[v]] > 0) {
      out[v * 2] = uvs[v * 2];
      out[v * 2 + 1] = uvs[v * 2 + 1];
      continue;
    }
    const u = Math.min(1, Math.max(0, uvs[v * 2]));
    const w = Math.min(1, Math.max(0, uvs[v * 2 + 1]));
    out[v * 2] = (cell.x + u * cell.width) / plan.width;
    out[v * 2 + 1] = (cell.y + w * cell.height) / plan.height;
  }
  return out;
}

/**
 * The atlas's encoding: JPEG, as it has always been, unless a cut-out image is
 * in it. JPEG has no alpha; WebP keeps it at a similar size, and a browser that
 * cannot encode WebP hands back PNG, which keeps it too.
 */
export function atlasType(images: RawImage[], plan: AtlasPlan): 'image/jpeg' | 'image/webp' {
  return images.some((image, i) => image.cutoff !== undefined && plan.cells[i] && image.bytes.length > 0)
    ? 'image/webp'
    : 'image/jpeg';
}

/**
 * Settle a cell's alpha, in place, once it is drawn: 0 or 255 on a cut-out
 * image, by its own material's cutoff; 255 on any other.
 *
 * After this one threshold serves every material: the shaders discard a
 * textured fragment whose alpha samples below 0.5, which a texel at 255 never
 * does. A colour image that happens to carry alpha but is drawn opaque gets
 * 255, so it looks as it did before atlases had alpha. An empty texel's colour
 * is 0 - the canvas keeps colour premultiplied - which is what lets the shader
 * divide a leaf's edge by its alpha and get the leaf's colour back.
 */
export function settleAlpha(pixels: Uint8ClampedArray, cutoff: number | undefined): void {
  const level = cutoff === undefined ? -1 : cutoff * 255;
  for (let i = 3; i < pixels.length; i += 4) {
    if (cutoff === undefined || pixels[i] >= level) {
      pixels[i] = 255;
    } else {
      pixels[i] = 0;
      pixels[i - 3] = 0;
      pixels[i - 2] = 0;
      pixels[i - 1] = 0;
    }
  }
}

/**
 * A step of the atlas build as a user-timing measure (seen in a browser trace, `blink.user_timing`, on the worker's
 * thread), so a load's atlas time splits into drawing, readback, occlusion and mips. Returns now.
 */
function atlasTime(name: string, since: number): number {
  const now = performance.now();
  try {
    performance.measure(name, { start: since, end: now });
    performance.clearMeasures(name); // the trace has it; kept, they would pile up over a session's loads
  } catch {
    // No user timing here (an old runtime): nothing to note.
  }
  return now;
}

/**
 * Draw the images into one, and encode it.
 *
 * Encoded (JPEG, or WebP with cut-outs), or with `raw` the pixels and their mip
 * levels (`RAW_ATLAS_TYPE`), which is what a level load asks for: encoding an
 * 8k atlas took far longer than drawing it, and the library encodes its own
 * copy (`encodeAtlas`).
 */
/** Images decoded ahead of the one `composeAtlas` draws. */
const DECODE_AHEAD = 6;

export async function composeAtlas(
  images: RawImage[],
  plan: AtlasPlan,
  tiling?: AtlasTiling,
  raw = false,
): Promise<Blob | null> {
  if (plan.width === 0 || typeof OffscreenCanvas === 'undefined') return null;
  const started = performance.now();
  const canvas = new OffscreenCanvas(plan.width, plan.height);
  // Drawn in this worker's memory, not on the GPU: a GPU canvas held the browser's GPU process while it loaded its
  // shaders (60-70 ms), read the atlas back (130 ms for 8k) and went away (40 ms), and every page frame waited.
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, plan.width, plan.height);
  ctx.imageSmoothingQuality = 'high';
  const type = atlasType(images, plan);
  // Decoded a few ahead of the one being drawn: one at a time, the decoder sat idle while the canvas drew.
  const decoding = new Map<number, Promise<ImageBitmap>>();
  const wanted = images.map((_, i) => i).filter((i) => plan.cells[i] && images[i].bytes.length > 0);
  const decode = (k: number) => {
    const i = wanted[k];
    if (i === undefined || decoding.has(i)) return;
    decoding.set(i, createImageBitmap(new Blob([images[i].bytes], { type: images[i].mime || 'image/jpeg' })));
  };
  for (let k = 0; k < DECODE_AHEAD; k++) decode(k);
  // Cells whose alpha is settled from the one readback at the end (raw), not a readback each.
  const settle: { outer: readonly [number, number, number, number]; cutoff: number | undefined }[] = [];
  for (let k = 0; k < wanted.length; k++) {
    const i = wanted[k];
    const cell = plan.cells[i]!;
    decode(k + DECODE_AHEAD);
    const bitmap = await decoding.get(i)!;
    decoding.delete(i);
    const outer = [cell.x - GUTTER, cell.y - GUTTER, cell.width + 2 * GUTTER, cell.height + 2 * GUTTER] as const;
    const cutoff = images[i].cutoff;
    // A cut-out image goes onto nothing rather than onto the grey: drawn over
    // the grey, its empty texels would turn grey and solid.
    if (cutoff !== undefined) ctx.clearRect(...outer);
    drawCell(ctx, bitmap, cell, GUTTER, tiling?.axes[i] ?? 0);
    bitmap.close();
    // Only an atlas that keeps alpha needs it settled, and in it only the cells
    // that can hold any: a JPEG is opaque already.
    if (type !== 'image/jpeg' && (cutoff !== undefined || !/jpe?g/i.test(images[i].mime))) {
      if (raw) {
        settle.push({ outer, cutoff });
        continue;
      }
      const pixels = ctx.getImageData(...outer);
      settleAlpha(pixels.data, cutoff);
      ctx.putImageData(pixels, outer[0], outer[1]);
    }
  }
  if (raw) {
    // The pixels and their mip levels as they are (`RAW_ATLAS_TYPE`): one readback, no encoding.
    atlasTime('atlas draw', started);
    let at = performance.now();
    const px = ctx.getImageData(0, 0, plan.width, plan.height).data;
    for (const { outer, cutoff } of settle) {
      const [x, y, w, h] = outer;
      for (let r = y; r < y + h; r++) settleAlpha(px.subarray((r * plan.width + x) * 4, (r * plan.width + x + w) * 4), cutoff);
    }
    at = atlasTime('atlas readback', at);
    await bakeOcclusion(px, images, plan);
    at = atlasTime('atlas occlusion', at);
    const top = new Uint8Array(px.buffer, px.byteOffset, px.byteLength);
    const levels = mipChain(top, plan.width, plan.height, ATLAS_MIP_LEVELS);
    atlasTime('atlas mips', at);
    return rawAtlasBlob(plan.width, plan.height, levels);
  }
  return canvas.convertToBlob({ type, quality: 0.92 });
}

/**
 * Draw `bitmap` into `cell` with its gutter (`gutter` pixels round it): the gutter first, as the image stretched
 * over the whole outer rectangle, so its border is the image's own edge colour; then the image itself inside.
 *
 * A tile's gutter is its own opposite edge instead, along each axis it repeats (`axes`, `AtlasTiling.axes`): the
 * texels a bilinear or mipmapped read takes from across the cell's border are then the ones the next repeat
 * starts with, and the seam where the shader wraps the UV does not show.
 */
function drawCell(ctx: OffscreenCanvasRenderingContext2D, bitmap: ImageBitmap, cell: AtlasCell, gutter: number, axes: number): void {
  const outer = [cell.x - gutter, cell.y - gutter, cell.width + 2 * gutter, cell.height + 2 * gutter] as const;
  ctx.drawImage(bitmap, ...outer);
  if (axes) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(...outer);
    ctx.clip();
    for (const dy of axes & 2 ? [-1, 0, 1] : [0]) {
      for (const dx of axes & 1 ? [-1, 0, 1] : [0]) {
        if (dx === 0 && dy === 0) continue;
        ctx.drawImage(bitmap, cell.x + dx * cell.width, cell.y + dy * cell.height, cell.width, cell.height);
      }
    }
    ctx.restore();
  }
  ctx.drawImage(bitmap, cell.x, cell.y, cell.width, cell.height);
}

/** A map's texels as they are stored: no colour management (a normal map is numbers, not colour), alpha unchanged. */
function decodeData(image: RawImage): Promise<ImageBitmap> {
  return createImageBitmap(new Blob([image.bytes], { type: image.mime || 'image/jpeg' }), {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  });
}

/**
 * Multiply each base image's occlusion map (`ImageSurface.ao`, its red) into its cell of the drawn atlas `px`,
 * gutter and all: the level's shaders have no separate occlusion, and its light is the same everywhere a texel is.
 */
async function bakeOcclusion(px: Uint8ClampedArray, images: RawImage[], plan: AtlasPlan): Promise<void> {
  const W = plan.width;
  for (let i = 0; i < images.length; i++) {
    const ao = images[i].surface?.ao;
    const cell = plan.cells[i];
    if (ao === undefined || !cell || !images[ao]?.bytes.length) continue;
    let bitmap: ImageBitmap;
    try {
      bitmap = await decodeData(images[ao]);
    } catch {
      continue;
    }
    const w = cell.width + 2 * GUTTER;
    const h = cell.height + 2 * GUTTER;
    const c = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
    if (!c) {
      bitmap.close();
      continue;
    }
    drawCell(c, bitmap, { x: GUTTER, y: GUTTER, width: cell.width, height: cell.height }, GUTTER, 0);
    bitmap.close();
    const occ = c.getImageData(0, 0, w, h).data;
    const x0 = cell.x - GUTTER;
    const y0 = cell.y - GUTTER;
    for (let y = Math.max(0, -y0); y < h && y0 + y < plan.height; y++) {
      for (let x = Math.max(0, -x0); x < w && x0 + x < W; x++) {
        const k = occ[(y * w + x) * 4] / 255;
        const o = ((y0 + y) * W + x0 + x) * 4;
        px[o] *= k;
        px[o + 1] *= k;
        px[o + 2] *= k;
      }
    }
  }
}

/** The surface atlas's mip levels: its gutter is half the colour atlas's (`ATLAS_MIP_LEVELS`). */
export const SURFACE_MIP_LEVELS = ATLAS_MIP_LEVELS - 1;

/** The surface atlas's size: half the colour atlas's, rounded up. */
export function surfaceAtlasSize(width: number, height: number): { width: number; height: number } {
  return { width: Math.max(1, Math.ceil(width / 2)), height: Math.max(1, Math.ceil(height / 2)) };
}

/**
 * One texel of the surface atlas from what was drawn there: a normal map's red and green (`nr`, `ng`, 128 flat)
 * bent by the material's scale, its metal/roughness map's green (roughness) and blue (metal), 255 where it has
 * none, times its constants. Written into `out` at `o` as red, green: the normal's x and y; blue: roughness;
 * alpha: metal.
 */
export function surfaceTexel(out: Uint8Array, o: number, nr: number, ng: number, mrG: number, mrB: number, s: ImageSurface): void {
  const k = s.normalScale;
  out[o] = Math.max(0, Math.min(255, Math.round(128 + (nr - 128) * k)));
  out[o + 1] = Math.max(0, Math.min(255, Math.round(128 + (ng - 128) * k)));
  out[o + 2] = Math.round(mrG * s.rough);
  out[o + 3] = Math.round(mrB * s.metal);
}

/**
 * The level's surface atlas (raw, `RAW_ATLAS_TYPE`): the colour atlas's cells at half its size, each holding its
 * image's normal (x, y), roughness and metal (`surfaceTexel`); an image without a surface reads flat, rough and
 * not metal, as the level shaders draw without one. Null when no image the atlas holds has a surface - such a
 * level draws exactly as before.
 *
 * Its cells sit where the colour atlas's do in fractions of the whole, so the same UV (and tile rectangle)
 * addresses both.
 */
export async function composeSurface(images: RawImage[], plan: AtlasPlan, tiling?: AtlasTiling): Promise<Blob | null> {
  if (plan.width === 0 || typeof OffscreenCanvas === 'undefined') return null;
  const wanted = images.map((_, i) => i).filter((i) => plan.cells[i] && images[i].surface);
  if (!wanted.length) return null;
  const { width, height } = surfaceAtlasSize(plan.width, plan.height);
  const sx = width / plan.width;
  const sy = height / plan.height;
  // CPU canvases (`willReadFrequently`): read back below, and a GPU one's read held the browser's GPU process 50-85 ms
  // each, a dropped frame on the page however busy the worker was (canvasReadback.test.ts).
  const nrm = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  const mr = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  if (!nrm || !mr) return null;
  nrm.fillStyle = 'rgb(128, 128, 255)';
  nrm.fillRect(0, 0, width, height);
  // Rough and not metal where nothing is drawn: blue (metal) 0.
  mr.fillStyle = 'rgb(255, 255, 0)';
  mr.fillRect(0, 0, width, height);
  for (const ctx of [nrm, mr]) ctx.imageSmoothingQuality = 'high';
  const half = (i: number): AtlasCell => {
    const c = plan.cells[i]!;
    return { x: c.x * sx, y: c.y * sy, width: c.width * sx, height: c.height * sy };
  };
  const g = GUTTER * Math.min(sx, sy);
  for (const i of wanted) {
    const s = images[i].surface!;
    const cell = half(i);
    const axes = tiling?.axes[i] ?? 0;
    for (const [ctx, map] of [[nrm, s.normal], [mr, s.mr]] as const) {
      if (map === undefined || !images[map]?.bytes.length) {
        // No map: the constants alone (`surfaceTexel` multiplies them into white).
        if (ctx === mr) {
          mr.fillStyle = 'rgb(255, 255, 255)';
          mr.fillRect(cell.x - g, cell.y - g, cell.width + 2 * g, cell.height + 2 * g);
        }
        continue;
      }
      try {
        const bitmap = await decodeData(images[map]);
        drawCell(ctx, bitmap, cell, g, axes);
        bitmap.close();
      } catch {
        // A map that will not decode leaves the cell flat; the base colour is still drawn.
      }
    }
  }
  const n = nrm.getImageData(0, 0, width, height).data;
  const m = mr.getImageData(0, 0, width, height).data;
  const out = new Uint8Array(width * height * 4);
  for (let o = 0; o < out.length; o += 4) {
    out[o] = n[o];
    out[o + 1] = n[o + 1];
    out[o + 2] = m[o + 1];
    out[o + 3] = m[o + 2];
  }
  for (const i of wanted) {
    const s = images[i].surface!;
    const cell = half(i);
    const x0 = Math.max(0, Math.floor(cell.x - g));
    const y0 = Math.max(0, Math.floor(cell.y - g));
    const x1 = Math.min(width, Math.ceil(cell.x + cell.width + g));
    const y1 = Math.min(height, Math.ceil(cell.y + cell.height + g));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const o = (y * width + x) * 4;
        surfaceTexel(out, o, n[o], n[o + 1], m[o + 1], m[o + 2], s);
      }
    }
  }
  return rawAtlasBlob(width, height, mipChain(out, width, height, SURFACE_MIP_LEVELS));
}

/**
 * The atlas's pixels as they go to the GPU, mip levels and all, in a blob of
 * this type - not an encoded image.
 *
 * Encoding was most of a textured level's load: a WebP of an 8160 x 7648
 * atlas took 18 s of the 24 s dust2 took, and decoding it again and scaling
 * each mip level ran on the main thread, a 300 ms frame. Raw, the level loads
 * in seconds and each renderer writes it a slice a frame. The library still
 * keeps an encoded copy (`encodeAtlas`, in its worker): raw is several times the
 * bytes on disk.
 */
export const RAW_ATLAS_TYPE = 'application/x-3dheat-atlas';
/** 'H3DA', then width, height and the level count, before the levels' RGBA. */
const RAW_ATLAS_MAGIC = 0x41443348;

/** Whether `blob` is a raw atlas (`RAW_ATLAS_TYPE`) rather than an encoded image. */
export function isRawAtlas(blob: Blob): boolean {
  return blob.type === RAW_ATLAS_TYPE;
}

/** A raw atlas: `levels[0]` is width x height RGBA, each next level half the one before. */
export function rawAtlasBlob(width: number, height: number, levels: Uint8Array[]): Blob {
  const head = new Uint32Array([RAW_ATLAS_MAGIC, width, height, levels.length]);
  const blob = new Blob([head, ...(levels as Uint8Array<ArrayBuffer>[])], { type: RAW_ATLAS_TYPE });
  keepRawAtlasLevels(blob, { width, height, levels });
  return blob;
}

/** A raw atlas's levels as this thread has them in memory. */
export interface RawAtlasLevels {
  width: number;
  height: number;
  levels: Uint8Array[];
}

/**
 * The levels a raw atlas Blob was made from, while this thread still holds them: the model worker hands them over
 * with the Blob (transferred, not copied), so the page writes its first upload from them instead of reading the
 * Blob back. Read back right after the worker made it, a 350 MB Blob's first reads held the page's thread for up to
 * 90 ms each (the browser still taking the worker's bytes in). Let go once written (`streamRawAtlas`), or after
 * `RAW_LEVELS_KEPT_MS` where nothing writes them (the app's viewport copies the Blob instead).
 */
const rawLevels = new WeakMap<Blob, RawAtlasLevels>();
export const RAW_LEVELS_KEPT_MS = 30_000;

/** The levels `blob` was made from, where this thread holds them (`rawAtlasBlob`, `keepRawAtlasLevels`). */
export function rawAtlasLevels(blob: Blob | null | undefined): RawAtlasLevels | undefined {
  return blob ? rawLevels.get(blob) : undefined;
}

/** Keeps the levels a raw atlas Blob was made from with it (handed over by the model worker), for a while. */
export function keepRawAtlasLevels(blob: Blob, levels: RawAtlasLevels): void {
  rawLevels.set(blob, levels);
  setTimeout(() => {
    if (rawLevels.get(blob) === levels) rawLevels.delete(blob);
  }, RAW_LEVELS_KEPT_MS);
}

/**
 * A raw atlas's levels as pieces of its Blob, none of it read but its head: for a copy that reads them a window at a
 * time (the app's viewport messages, `messageParts.ts`). As `readRawAtlas`, levels past `limit` skipped; `mipCap`
 * levels at most.
 */
export async function rawAtlasPieces(blob: Blob, limit = Infinity, mipCap = Infinity): Promise<{ width: number; height: number; levels: Blob[] } | null> {
  if (!isRawAtlas(blob) || blob.size < 16) return null;
  const head = new Uint32Array(await blob.slice(0, 16).arrayBuffer());
  if (head[0] !== RAW_ATLAS_MAGIC) return null;
  let width = head[1];
  let height = head[2];
  const count = head[3];
  let at = 16;
  let first = 0;
  while (first + 1 < count && Math.max(width, height) > limit) {
    at += width * height * 4;
    width = Math.max(1, width >> 1);
    height = Math.max(1, height >> 1);
    first++;
  }
  const levels: Blob[] = [];
  let w = width;
  let h = height;
  for (let i = first; i < count && levels.length < mipCap && at + w * h * 4 <= blob.size; i++) {
    levels.push(blob.slice(at, at + w * h * 4));
    at += w * h * 4;
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
  }
  return levels.length ? { width, height, levels } : null;
}

/** The levels of a raw atlas, from the one at most `limit` on its longer side; null if `blob` is not one. */
export async function readRawAtlas(
  blob: Blob,
  limit = Infinity,
): Promise<{ width: number; height: number; levels: Uint8Array[] } | null> {
  if (!isRawAtlas(blob) || blob.size < 16) return null;
  const head = new Uint32Array(await blob.slice(0, 16).arrayBuffer());
  if (head[0] !== RAW_ATLAS_MAGIC) return null;
  let width = head[1];
  let height = head[2];
  const count = head[3];
  let at = 16;
  let first = 0;
  // Levels past the limit are skipped, not read: a smaller device takes the first level it can hold.
  while (first + 1 < count && Math.max(width, height) > limit) {
    at += width * height * 4;
    width = Math.max(1, width >> 1);
    height = Math.max(1, height >> 1);
    first++;
  }
  const bytes = new Uint8Array(await blob.slice(at).arrayBuffer());
  const levels: Uint8Array[] = [];
  let w = width;
  let h = height;
  let o = 0;
  for (let i = first; i < count && o + w * h * 4 <= bytes.length; i++) {
    levels.push(bytes.subarray(o, o + w * h * 4));
    o += w * h * 4;
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
  }
  return levels.length ? { width, height, levels } : null;
}

/**
 * The next mip level of RGBA `src` (`w` x `h`): each texel the mean of the
 * two-by-two below it (an odd edge repeats). A cut-out's empty texels are
 * black (`settleAlpha`), so the mean is premultiplied, as the browser's own
 * scaler gave before and as the shaders' divide by alpha expects.
 */
export function halveRgba(src: Uint8Array | Uint8ClampedArray, w: number, h: number): Uint8Array {
  const nw = Math.max(1, w >> 1);
  const nh = Math.max(1, h >> 1);
  const out = new Uint8Array(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    const r0 = Math.min(h - 1, y * 2) * w * 4;
    const r1 = Math.min(h - 1, y * 2 + 1) * w * 4;
    let o = y * nw * 4;
    for (let x = 0; x < nw; x++) {
      const c0 = Math.min(w - 1, x * 2) * 4;
      const c1 = Math.min(w - 1, x * 2 + 1) * 4;
      for (let k = 0; k < 4; k++) {
        out[o + k] = (src[r0 + c0 + k] + src[r0 + c1 + k] + src[r1 + c0 + k] + src[r1 + c1 + k] + 2) >> 2;
      }
      o += 4;
    }
  }
  return out;
}

/** `levels` mip levels of RGBA `top` (`levels[0]` is `top` itself). */
export function mipChain(top: Uint8Array, width: number, height: number, levels: number): Uint8Array[] {
  const out = [top];
  let w = width;
  let h = height;
  for (let i = 1; i < levels && (w > 1 || h > 1); i++) {
    out.push(halveRgba(out[i - 1], w, h));
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
  }
  return out;
}

/**
 * A raw atlas encoded for keeping (the level library): WebP where a texel is
 * not opaque - a cut-out's empty texels must stay empty - else JPEG, as
 * `atlasType` chose before atlases were raw. Any other blob comes back as it is.
 */
export async function encodeAtlas(blob: Blob): Promise<Blob> {
  if (!isRawAtlas(blob) || typeof OffscreenCanvas === 'undefined') return blob;
  const raw = await readRawAtlas(blob);
  if (!raw) return blob;
  const top = raw.levels[0];
  let opaque = true;
  for (let i = 3; i < top.length; i += 4) {
    if (top[i] !== 255) {
      opaque = false;
      break;
    }
  }
  const canvas = new OffscreenCanvas(raw.width, raw.height);
  // A CPU canvas: its picture is read back to encode it (a GPU one's read holds the GPU process).
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return blob;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(top.buffer as ArrayBuffer, top.byteOffset, top.byteLength), raw.width, raw.height), 0, 0);
  return canvas.convertToBlob({ type: opaque ? 'image/jpeg' : 'image/webp', quality: 0.92 });
}

/** What the worker carries on from the atlas: per-vertex arrays and the image. */
export interface BuiltAtlas {
  uvs: Float32Array;
  /** Per-vertex tile number, 0 for a clamped vertex; null when nothing tiles. */
  uvTiles: Uint16Array | null;
  /** The tiles' rectangles, four floats each (see `AtlasTiling.rects`); null when nothing tiles. */
  tileRects: Float32Array | null;
  atlas: Blob;
  /** The surface atlas (`composeSurface`), raw; null when no image has a surface. */
  surface: Blob | null;
}

/** A PNG's or JPEG's size from its header, or null (another format, or a header not understood). */
export function headerSize(b: Uint8Array): { width: number; height: number } | null {
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[12] === 0x49 && b[13] === 0x48) {
    const width = ((b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19]) >>> 0;
    const height = ((b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23]) >>> 0;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let at = 2;
  while (at + 9 < b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1];
    if (marker === 0xff) {
      at++;
      continue;
    }
    const length = (b[at + 2] << 8) | b[at + 3];
    // Start of frame (baseline, progressive, ...); not DHT (c4), JPG (c8) or DAC (cc).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = (b[at + 5] << 8) | b[at + 6];
      const width = (b[at + 7] << 8) | b[at + 8];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    at += 2 + length;
  }
  return null;
}

/** Everything the worker needs to do, in one call: plan, remap, draw. */
export async function buildAtlas(
  uvs: Float32Array | null | undefined,
  imageOf: Int16Array | null | undefined,
  images: RawImage[] | undefined,
  max = ATLAS_MAX,
): Promise<BuiltAtlas | null> {
  if (!uvs || !imageOf || !images?.length) return null;
  // Only the images a vertex draws: a material's normal or metal/roughness maps are files' images too, and
  // have no place in the colour atlas (`composeSurface` reads them).
  const used = new Uint8Array(images.length);
  for (let v = 0; v < imageOf.length; v++) if (imageOf[v] >= 0 && imageOf[v] < used.length) used[imageOf[v]] = 1;
  const sizes = await Promise.all(
    images.map(async (image, i) => {
      if (!used[i] || image.bytes.length === 0 || typeof createImageBitmap === 'undefined') return null;
      // From the file's header where it says: decoding every image only to measure it was a whole decode pass.
      const known = headerSize(image.bytes);
      if (known) return known;
      const bitmap = await createImageBitmap(new Blob([image.bytes], { type: image.mime || 'image/jpeg' }));
      const size = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
      return size;
    }),
  );
  const plan = planAtlas(sizes, max);
  const tiling = planTiling(uvs, imageOf, images, plan);
  const atlas = await composeAtlas(images, plan, tiling, true);
  if (!atlas) return null;
  const surface = await composeSurface(images, plan, tiling).catch(() => null);
  const uvTiles = tileVertices(imageOf, tiling);
  return {
    uvs: remapUvs(uvs, imageOf, plan, tiling),
    uvTiles,
    tileRects: uvTiles ? tiling.rects : null,
    atlas,
    surface,
  };
}

/** Rows of one mip level of a raw atlas, as `RawAtlasStream` hands them over: `rows` whole rows from `row` on. */
export interface RawAtlasRows {
  level: number;
  row: number;
  rows: number;
  width: number;
  data: Uint8Array;
}

/** Bytes a raw atlas stream reads at a time, and how far it reads ahead of the uploads. */
export const RAW_STREAM_CHUNK = 1 << 20;
export const RAW_STREAM_AHEAD = 16 << 20;

/**
 * A raw atlas read a few rows at a time, in order, a little ahead of its uploads: never the whole atlas in one
 * buffer. Read whole (`readRawAtlas`), an 8k atlas with its mips was one 350 MB allocation on the page's thread
 * and, once written, 350 MB for the collector to free: frames of 100 ms and more as a level's surface maps came in.
 * The renderers `take` the next rows when they write (null: not read yet, try again next frame).
 */
export class RawAtlasStream {
  readonly levels: number;
  /** The bytes of all the levels read. */
  readonly bytes: number;
  private readonly queue: RawAtlasRows[] = [];
  private queued = 0;
  private level = 0;
  private row = 0;
  private reading = false;
  private closed = false;
  /** Set when a read failed: the stream gives nothing more. */
  failed = false;

  constructor(
    readonly width: number,
    readonly height: number,
    private readonly pieces: (Blob | Uint8Array)[],
    private readonly chunk = RAW_STREAM_CHUNK,
    private readonly ahead = RAW_STREAM_AHEAD,
  ) {
    this.levels = pieces.length;
    this.bytes = pieces.reduce((a, p) => a + (p instanceof Blob ? p.size : p.byteLength), 0);
    this.fill();
  }

  /** Width and height of mip level `level`. */
  size(level: number): { w: number; h: number } {
    return { w: Math.max(1, this.width >> level), h: Math.max(1, this.height >> level) };
  }

  /** Every row of every level handed over. */
  get done(): boolean {
    return !this.failed && !this.reading && this.level >= this.levels && this.queue.length === 0;
  }

  /** The next rows in order, or null where they are not read yet. */
  take(): RawAtlasRows | null {
    const next = this.queue.shift() ?? null;
    if (next) this.queued -= next.data.byteLength;
    this.fill();
    return next;
  }

  /** Stops reading (the texture it was for is gone). */
  close(): void {
    this.closed = true;
    this.queue.length = 0;
    this.queued = 0;
  }

  private fill(): void {
    if (this.reading || this.closed || this.failed || this.level >= this.levels || this.queued >= this.ahead) return;
    const { w, h } = this.size(this.level);
    const rows = Math.min(h - this.row, Math.max(1, Math.floor(this.chunk / (w * 4))));
    const at = { level: this.level, row: this.row, rows, width: w };
    const source = this.pieces[this.level];
    if (!(source instanceof Blob)) {
      // In memory: a view of the rows, at once.
      if (source.byteLength < (this.row + rows) * w * 4) {
        this.failed = true;
        return;
      }
      this.queue.push({ ...at, data: source.subarray(this.row * w * 4, (this.row + rows) * w * 4) });
      this.queued += rows * w * 4;
      this.row += rows;
      if (this.row >= h) {
        this.row = 0;
        this.level++;
      }
      this.fill();
      return;
    }
    const piece = source.slice(this.row * w * 4, (this.row + rows) * w * 4);
    this.row += rows;
    if (this.row >= h) {
      this.row = 0;
      this.level++;
    }
    this.reading = true;
    void piece
      .arrayBuffer()
      .then((buf) => {
        this.reading = false;
        if (this.closed) return;
        if (buf.byteLength !== rows * w * 4) throw new Error('raw atlas shorter than its head says');
        this.queue.push({ ...at, data: new Uint8Array(buf) });
        this.queued += buf.byteLength;
        this.fill();
      })
      .catch(() => {
        this.reading = false;
        this.failed = true;
      });
  }
}

/** A raw atlas as a `RawAtlasStream` from the level at most `limit` on its longer side; null if `blob` is not one. */
export async function streamRawAtlas(blob: Blob, limit = Infinity, mipCap = Infinity): Promise<RawAtlasStream | null> {
  const held = rawLevels.get(blob);
  if (held && isRawAtlas(blob)) {
    // Its levels in memory: written from them, and let go (the Blob stays for anything after).
    rawLevels.delete(blob);
    let { width, height } = held;
    let first = 0;
    while (first + 1 < held.levels.length && Math.max(width, height) > limit) {
      width = Math.max(1, width >> 1);
      height = Math.max(1, height >> 1);
      first++;
    }
    const levels = held.levels.slice(first, first + Math.min(held.levels.length - first, mipCap));
    return levels.length ? new RawAtlasStream(width, height, levels) : null;
  }
  const pieces = await rawAtlasPieces(blob, limit, mipCap);
  return pieces ? new RawAtlasStream(pieces.width, pieces.height, pieces.levels) : null;
}
