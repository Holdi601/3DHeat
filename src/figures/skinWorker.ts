/**
 * A pack model's atlas made off the page's thread (`skinLayout.ts` says
 * where each image goes): the model's file read again (the server's route
 * hands out the `.glb` itself with `raw=1`; a shared pack's from this
 * browser's cache), each base-colour image decoded and drawn into its cell at
 * the cell's size, its edge repeated into the gutter, the material's colour
 * multiplied in, then `SKIN_LEVELS` mip levels halved down. Handed back as
 * RGBA8 rows, without a copy; the renderer puts them on the GPU a slice a
 * frame (`render/figureSkins.ts`).
 */

import { readGlb } from './modelpack';
import { imageBytes } from './modelSkin';
import { SKIN_GUTTER, SKIN_LEVELS, type SkinRef } from './skinLayout';
import { SHARED_CACHE, sharedCacheKey } from './sharedFigure';

export interface SkinAsk {
  id: number;
  skin: SkinRef;
}

export interface SkinAnswer {
  id: number;
  /** The atlas's levels, full size first (`w` x `h`, then halved). Absent: it could not be made (`error`). */
  w?: number;
  h?: number;
  levels?: Uint8Array[];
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

/** One level halved (2x2 box filter; an odd last row or column is folded into its neighbour's). */
export function halve(src: Uint8Array, w: number, h: number): { data: Uint8Array; w: number; h: number } {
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
      for (let k = 0; k < 4; k++) out[o + k] = (src[a + k] + src[b + k] + src[c + k] + src[d + k] + 2) >> 2;
    }
  }
  return { data: out, w: nw, h: nh };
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
  for (const c of skin.cells) {
    let bmp = bitmaps.get(c.src);
    if (bmp === undefined) {
      let src: Blob | null = null;
      if (file) {
        const im = file.images[c.src];
        src = im ? file.blob.slice(im.at, im.at + im.bytes, im.mime) : null;
      } else {
        const img = imageBytes(json!, bin!, c.src);
        src = img ? new Blob([img.bytes.slice()], { type: img.mime }) : null;
      }
      try {
        bmp = src ? await createImageBitmap(src, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }) : null;
      } catch {
        bmp = null;
      }
      bitmaps.set(c.src, bmp);
    }
    if (!bmp) {
      // An image that does not decode: the cell in the material's colour (white, tinted below), never black.
      bad++;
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
  for (const b of bitmaps.values()) b?.close();
  const px = new Uint8Array(ctx.getImageData(0, 0, skin.w, skin.h).data.buffer);
  for (const c of skin.cells) tintCell(px, skin.w, Math.max(0, c.x - G), Math.max(0, c.y - G), Math.min(skin.w, c.x + c.w + G) - Math.max(0, c.x - G), Math.min(skin.h, c.y + c.h + G) - Math.max(0, c.y - G), c.tint);
  const levels: Uint8Array[] = [px];
  let lv: { data: Uint8Array; w: number; h: number } = { data: px, w: skin.w, h: skin.h };
  for (let l = 1; l < SKIN_LEVELS; l++) {
    lv = halve(lv.data, lv.w, lv.h);
    levels.push(lv.data);
  }
  return { id: 0, w: skin.w, h: skin.h, levels, ...(bad ? { bad } : {}) };
}

if (typeof self !== 'undefined' && typeof (self as unknown as { document?: unknown }).document === 'undefined' && typeof window === 'undefined') {
  self.onmessage = async (e: MessageEvent<SkinAsk>) => {
    const { id, skin } = e.data;
    const post = (a: SkinAnswer, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(a, transfer);
    try {
      const a = await build(skin);
      post({ ...a, id }, a.levels.map((l) => l.buffer as ArrayBuffer));
    } catch (err) {
      post({ id, error: String(err) });
    }
  };
}
