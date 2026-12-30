/**
 * An item's own look for the figure that holds it (`holdItem.ts` `ItemLook`): a figure has one atlas, the person's, so
 * the item's atlas (made as any figure's, `skinWorker.ts` `makeAtlas`) is read where each of its vertices sits in it and
 * goes into their colours. Made in the pack worker once an item; only a small level of the atlas is kept (a vertex's
 * colour needs no more), the rest let go.
 */

import type { ItemLook } from './holdItem';
import { unpackSkinUv, type SkinCell, type SkinRef } from './skinLayout';
// Imported before the pack worker's own code runs: the module answers a skin worker's messages, and the pack worker's
// handler, set after, replaces that one (imported later, it would replace the pack worker's).
import { makeAtlas } from './skinWorker';

/** The level kept: a quarter of the atlas's size each way. */
const KEPT_LEVEL = 2;

/** A look read from one level of an atlas (`levels[level]`, RGBA8, the atlas's `w` x `h` halved `level` times). */
export function lookFromAtlas(px: Uint8Array, w: number, h: number, level: number, cells: readonly Pick<SkinCell, 'x' | 'y' | 'w' | 'h'>[]): ItemLook {
  const lw = Math.max(1, w >> level);
  const lh = Math.max(1, h >> level);
  // The mean of its cells' texels, each by its alpha (a cut-out's clear texels lend it nothing).
  let r = 0,
    g = 0,
    b = 0,
    n = 0;
  for (const c of cells) {
    const x0 = Math.min(lw - 1, c.x >> level);
    const y0 = Math.min(lh - 1, c.y >> level);
    const x1 = Math.min(lw, x0 + Math.max(1, c.w >> level));
    const y1 = Math.min(lh, y0 + Math.max(1, c.h >> level));
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const o = (y * lw + x) * 4;
        const a = px[o + 3];
        r += px[o] * a;
        g += px[o + 1] * a;
        b += px[o + 2] * a;
        n += a;
      }
  }
  const mean: [number, number, number] = n > 0 ? [r / n / 255, g / n / 255, b / n / 255] : [0.16, 0.16, 0.17];
  const out: [number, number, number] = [0, 0, 0];
  return {
    mean,
    // One array for every answer: read at once (`holdItem` copies it into the vertex).
    at(p: number) {
      const uv = unpackSkinUv(p);
      if (!uv) return null;
      const x = Math.min(lw - 1, Math.floor(uv[0] * lw));
      const y = Math.min(lh - 1, Math.floor(uv[1] * lh));
      const o = (y * lw + x) * 4;
      out[0] = px[o] / 255;
      out[1] = px[o + 1] / 255;
      out[2] = px[o + 2] / 255;
      return out;
    },
  };
}

const made = new Map<string, Promise<ItemLook | null>>();

/** An item's look from its skin (`Template.skin`), once a model version; null where its atlas cannot be made. */
export function itemLook(skin: SkinRef): Promise<ItemLook | null> {
  let p = made.get(skin.key);
  if (!p) {
    p = (async () => {
      try {
        const a = await makeAtlas(skin);
        const level = Math.min(KEPT_LEVEL, a.levels.length - 1);
        return lookFromAtlas(a.levels[level].slice(), skin.w, skin.h, level, skin.cells);
      } catch {
        return null;
      }
    })();
    made.set(skin.key, p);
  }
  return p;
}
