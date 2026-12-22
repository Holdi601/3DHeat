/**
 * A pack model's atlas made off the page's thread (`skinLayout.ts` says
 * where each image goes): the model's file read again (the server's route
 * hands out the `.glb` itself with `raw=1`; a shared pack's from this
 * browser's cache), each base-colour image decoded and drawn into its cell at
 * the cell's size, its edge repeated into the gutter, the material's colour
 * multiplied in, then `SKIN_LEVELS` mip levels halved down. Handed back as
 * RGBA8 rows, without a copy; the renderer puts them on the GPU a slice a
 * frame (`render/figureSkins.ts`).
 *
 * A skin with surface maps (`SkinRef.surface`) gets its surface atlas too, at
 * half the size, cell for cell: normal x and y (as the map has them, 0..255),
 * roughness and metal (the map's times the factors; a cell without maps flat,
 * at its factors). An occlusion map darkens the cell's colours.
 */

import { readGlb } from './modelpack';
import { imageBytes } from './modelSkin';
import { SKIN_GUTTER, SKIN_LEVELS, SURFACE_GUTTER, surfaceSize, type SkinCell, type SkinRef } from './skinLayout';
import { SHARED_CACHE, sharedCacheKey } from './sharedFigure';
import { bc7Bytes, encodeBc7 } from './bc7';

export interface SkinAsk {
  id: number;
  skin: SkinRef;
  /** `ready`: compressed (`bc7.ts`) if it was kept from before, else as it is. `make`: compressed, made now and kept. Absent: as it is. */
  packed?: 'ready' | 'make';
}

export interface SkinAnswer {
  id: number;
  /** The atlas's levels, full size first (`w` x `h`, then halved). Absent: it could not be made (`error`). */
  w?: number;
  h?: number;
  levels?: Uint8Array[];
  /** The surface atlas's levels (`SkinRef.surface`), half `w` x `h` first. */
  surface?: Uint8Array[];
  /** The levels are BC7 blocks. */
  packed?: boolean;
  /** Images that could not be read or decoded: their cells keep the material's colour (counted, never a hole). */
  bad?: number;
  error?: string;
}

/** The model's `.glb`: from the server's route, or a shared pack's from this browser's cache. */
async function glbOf(at: string, tag: string): Promise<Uint8Array> {
  const shared = /^shared:([0-9a-f]{64}):/.exec(at);
  if (shared) {
    const hit = typeof caches === 'undefined' ? undefined : await (await caches.open(SHARED_CACHE)).match(sharedCacheKey(shared[1]));
    if (!hit) throw new Error('shared model not in the cache');
    return new Uint8Array(await hit.arrayBuffer());
  }
  const r = await fetch(`${at}?v=${encodeURIComponent(tag)}&raw=1`);
  if (!r.ok) throw new Error(`model file: HTTP ${r.status}`);
  const b = new Uint8Array(await r.arrayBuffer());
  if (b.length < 12 || b[0] !== 0x67 || b[1] !== 0x6c || b[2] !== 0x54 || b[3] !== 0x46) throw new Error('the server did not hand out the model file');
  return b;
}

/**
 * One level halved (2x2 box filter; an odd last row or column is folded into its neighbour's). `byAlpha` (the colour
 * atlas): the colour is the four texels' weighted by their alpha, so a cut-out's clear texels never lend it theirs -
 * averaged straight, a hair card's clear texels (any colour, often light) turned its strands into light patches far
 * off. Without it (the surface atlas, whose alpha is metal) each channel is averaged on its own.
 */
