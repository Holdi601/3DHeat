/**
 * Which build of a figure is drawn, by how long it is on screen: its full
 * build from `FULL_FROM_PX` on, its coarse build below that, and its far
 * build only when it is truly tiny (under a third of that, about 13 px). Until
 * 2026-12 the full build held only from 120 px, so at a usual viewing distance
 * a game model was drawn as its far build, a few thousand triangles.
 *
 * A game's full-detail model (`meshfig.ts` `finestDeferred`, hundreds of
 * thousands of triangles) is its second build (tens of thousands) as the full
 * one, and its finest from `FINE_FROM_PX` on, where those extra triangles are
 * more than a pixel each: a tank followed at the default 60 m is over it. The
 * finest is made on demand and kept while drawn (`packModels.ts`); while
 * frames run late it starts further up (`render/engine.ts` `fineGovern`).
 *
 * A build is drawn only where it has at most about `TRIS_PER_PX2` triangles
 * per square pixel of the figure's length (`lodFromPx`): a full-detail model
 * whose second build is a million triangles (a helicopter's) hands over to its
 * far build (a few thousand) at about 100 px instead of 13, and its finest
 * comes only past where its own triangle count pays. Figures with light builds
 * keep the thresholds above.
 *
 * The CPU placing (`replay.ts`) and the GPU tracks (`render/gpuTracks/`) take
 * the same rule; both raise `fullPx` for a while when frames run late
 * (`render/engine.ts`), the CPU placing also while its figures come to more
 * vertices than a frame affords, and the GPU tracks never draw a finest build.
 */

import type { Template } from './kit';

/** The Figures setting "Model detail": automatic, high (no finest level), highest (the finest wherever full). */
export type ModelDetail = 'auto' | 'high' | 'highest';
export const MODEL_DETAILS: readonly ModelDetail[] = ['auto', 'high', 'highest'];

/** On-screen length (px) from which a figure is drawn in its full build. */
export const FULL_FROM_PX = 40;
/** On-screen length (px) from which a full-detail game model is drawn in its finest build (`Template.fine`). */
export const FINE_FROM_PX = 80;
/** The most the finest builds' threshold is raised to while frames run late (the CPU placing's governor, `render/engine.ts`). */
export const FINE_PX_MAX = 1200;
/** The far build below `fullPx / FAR_RATIO` (about 13 px at the default). */
export const FAR_RATIO = 3;
/** The most `fullPx` is raised to while frames run late (the GPU tracks' governor). */
export const FULL_PX_MAX = 160;

/**
 * Triangles a build may have per square pixel of the figure's on-screen length before a lighter one is drawn instead
 * (`lodFromPx`). A far build (at most ~8,000) at its 13 px has about 47; a coarse build of up to ~17,000 keeps the
 * usual 13 px.
 */
export const TRIS_PER_PX2 = 100;
/** The most a build's threshold is raised to by its triangles (it fits a byte of the GPU tracks' slots). */
export const LOD_PX_MAX = 255;

/** On-screen length (px) from which a build of `tris` triangles is worth drawing (`TRIS_PER_PX2`), 0 for none. */
export function lodFromPx(tris: number): number {
  return tris > 0 ? Math.min(LOD_PX_MAX, Math.ceil(Math.sqrt(tris / TRIS_PER_PX2))) : 0;
}

/**
 * Below which length (px) the far build is drawn: a third of `fullPx`, or higher for a figure whose coarse build is
 * heavy (`Template.farFromPx`), raised with `fullPx` when the governor raises it.
 */
export function farBelowPx(fullPx: number, farFromPx = 0): number {
  return Math.max(fullPx / FAR_RATIO, (farFromPx * fullPx) / FULL_FROM_PX);
}

/** 0: finest, 1: coarse, 2: far, for a figure `px` long on screen (`farFromPx`: the figure's own, `farBelowPx`). */
export function detailLevel(px: number, fullPx = FULL_FROM_PX, farFromPx = 0): 0 | 1 | 2 {
  if (!(px > 0)) return 0;
  if (px < farBelowPx(fullPx, farFromPx)) return 2;
  return px >= fullPx ? 0 : 1;
}

/**
 * How far under a threshold a unit goes before it changes to the coarser build (a share of the threshold): one at
 * the edge, or bobbing on its way, does not flick between builds. Finer builds come at the threshold itself.
 */
export const HOLD = 0.85;

/** `detailLevel` for a unit last drawn at `prev`: finer at once, coarser only once clearly past (`HOLD`). */
export function detailLevelHeld(px: number, prev: number | undefined, fullPx = FULL_FROM_PX, farFromPx = 0): 0 | 1 | 2 {
  const now = detailLevel(px, fullPx, farFromPx);
  if (prev === undefined || now <= prev) return now;
  const held = detailLevel(px / HOLD, fullPx, farFromPx);
  return (held > prev ? held : prev) as 0 | 1 | 2;
}

/** Whether a unit `px` long is drawn in its finest build, held as `detailLevelHeld` holds (it was: `was`). */
export function fineHeld(px: number, was: boolean, finePx = FINE_FROM_PX): boolean {
  return px >= (was ? finePx * HOLD : finePx);
}

/**
 * The build of `t` drawn at `level` for a figure `px` long on screen: at 0 its full build (a full-detail model's
 * finest from `FINE_FROM_PX` on, once it is here), at 1 its coarse build, at 2 its far build (else the coarse one).
 */
export function buildAt(t: Template, level: 0 | 1 | 2, px = Infinity): Template {
  if (level === 0) return (px >= FINE_FROM_PX ? t.fine?.() : null) ?? t;
  if (level === 1) return t.coarse?.() ?? t;
  return t.far?.() ?? t.coarse?.() ?? t;
}
