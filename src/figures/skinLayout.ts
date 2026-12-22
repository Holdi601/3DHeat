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
 *
 * Where a model has normal or metal/roughness maps (or roughness and metal
 * factors), a second atlas at half the size holds them cell for cell, at the
 * same places (`surfaceAtlas`): normal x and y, roughness, metal. Without them
 * there is none and the figure draws as before.
 *
 * A model's looks (camouflages, `ModelVariant`) share the layout: a material a
 * look draws differently has a cell of its own, and each look's atlas draws
 * that look's image into it (`SkinRef.looks`, `lookSkin`). The meshes stay the
 * same; an instance is drawn with the atlas of its look.
 */

import { MAX_VARIANTS, setModelVariantsMax, type ModelImage, type ModelMaterial, type ModelVariant } from './modelSkin';

/** The longest side of a figure's atlas in a browser, px. */
export const SKIN_MAX_SIDE = 2048;
/** The longest side of one image in it in a browser, px (the contract's 1024 for a model's finest level). */
export const SKIN_CELL_MAX = 1024;
/**
 * The app's (bound by its hardware only): an atlas up to 4096 px a side, an image up to 2048 - the most a vertex's
 * place in one float (`packSkinUv`, 12 bits an axis) still finds within a texel; a model's every look (`MAX_VARIANTS`
 * a browser's). Only models whose images do not fit a browser's atlas at full size get the larger one; the card's
 * room decides each atlas's drawn size as before (`render/skinRoom.ts`).
 */
export const SKIN_MAX_SIDE_APP = 4096;
export const SKIN_CELL_MAX_APP = 2048;

export interface SkinLimits {
  side: number;
  cell: number;
  /** Looks a model keeps, its default among them. */
  variants: number;
}

/** A browser's limits (`app` false) or the app's. */
export function skinLimitsFor(app: boolean): SkinLimits {
  return app ? { side: SKIN_MAX_SIDE_APP, cell: SKIN_CELL_MAX_APP, variants: Infinity } : { side: SKIN_MAX_SIDE, cell: SKIN_CELL_MAX, variants: MAX_VARIANTS };
}

let limitsNow = skinLimitsFor(typeof globalThis !== 'undefined' && '__TAURI_INTERNALS__' in globalThis);

/** The limits models are laid out with here: the page's own; a worker is told the page's (`setSkinApp`). */
export function skinLimits(): SkinLimits {
  return limitsNow;
}

/** A worker building models for the app's page takes the app's limits. */
export function setSkinApp(app: boolean): void {
  limitsNow = skinLimitsFor(app);
  setModelVariantsMax(limitsNow.variants);
}
/** Edge pixels repeated round each image, px. */
export const SKIN_GUTTER = 8;
/** Mip levels of an atlas, its full size included. */
export const SKIN_LEVELS = 5;

export interface SkinCell {
  /** The image's index in the model's file (glTF `images`), and whether it is a PNG. Absent: the material's colour alone (a look's colour cell). */
  src?: number;
  png: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The material's colour (sRGB) and alpha, multiplied into the image's texels. */
  tint: [number, number, number, number];
  /** Its normal map, metal/roughness map and occlusion map (images in the model's file), the normal map's strength. */
  nrm?: number;
  nscale?: number;
  mr?: number;
  ao?: number;
  /** Its roughness and metal (factors, times the maps'); absent: 1 and 0. */
  rough?: number;
  metal?: number;
  /** A cut-out's threshold (glTF `MASK` `alphaCutoff`, 0..1): its levels keep the share it covers (`keepCoverage`). */
  cut?: number;
}

/** One of a model's looks beyond its default (`ModelVariant`): when it is picked, and its cells (the default's places). */
export interface SkinLook {
  name: string;
  team?: string;
  faction?: string;
  nation?: string;
  env?: string;
  cells: SkinCell[];
  surface?: boolean;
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
  /** Whether it has a surface atlas (`surfaceAtlas`): half `w` x `h`, the same cells at half their size. */
  surface?: boolean;
  /** The model's other looks (the default is this ref); `lookSkin` makes a look's own ref. */
  looks?: SkinLook[];
  /** What picks the default look (its team, faction, nation, climate: `figures/looks.ts`). */
  lookDefault?: Pick<SkinLook, 'team' | 'faction' | 'nation' | 'env'>;
}