export function halve(src: Uint8Array, w: number, h: number, byAlpha = false): { data: Uint8Array; w: number; h: number } {
  const nw = Math.max(1, w >> 1);
  const nh = Math.max(1, h >> 1);
  const out = new Uint8Array(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    const y0 = Math.min(h - 1, y * 2);
    const y1 = Math.min(h - 1, y * 2 + 1);
    for (let x = 0; x < nw; x++) {
      const x0 = Math.min(w - 1, x * 2);
      const x1 = Math.min(w - 1, x * 2 + 1);
      const a = (y0 * w + x0) * 4, b = (y0 * w + x1) * 4, c = (y1 * w + x0) * 4, d = (y1 * w + x1) * 4;
      const o = (y * nw + x) * 4;
      const sa = src[a + 3] + src[b + 3] + src[c + 3] + src[d + 3];
      if (byAlpha && sa > 0 && sa < 4 * 255) {
        for (let k = 0; k < 3; k++) out[o + k] = Math.round((src[a + k] * src[a + 3] + src[b + k] * src[b + 3] + src[c + k] * src[c + 3] + src[d + k] * src[d + 3]) / sa);
        out[o + 3] = (sa + 2) >> 2;
      } else for (let k = 0; k < 4; k++) out[o + k] = (src[a + k] + src[b + k] + src[c + k] + src[d + k] + 2) >> 2;
    }
  }
  return { data: out, w: nw, h: nh };
}

/**
 * A cut-out cell's levels keep the share of it that stands (`SkinCell.cut`): halving averages a hair card's thin
 * strands' alpha under the cut, so far off the hair thinned to a few strands and the head's skin showed through in
 * pale patches. Each level's alpha in the cell (and its gutter) is scaled so that as many of its texels reach the cut
 * as at the full size. `levels` the colour atlas's, the full size first, each made from the one before unscaled.
 */
export function keepCoverage(levels: Uint8Array[], w: number, h: number, cells: readonly SkinCell[], gutter: number): void {
  for (const c of cells) {
    if (c.cut === undefined || c.src === undefined) continue;
    const cut = Math.max(1, Math.min(255, Math.round(c.cut * 255)));
    let stand = 0;
    for (let y = c.y; y < c.y + c.h; y++) for (let x = c.x; x < c.x + c.w; x++) if (levels[0][(y * w + x) * 4 + 3] >= cut) stand++;
    const share = stand / (c.w * c.h);
    if (share <= 0 || share >= 1) continue;
    for (let l = 1; l < levels.length; l++) {
      const lw = Math.max(1, w >> l), lh = Math.max(1, h >> l);
      const x0 = c.x >> l, y0 = c.y >> l, cw = Math.max(1, c.w >> l), ch = Math.max(1, c.h >> l);
      const px = levels[l];
      const hist = new Uint32Array(256);
      for (let y = y0; y < Math.min(lh, y0 + ch); y++) for (let x = x0; x < Math.min(lw, x0 + cw); x++) hist[px[(y * lw + x) * 4 + 3]]++;
      // The alpha that as many texels reach as stood at the full size: scaled to the cut.
      const want = Math.max(1, Math.round(share * cw * ch));
      let at = 255;
      for (let n = 0; at > 0; at--) if ((n += hist[at]) >= want) break;
      if (at <= 0 || at === cut) continue;
      const k = cut / at;
      const g = Math.ceil(gutter / 2 ** l);
      for (let y = Math.max(0, y0 - g); y < Math.min(lh, y0 + ch + g); y++)
        for (let x = Math.max(0, x0 - g); x < Math.min(lw, x0 + cw + g); x++) {
          const o = (y * lw + x) * 4 + 3;
          px[o] = Math.min(255, Math.round(px[o] * k));
        }
    }
  }
}

/** The material's colour multiplied into a cell and its gutter (both sRGB: the product of two powers is one). */
export function tintCell(px: Uint8Array, w: number, x0: number, y0: number, cw: number, ch: number, tint: readonly number[]): void {
  if (tint[0] >= 0.999 && tint[1] >= 0.999 && tint[2] >= 0.999 && tint[3] >= 0.999) return;
  for (let y = y0; y < y0 + ch; y++)
    for (let x = x0; x < x0 + cw; x++) {
      const o = (y * w + x) * 4;
      for (let k = 0; k < 4; k++) px[o + k] = Math.round(px[o + k] * tint[k]);
    }
}

