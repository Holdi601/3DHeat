/**
 * A pack model's skin: its base-colour images in one atlas, laid out from the
 * images' sizes alone, so the figure's texture coordinates can be written
 * into its meshes (`meshfig.ts`) long before the atlas itself is made from the
 * images (`skinWorker.ts`) - and only for figures big on screen
 * (`render/figureSkins.ts`).
 *
 * Each cell is one image with one material's colour multiplied in (two
 * materials drawing the same image in two colours get a cell each), shrunk
 * together so the atlas stays within `SKIN_MAX_SIDE`, with a gutter of the
 * image's own edge round it and `SKIN_LEVELS` mip levels.
 *
 * A vertex's place in the atlas is one float (`packSkinUv`): 12 bits an axis,
 * half a texel at the atlas's largest size, negative so 0 stays "no texture".
 */

import type { ModelImage, ModelMaterial } from './modelSkin';

/** The longest side of a figure's atlas, px. */
export const SKIN_MAX_SIDE = 2048;
/** The longest side of one image in it, px (the contract's 1024 for a model's finest level). */
export const SKIN_CELL_MAX = 1024;
/** Edge pixels repeated round each image, px. */
export const SKIN_GUTTER = 8;
/** Mip levels of an atlas, its full size included. */
export const SKIN_LEVELS = 5;

export interface SkinCell {
  /** The image's index in the model's file (glTF `images`), and whether it is a PNG. */
  src: number;
  png: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The material's colour (sRGB) and alpha, multiplied into the image's texels. */
  tint: [number, number, number, number];
}

/** A figure's skin as a mesh carries it: where its model is (to read the images from) and its atlas's layout. */
export interface SkinRef {
  /** One per model file: meshes of the same model (its builds, its finest) share one atlas. */
  key: string;
  /** Where the model's file is fetched (`MODEL_PACK_ROUTE/u/...` or `shared:<sha256>:<scale>`), and its tag. */
  at: string;
  tag: string;
  w: number;
  h: number;
  cells: SkinCell[];
  /**
   * A race car file's images (`race/carSkin.ts`): read from this file at their offsets in place of a model's `.glb`
   * (`at` and `tag` then only name it); a cell's `src` is an index into `images`.
   */
  blob?: Blob;
  images?: { at: number; bytes: number; mime: string }[];
}

export interface SkinLayout {
  w: number;
  h: number;
  cells: SkinCell[];
  /** Per material, its cell (-1: drawn in its colour alone). */
  cellOf: number[];
}

const pow2 = (n: number) => 2 ** Math.ceil(Math.log2(Math.max(1, n)));
const round4 = (n: number) => Math.max(4, Math.round(n / 4) * 4);

/** Shelves of cells (tallest first) in rows of `side`; the atlas's used width and height, or null when it overflows. */
function shelve(cells: SkinCell[], side: number): { w: number; h: number } | null {
  const order = cells.map((_, i) => i).sort((a, b) => cells[b].h - cells[a].h || a - b);
  const g = SKIN_GUTTER;
  let x = 0;
  let y = 0;
  let row = 0;
  let w = 0;
  for (const i of order) {
    const c = cells[i];
    const cw = c.w + 2 * g;
    const ch = c.h + 2 * g;
    if (cw > side) return null;
    if (x + cw > side) {
      y += row;
      x = 0;
      row = 0;
    }
    c.x = x + g;
    c.y = y + g;
    x += cw;
    row = Math.max(row, ch);
    w = Math.max(w, x);
  }
  const h = y + row;
  return h <= side ? { w, h } : null;
}

/** The atlas layout of a model's materials' images; null when no material draws an image. */
export function skinLayout(images: ModelImage[] | undefined, materials: ModelMaterial[] | undefined): SkinLayout | null {
  if (!images?.length || !materials?.length) return null;
  const cells: SkinCell[] = [];
  const keyed = new Map<string, number>();
  const cellOf = materials.map((m) => {
    const im = m.image !== undefined ? images[m.image] : undefined;
    if (!im) return -1;
    const tint: SkinCell['tint'] = [m.color[0], m.color[1], m.color[2], m.color[3]];
    const key = `${m.image}|${tint.map((c) => c.toFixed(3)).join(',')}`;
    let c = keyed.get(key);
    if (c === undefined) {
      c = cells.length;
      keyed.set(key, c);
      cells.push({ src: im.src, png: im.png, x: 0, y: 0, w: im.w, h: im.h, tint });
    }
    return c;
  });
  if (!cells.length) return null;
  const full = cells.map((c) => {
    const k = Math.min(1, SKIN_CELL_MAX / Math.max(c.w, c.h));
    return [c.w * k, c.h * k];
  });
  const area = full.reduce((s, [w, h]) => s + (w + 2 * SKIN_GUTTER) * (h + 2 * SKIN_GUTTER), 0);
  let s = Math.min(1, Math.sqrt((0.9 * SKIN_MAX_SIDE * SKIN_MAX_SIDE) / area));
  for (let tries = 0; tries < 40; tries++, s *= 0.92) {
    cells.forEach((c, i) => {
      c.w = Math.min(SKIN_CELL_MAX, round4(full[i][0] * s));
      c.h = Math.min(SKIN_CELL_MAX, round4(full[i][1] * s));
    });
    const used = shelve(cells, SKIN_MAX_SIDE);
    if (used) return { w: pow2(used.w), h: pow2(used.h), cells, cellOf };
  }
  return null;
}

/** The steps a packed coordinate has an axis (12 bits). */
export const SKIN_UV_STEPS = 4095;

/**
 * A vertex's texture coordinates (`u`, `v` within the image, 0..1, v down from the top) in `cell` of a `w` x `h` atlas,
 * as the one float a mesh vertex keeps it in: -(1 + x * 4096 + y), x and y in 0..4095 across the atlas.
 */
export function packSkinUv(cell: Pick<SkinCell, 'x' | 'y' | 'w' | 'h'>, u: number, v: number, w: number, h: number): number {
  const cu = u < 0 ? 0 : u > 1 ? 1 : u;
  const cv = v < 0 ? 0 : v > 1 ? 1 : v;
  const x = Math.round(((cell.x + cu * cell.w) / w) * SKIN_UV_STEPS);
  const y = Math.round(((cell.y + cv * cell.h) / h) * SKIN_UV_STEPS);
  return -(1 + x * 4096 + y);
}

/** A packed coordinate back as atlas 0..1 (what the shaders do); null for none. */
export function unpackSkinUv(p: number): [number, number] | null {
  if (!(p < 0)) return null;
  const q = -p - 1;
  const x = Math.floor(q / 4096);
  return [x / SKIN_UV_STEPS, (q - x * 4096) / SKIN_UV_STEPS];
}

/** Bytes an atlas takes on the GPU, RGBA8 with its mip levels. */
export function skinBytes(w: number, h: number): number {
  let n = 0;
  for (let l = 0; l < SKIN_LEVELS; l++) n += Math.max(1, w >> l) * Math.max(1, h >> l) * 4;
  return n;
}