export interface SkinLayout {
  w: number;
  h: number;
  cells: SkinCell[];
  /** Per material, its cell (-1: drawn in its colour alone). */
  cellOf: number[];
  surface: boolean;
  /** The model's looks beyond its default, in its `variants` order from the second. */
  looks: SkinLook[];
  lookDefault?: Pick<SkinLook, 'team' | 'faction' | 'nation' | 'env'>;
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

/** A material's part of a cell: its image, colour and maps. */
function cellLook(m: ModelMaterial, images: ModelImage[]): Omit<SkinCell, 'x' | 'y' | 'w' | 'h'> {
  const im = m.image !== undefined ? images[m.image] : undefined;
  const src = (k: number | undefined) => (k !== undefined ? images[k]?.src : undefined);
  const out: Omit<SkinCell, 'x' | 'y' | 'w' | 'h'> = { png: im?.png ?? false, tint: [m.color[0], m.color[1], m.color[2], m.color[3]] };
  if (im) out.src = im.src;
  if (src(m.normal) !== undefined) {
    out.nrm = src(m.normal);
    if (m.normalScale !== undefined) out.nscale = m.normalScale;
  }
  if (src(m.mr) !== undefined) out.mr = src(m.mr);
  if (src(m.ao) !== undefined) out.ao = src(m.ao);
  if (m.rough !== undefined) out.rough = m.rough;
  if (m.metal !== undefined) out.metal = m.metal;
  if (m.alpha === 'mask') out.cut = m.cutoff ?? 0.5;
  return out;
}

/** Whether a cell has anything for the surface atlas. */
export function cellHasSurface(c: SkinCell): boolean {
  return c.nrm !== undefined || c.mr !== undefined || c.ao !== undefined || (c.rough !== undefined && c.rough < 0.999) || (c.metal !== undefined && c.metal > 0.001);
}

/**
 * The atlas layout of a model's materials' images; null when no material draws an image. With `variants` (the
 * model's looks, default first), a material a look draws otherwise gets a cell of its own, as big as the largest
 * image it is drawn with, and each further look its cells (`looks`); materials only a look draws get none.
 */
export function skinLayout(images: ModelImage[] | undefined, materials: ModelMaterial[] | undefined, variants?: ModelVariant[], lim: SkinLimits = skinLimits()): SkinLayout | null {
  // The app's larger atlas only where a browser's would shrink the images: a model that fits one keeps its size.
  if (lim.side > SKIN_MAX_SIDE) {
    const small = layoutIn(images, materials, variants, SKIN_MAX_SIDE, lim.cell);
    if (!small || small.whole) return small?.layout ?? null;
  }
  return layoutIn(images, materials, variants, lim.side, lim.cell)?.layout ?? null;
}

/** `skinLayout` within an atlas of `SIDE` and cells of `CELL`; `whole`: every image at its size (within `CELL`). */
function layoutIn(images: ModelImage[] | undefined, materials: ModelMaterial[] | undefined, variants: ModelVariant[] | undefined, SIDE: number, CELL: number): { layout: SkinLayout; whole: boolean } | null {
  if (!images?.length || !materials?.length) return null;
  const others = (variants ?? []).slice(1);
  /** Per default material, what each further look draws it with (-1: itself). */
  const swap = new Map<number, number[]>();
  others.forEach((v, vi) => {
    for (let k = 0; k + 1 < v.map.length; k += 2) {
      const from = v.map[k];
      const to = v.map[k + 1];
      if (!materials[from] || !materials[to]) continue;
      let row = swap.get(from);
      if (!row) swap.set(from, (row = others.map(() => -1)));
      row[vi] = to;
    }
  });
  const sizeOf = (m: ModelMaterial) => (m.image !== undefined ? images[m.image] : undefined);
  const cells: SkinCell[] = [];
  const keyed = new Map<string, number>();
  const cellOf = materials.map((m, i) => {
    if (m.spare) return -1;
    const row = swap.get(i);
    const im = sizeOf(m);
    // A material a look changes: its own cell, sized for the largest image it is drawn with.
    if (row && (im || row.some((t) => t >= 0 && sizeOf(materials[t])))) {
      let w = im?.w ?? 0;
      let h = im?.h ?? 0;
      for (const t of row) {
        const ti = t >= 0 ? sizeOf(materials[t]) : undefined;
        if (ti && ti.w * ti.h > w * h) {
          w = ti.w;
          h = ti.h;
        }
      }
      return cells.push({ ...cellLook(m, images), x: 0, y: 0, w, h }) - 1;
    }
    if (!im) return -1;
    const look = cellLook(m, images);
    const key = `${m.image}|${look.tint.map((c) => c.toFixed(3)).join(',')}|${look.nrm}|${look.nscale}|${look.mr}|${look.ao}|${look.rough}|${look.metal}|${look.cut}`;
    let c = keyed.get(key);
    if (c === undefined) {
      c = cells.length;
      keyed.set(key, c);
      cells.push({ ...look, x: 0, y: 0, w: im.w, h: im.h });
    }
    return c;
  });
  if (!cells.length) return null;
  const full = cells.map((c) => {
    const k = Math.min(1, CELL / Math.max(c.w, c.h));
    return [c.w * k, c.h * k];
  });
  const area = full.reduce((s, [w, h]) => s + (w + 2 * SKIN_GUTTER) * (h + 2 * SKIN_GUTTER), 0);
  let s = Math.min(1, Math.sqrt((0.9 * SIDE * SIDE) / area));
  for (let tries = 0; tries < 40; tries++, s *= 0.92) {
    cells.forEach((c, i) => {
      c.w = Math.min(CELL, round4(full[i][0] * s));
      c.h = Math.min(CELL, round4(full[i][1] * s));
    });
    const used = shelve(cells, SIDE);
    if (!used) continue;
    const looks = others.map((v, vi): SkinLook => {
      const own = cells.map((c) => ({ ...c }));
      for (const [from, row] of swap) {
        const c = cellOf[from];
        if (c < 0 || row[vi] < 0) continue;
        const at = own[c];
        own[c] = { ...cellLook(materials[row[vi]], images), x: at.x, y: at.y, w: at.w, h: at.h };
      }
      return { name: v.name, ...(v.team ? { team: v.team } : {}), ...(v.faction ? { faction: v.faction } : {}), ...(v.nation ? { nation: v.nation } : {}), ...(v.env ? { env: v.env } : {}), cells: own, ...(own.some(cellHasSurface) ? { surface: true } : {}) };
    });
    const d = variants?.[0];
    const lookDefault = d && (d.team || d.faction || d.nation || d.env) ? { ...(d.team ? { team: d.team } : {}), ...(d.faction ? { faction: d.faction } : {}), ...(d.nation ? { nation: d.nation } : {}), ...(d.env ? { env: d.env } : {}) } : undefined;
    const layout: SkinLayout = { w: pow2(used.w), h: pow2(used.h), cells, cellOf, surface: cells.some(cellHasSurface), looks, ...(looks.length && lookDefault ? { lookDefault } : {}) };
    return { layout, whole: tries === 0 && s === 1 };
  }
  return null;
}

const lookRefs = new WeakMap<SkinRef, SkinRef[]>();

/**
 * A model's look `i` (1 and up: `SkinRef.looks[i - 1]`) as a ref of its own: the same places, its own images. 0: the
 * default pinned (the same atlas, never swapped for the look the level picks, `render/figureSkins.ts`).
 */
export function lookSkin(ref: SkinRef, i: number): SkinRef {
  if (!ref.looks?.length) return ref;
  const look = i > 0 ? ref.looks[i - 1] : undefined;
  let made = lookRefs.get(ref);
  if (!made) lookRefs.set(ref, (made = []));
  if (!look) return (made[0] ??= { key: ref.key, at: ref.at, tag: ref.tag, w: ref.w, h: ref.h, cells: ref.cells, ...(ref.surface ? { surface: true } : {}) });
  return (made[i] ??= { key: `${ref.key}#${i}`, at: ref.at, tag: ref.tag, w: ref.w, h: ref.h, cells: look.cells, ...(look.surface ? { surface: true } : {}) });
}

/** How far past its image's edge a triangle's coordinates may reach and still be drawn from it, clamped (`atlasShift`). */
export const UV_OVER = 0.1;

/**
 * The whole number of images a triangle's coordinates (`lo`..`hi` on one axis) are moved by to lie in its image: the
 * one that leaves least of it outside, that part then clamped to the edge (`packSkinUv`). Null when more than `UV_OVER`
 * would be outside (a tiled texture): drawn without it. A hair card's coordinates run a little past the edge (Snake's
 * to -0.044); taken only when the triangle lay inside after a whole move, 13 % of his cards were drawn as plain white
 * quads, the pale patches in his hair.
 */
export function atlasShift(lo: number, hi: number): number | null {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
  const a = Math.floor(lo + 1e-4);
  let best: number | null = null;
  let over = Infinity;
  for (const d of [a, a + 1]) {
    const o = Math.max(0, d - lo) + Math.max(0, hi - d - 1);
    if (o < over) {
      over = o;
      best = d;
    }
  }
  return over <= UV_OVER ? best : null;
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

/** The surface atlas's size (half the atlas's) and its cells' gutter, px. */
export function surfaceSize(w: number, h: number): { w: number; h: number } {
  return { w: Math.max(1, w >> 1), h: Math.max(1, h >> 1) };
}
export const SURFACE_GUTTER = SKIN_GUTTER / 2;

const sizes = new WeakMap<SkinRef, { px: number; round: number }>();
let round = 0;

/** A figure with this atlas is `px` long on screen this frame: the largest of a while decides which atlas gets the room (`render/skinRoom.ts`). */
export function noteSkinSize(ref: SkinRef | undefined, px: number): void {
  if (!ref) return;
  const s = sizes.get(ref);
  if (!s) sizes.set(ref, { px, round });
  else if (s.round !== round) {
    s.px = px;
    s.round = round;
  } else if (px > s.px) s.px = px;
}

/** The longest noted this round or the last; 0: none was. */
export function skinSizeOf(ref: SkinRef): number {
  const s = sizes.get(ref);
  return s && round - s.round <= 1 ? s.px : 0;
}

/** The room was shared out: sizes are taken anew from here. */
export function nextSkinRound(): void {
  round++;
}