/** Texels this clear or clearer take the cell's colour (`clearTexels`). */
export const CLEAR_BELOW = 16;

/**
 * A cell's nearly clear texels (alpha under `CLEAR_BELOW`), gutter included, in the colour of the rest of the cell
 * (weighted by alpha). Read back from the canvas, such a texel's colour is its stored one divided by its alpha: a
 * texel of alpha 1 comes back white or black whatever it was. Filtered next to a cut-out's strands, those colours
 * showed as light patches in the hair; a cell without such texels is left as it is.
 */
export function clearTexels(px: Uint8Array, w: number, h: number, x: number, y: number, cw: number, ch: number, g: number): void {
  const x0 = Math.max(0, x - g), x1 = Math.min(w, x + cw + g), y0 = Math.max(0, y - g), y1 = Math.min(h, y + ch + g);
  let r = 0, gr = 0, b = 0, sa = 0, clear = 0;
  for (let yy = y0; yy < y1; yy++)
    for (let xx = x0; xx < x1; xx++) {
      const o = (yy * w + xx) * 4;
      const a = px[o + 3];
      if (a < CLEAR_BELOW) {
        clear++;
        continue;
      }
      r += px[o] * a;
      gr += px[o + 1] * a;
      b += px[o + 2] * a;
      sa += a;
    }
  if (!clear || !sa) return;
  const c = [Math.round(r / sa), Math.round(gr / sa), Math.round(b / sa)];
  for (let yy = y0; yy < y1; yy++)
    for (let xx = x0; xx < x1; xx++) {
      const o = (yy * w + xx) * 4;
      if (px[o + 3] < CLEAR_BELOW) {
        px[o] = c[0];
        px[o + 1] = c[1];
        px[o + 2] = c[2];
      }
    }
}

/** Copies a cell's edge rows and columns out into its gutter of `g` px (RGBA8 rows `w` wide, `h` high). */
export function fillGutter(px: Uint8Array, w: number, h: number, x: number, y: number, cw: number, ch: number, g: number): void {
  const x0 = Math.max(0, x - g);
  const x1 = Math.min(w, x + cw + g);
  for (let r = y; r < y + ch; r++) {
    const row = r * w * 4;
    for (let c = x0; c < x; c++) px.copyWithin(row + c * 4, row + x * 4, row + x * 4 + 4);
    for (let c = x + cw; c < x1; c++) px.copyWithin(row + c * 4, row + (x + cw - 1) * 4, row + (x + cw) * 4);
  }
  for (let r = Math.max(0, y - g); r < y; r++) px.copyWithin(r * w * 4 + x0 * 4, y * w * 4 + x0 * 4, y * w * 4 + x1 * 4);
  for (let r = y + ch; r < Math.min(h, y + ch + g); r++) px.copyWithin(r * w * 4 + x0 * 4, (y + ch - 1) * w * 4 + x0 * 4, (y + ch - 1) * w * 4 + x1 * 4);
}

/**
 * A cell of the surface atlas (RGBA8 `w` wide): normal x, y from `nrm` (flat without), roughness and metal from `mr`
 * (green, blue) times the cell's factors (the factors alone without).
 */
export function surfaceCell(px: Uint8Array, w: number, x: number, y: number, cw: number, ch: number, c: Pick<SkinCell, 'rough' | 'metal' | 'nscale'>, nrm: Uint8ClampedArray | null, mr: Uint8ClampedArray | null): void {
  const rf = c.rough ?? 1;
  const mf = c.metal ?? 0;
  // The normal map's strength (glTF `scale`) on its x and y, about the flat 128.
  const k = c.nscale ?? 1;
  const bend = (v: number) => (k === 1 ? v : Math.max(0, Math.min(255, Math.round(128 + (v - 128) * k))));
  const rk = Math.round(rf * 255);
  const mk = Math.round(mf * 255);
  for (let r = 0; r < ch; r++)
    for (let q = 0; q < cw; q++) {
      const o = ((y + r) * w + x + q) * 4;
      const i = (r * cw + q) * 4;
      px[o] = nrm ? bend(nrm[i]) : 128;
      px[o + 1] = nrm ? bend(nrm[i + 1]) : 128;
      px[o + 2] = mr ? Math.round(mr[i + 1] * rf) : rk;
      px[o + 3] = mr ? Math.round(mr[i + 2] * mf) : mk;
    }
}

async function build(skin: SkinRef): Promise<SkinAnswer & { levels: Uint8Array[] }> {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') throw new Error('no OffscreenCanvas in this browser');
  // A race car file's images are read from the file itself at their offsets, never copied whole.
  const file = skin.blob && skin.images ? { blob: skin.blob, images: skin.images } : null;
  const { json, bin } = file ? { json: null, bin: null } : readGlb(await glbOf(skin.at, skin.tag));
  const canvas = new OffscreenCanvas(skin.w, skin.h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('no 2D canvas');
  const G = SKIN_GUTTER;
  let bad = 0;
  const bitmaps = new Map<number, ImageBitmap | null>();
  const bitmap = async (src: number): Promise<ImageBitmap | null> => {
    let bmp = bitmaps.get(src);
    if (bmp === undefined) {
      let blob: Blob | null = null;
      if (file) {
        const im = file.images[src];
        blob = im ? file.blob.slice(im.at, im.at + im.bytes, im.mime) : null;
      } else {
        const img = imageBytes(json!, bin!, src);
        blob = img ? new Blob([img.bytes.slice()], { type: img.mime }) : null;
      }
      try {
        bmp = blob ? await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }) : null;
      } catch {
        bmp = null;
      }
      if (!bmp) bad++;
      bitmaps.set(src, bmp);
    }
    return bmp;
  };
  // A map's pixels at a cell's size (normal, metal/roughness, occlusion maps), drawn on a canvas of its own.
  let scratch: OffscreenCanvasRenderingContext2D | null = null;
  const pixels = async (src: number | undefined, w: number, h: number): Promise<Uint8ClampedArray | null> => {
    const bmp = src !== undefined ? await bitmap(src) : null;
    if (!bmp || w < 1 || h < 1) return null;
    if (!scratch || scratch.canvas.width < w || scratch.canvas.height < h) scratch = new OffscreenCanvas(Math.max(w, scratch?.canvas.width ?? 0), Math.max(h, scratch?.canvas.height ?? 0)).getContext('2d', { willReadFrequently: true });
    if (!scratch) return null;
    scratch.imageSmoothingEnabled = true;
    scratch.imageSmoothingQuality = 'high';
    scratch.clearRect(0, 0, w, h);
    scratch.drawImage(bmp, 0, 0, w, h);
    return scratch.getImageData(0, 0, w, h).data;
  };
  for (const c of skin.cells) {
    const bmp = c.src !== undefined ? await bitmap(c.src) : null;
    if (!bmp) {
      // No image (a look's colour cell), or one that does not decode: the cell in the material's colour (white,
      // tinted below), never black.
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(c.x - G, c.y - G, c.w + 2 * G, c.h + 2 * G);
      continue;
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(c.x - G, c.y - G, c.w + 2 * G, c.h + 2 * G);
    ctx.drawImage(bmp, c.x, c.y, c.w, c.h);
    // The gutter: the cell's edge rows and columns repeated outwards, so mip levels and filtering never read a neighbour.
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(canvas, c.x, c.y, 1, c.h, c.x - G, c.y, G, c.h);
    ctx.drawImage(canvas, c.x + c.w - 1, c.y, 1, c.h, c.x + c.w, c.y, G, c.h);
    ctx.drawImage(canvas, c.x - G, c.y, c.w + 2 * G, 1, c.x - G, c.y - G, c.w + 2 * G, G);
    ctx.drawImage(canvas, c.x - G, c.y + c.h - 1, c.w + 2 * G, 1, c.x - G, c.y + c.h, c.w + 2 * G, G);
  }
  const px = new Uint8Array(ctx.getImageData(0, 0, skin.w, skin.h).data.buffer);
  for (const c of skin.cells) if (c.src !== undefined) clearTexels(px, skin.w, skin.h, c.x, c.y, c.w, c.h, G);
  for (const c of skin.cells) {
    tintCell(px, skin.w, Math.max(0, c.x - G), Math.max(0, c.y - G), Math.min(skin.w, c.x + c.w + G) - Math.max(0, c.x - G), Math.min(skin.h, c.y + c.h + G) - Math.max(0, c.y - G), c.tint);
    // Occlusion (the map's red): baked into the colours, gutter included.
    const ao = c.ao !== undefined ? await pixels(c.ao, c.w, c.h) : null;
    if (ao) {
      for (let r = 0; r < c.h; r++)
        for (let q = 0; q < c.w; q++) {
          const o = ((c.y + r) * skin.w + c.x + q) * 4;
          const k = ao[(r * c.w + q) * 4] / 255;
          px[o] = Math.round(px[o] * k);
          px[o + 1] = Math.round(px[o + 1] * k);
          px[o + 2] = Math.round(px[o + 2] * k);
        }
      fillGutter(px, skin.w, skin.h, c.x, c.y, c.w, c.h, G);
    }
  }
  const levels = mips(px, skin.w, skin.h, true);
  keepCoverage(levels, skin.w, skin.h, skin.cells, G);
  let surface: Uint8Array[] | undefined;
  if (skin.surface) {
    const s = surfaceSize(skin.w, skin.h);
    const sp = new Uint8Array(s.w * s.h * 4);
    // Flat, rough 1, metal 0 where no cell is.
    for (let o = 0; o < sp.length; o += 4) sp.set([128, 128, 255, 0], o);
    for (const c of skin.cells) {
      const x = c.x >> 1;
      const y = c.y >> 1;
      const cw = Math.max(1, c.w >> 1);
      const ch = Math.max(1, c.h >> 1);
      surfaceCell(sp, s.w, x, y, cw, ch, c, await pixels(c.nrm, cw, ch), await pixels(c.mr, cw, ch));
      fillGutter(sp, s.w, s.h, x, y, cw, ch, SURFACE_GUTTER);
    }
    surface = mips(sp, s.w, s.h);
  }
  for (const b of bitmaps.values()) b?.close();
  return { id: 0, w: skin.w, h: skin.h, levels, ...(surface ? { surface } : {}), ...(bad ? { bad } : {}) };
}

/**
 * Compressed atlases kept in this browser, by their model's version (`SkinRef.key` has the pack's tag). The name
 * changes with every change to how an atlas is made (`skinKept.test.ts` holds it to the code), so an atlas made
 * before is never used again; the older ones are deleted (`dropOlder`).
 */
export const KEPT = '3dheat-atlas-bc7-2';
const KEPT_FAMILY = '3dheat-atlas-bc7-';
let dropped = false;

/** The atlases older versions kept, deleted once a session: up to a gigabyte no one reads any more. */
async function dropOlder(): Promise<void> {
  if (dropped) return;
  dropped = true;
  for (const name of await caches.keys()) if (name.startsWith(KEPT_FAMILY) && name !== KEPT) await caches.delete(name);
}
/** The most kept, the oldest going first: about a gigabyte. */
const MOST_KEPT = 160;
const keptAt = (skin: SkinRef) => `/__heat3d/kept-atlas/${encodeURIComponent(`${skin.key}|${skin.w}x${skin.h}|${skin.surface ? 's' : ''}`)}`;

/** Bytes of each level, the atlas's first, then its surface atlas's. */
function packedSizes(skin: SkinRef): number[] {
  const of = (w: number, h: number) => Array.from({ length: SKIN_LEVELS }, (_, l) => bc7Bytes(Math.max(1, w >> l), Math.max(1, h >> l)));
  const s = surfaceSize(skin.w, skin.h);
  return [...of(skin.w, skin.h), ...(skin.surface ? of(s.w, s.h) : [])];
}

/** A kept file's levels; null: not the size this atlas has (another version wrote it). */
export function splitKept(bytes: Uint8Array, skin: SkinRef): (SkinAnswer & { levels: Uint8Array[] }) | null {
  const sizes = packedSizes(skin);
  if (bytes.length !== sizes.reduce((a, b) => a + b, 0)) return null;
  let at = 0;
  const all = sizes.map((n) => bytes.slice(at, (at += n)));
  return { id: 0, w: skin.w, h: skin.h, packed: true, levels: all.slice(0, SKIN_LEVELS), ...(skin.surface ? { surface: all.slice(SKIN_LEVELS) } : {}) };
}

async function kept(skin: SkinRef): Promise<(SkinAnswer & { levels: Uint8Array[] }) | null> {
  // A file the user opened (a race car's) is not kept: its key says nothing of its contents.
  if (skin.blob || typeof caches === 'undefined') return null;
  try {
    await dropOlder();
    const hit = await (await caches.open(KEPT)).match(keptAt(skin));
    return hit ? splitKept(new Uint8Array(await hit.arrayBuffer()), skin) : null;
  } catch {
    return null;
  }
}

/** The atlas built and compressed: about a second for the largest, on this worker's own thread. */
async function pack(skin: SkinRef): Promise<SkinAnswer & { levels: Uint8Array[] }> {
  const a = await build(skin);
  const s = surfaceSize(skin.w, skin.h);
  const of = (levels: Uint8Array[], w: number, h: number) => levels.map((x, l) => encodeBc7(x, Math.max(1, w >> l), Math.max(1, h >> l)));
  const levels = of(a.levels, skin.w, skin.h);
  const surface = a.surface && of(a.surface, s.w, s.h);
  // One with an image missing is not kept: it may be there next time.
  if (!skin.blob && !a.bad && typeof caches !== 'undefined')
    try {
      const c = await caches.open(KEPT);
      await c.put(keptAt(skin), new Response(new Blob([...levels, ...(surface ?? [])] as Uint8Array<ArrayBuffer>[])));
      const all = await c.keys();
      for (const old of all.slice(0, Math.max(0, all.length - MOST_KEPT))) await c.delete(old);
    } catch {
      // No room to keep it: made again next time.
    }
  return { ...a, packed: true, levels, ...(surface ? { surface } : {}) };
}

/** An atlas and its `SKIN_LEVELS` - 1 halvings (`byAlpha`: the colour atlas, see `halve`). */
function mips(top: Uint8Array, w: number, h: number, byAlpha = false): Uint8Array[] {
  const levels: Uint8Array[] = [top];
  let lv: { data: Uint8Array; w: number; h: number } = { data: top, w, h };
  for (let l = 1; l < SKIN_LEVELS; l++) {
    lv = halve(lv.data, lv.w, lv.h, byAlpha);
    levels.push(lv.data);
  }
  return levels;
}

if (typeof self !== 'undefined' && typeof (self as unknown as { document?: unknown }).document === 'undefined' && typeof window === 'undefined') {
  self.onmessage = async (e: MessageEvent<SkinAsk>) => {
    const { id, skin, packed } = e.data;
    const post = (a: SkinAnswer, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(a, transfer);
    try {
      const a = (packed && (await kept(skin))) || (packed === 'make' ? await pack(skin) : await build(skin));
      post({ ...a, id }, [...a.levels, ...(a.surface ?? [])].map((l) => l.buffer as ArrayBuffer));
    } catch (err) {
      post({ id, error: String(err) });
    }
  };
}
