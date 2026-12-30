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
 * A game model from a pack also has a tiny build (`tiny.ts`, a few hundred triangles, made from its far build in the
 * pack worker), drawn below `tinyBelowPx`: where its far build would have more than `TINY_TRIS_PER_PX2` triangles a
 * square pixel - about 40 px for a far build of 3,000 triangles, so two thousand units held at the Figures' minimum
 * length draw a few hundred triangles each instead of thousands. Between the tiny and the coarse build the far one is
 * always drawn for a while (`FAR_OVER_TINY`): each change is one step, never from a few hundred triangles straight to
 * tens of thousands. The CPU placing only; the GPU tracks keep three builds.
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
/**
 * The same for an item in someone's hands, by its own length: a gun's full build has as many triangles as the person
 * holding it (26,000 to 45,000 for Counter-Strike's rifles), on a third of the size. Below, its lighter builds.
 */
export const ITEM_FULL_PX = 160;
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
/**
 * The same for a game model's coarse build against its far one (`Template.farFromPx`): tighter, since two thousand
 * units held at the Figures' minimum length (36 px) drew their coarse builds of tens of thousands of triangles each.
 * A coarse build of 21,000 triangles (a pack's median) hands over at 46 px, one of 95,000 at 98 px; at those lengths
 * far and coarse builds differ on screen as they did at 13 px (`raster.ts`, 40 pack models).
 */
export const FAR_TRIS_PER_PX2 = 10;
/** The most a build's threshold is raised to by its triangles (it fits a byte of the GPU tracks' slots). */
export const LOD_PX_MAX = 255;

/** On-screen length (px) from which a build of `tris` triangles is worth drawing (`perPx2` a square pixel), 0 for none. */
export function lodFromPx(tris: number, perPx2 = TRIS_PER_PX2): number {
  return tris > 0 ? Math.min(LOD_PX_MAX, Math.ceil(Math.sqrt(tris / perPx2))) : 0;
}

/** Triangles a far build may have per square pixel of the figure's length before its tiny build is drawn instead. */
export const TINY_TRIS_PER_PX2 = 2;
/** The far build is drawn up to at least this many times the tiny build's threshold (capped at `fullPx`). */
export const FAR_OVER_TINY = 1.5;

/** On-screen length (px, at the default `fullPx`) below which a far build of `farTris` triangles hands over to the tiny one. */
export function tinyFromPx(farTris: number): number {
  return farTris > 0 ? Math.min(LOD_PX_MAX, Math.ceil(Math.sqrt(farTris / TINY_TRIS_PER_PX2))) : 0;
}

/** Tiny builds drawn at all: off, every unit takes the three builds it had before them (probes compare the two). */
export const tinyBuilds = { on: true };

/** Below which length (px) the tiny build is drawn (`Template.tinyFromPx`, 0: it has none), raised with `fullPx`, never past it. */
export function tinyBelowPx(fullPx: number, tinyPx = 0): number {
  return tinyPx > 0 && tinyBuilds.on ? Math.min(fullPx, (tinyPx * fullPx) / FULL_FROM_PX) : 0;
}

/**
 * Below which length (px) the far build is drawn: a third of `fullPx`, or higher for a figure whose coarse build is
 * heavy (`Template.farFromPx`), raised with `fullPx` when the governor raises it.
 */
export function farBelowPx(fullPx: number, farFromPx = 0): number {
  return Math.max(fullPx / FAR_RATIO, (farFromPx * fullPx) / FULL_FROM_PX);
}

/** A build: 0 finest, 1 coarse, 2 far, 3 tiny. */
export type DetailLevel = 0 | 1 | 2 | 3;

/**
 * The build for a figure `px` long on screen (`farFromPx`: the figure's own, `farBelowPx`; `tinyPx`: its
 * `Template.tinyFromPx`, `tinyBelowPx`).
 */
export function detailLevel(px: number, fullPx = FULL_FROM_PX, farFromPx = 0, tinyPx = 0): DetailLevel {
  if (!(px > 0)) return 0;
  const tiny = tinyBelowPx(fullPx, tinyPx);
  if (px < tiny) return 3;
  if (px < Math.max(farBelowPx(fullPx, farFromPx), Math.min(fullPx, tiny * FAR_OVER_TINY))) return 2;
  return px >= fullPx ? 0 : 1;
}

/**
 * How far under a threshold a unit goes before it changes to the coarser build (a share of the threshold): one at
 * the edge, or bobbing on its way, does not flick between builds. Finer builds come at the threshold itself.
 */
export const HOLD = 0.85;

/** `detailLevel` for a unit last drawn at `prev`: finer at once, coarser only once clearly past (`HOLD`). */
export function detailLevelHeld(px: number, prev: number | undefined, fullPx = FULL_FROM_PX, farFromPx = 0, tinyPx = 0): DetailLevel {
  const now = detailLevel(px, fullPx, farFromPx, tinyPx);
  if (prev === undefined || now <= prev) return now;
  const held = detailLevel(px / HOLD, fullPx, farFromPx, tinyPx);
  return (held > prev ? held : prev) as DetailLevel;
}

/** Whether a unit `px` long is drawn in its finest build, held as `detailLevelHeld` holds (it was: `was`). */
export function fineHeld(px: number, was: boolean, finePx = FINE_FROM_PX): boolean {
  return px >= (was ? finePx * HOLD : finePx);
}

/**
 * The build of `t` drawn at `level` for a figure `px` long on screen: at 0 its full build (a full-detail model's
 * finest from `FINE_FROM_PX` on, once it is here), at 1 its coarse build, at 2 its far build (else the coarse one), at
 * 3 its tiny build (else the far one).
 */
export function buildAt(t: Template, level: DetailLevel, px = Infinity): Template {
  const b = buildFor(t, level, px);
  return t.drawnAs ? t.drawnAs(b) : b;
}

function buildFor(t: Template, level: DetailLevel, px: number): Template {
  if (level === 0) return (px >= FINE_FROM_PX ? t.fine?.() : null) ?? t;
  if (level === 1) return t.coarse?.() ?? t;
  if (level === 3) {
    const tiny = t.tiny?.();
    if (tiny) return tiny;
  }
  return t.far?.() ?? t.coarse?.() ?? t;
}

/** The CPU placing's figures may come to this many vertices a frame before their full builds are drawn from further up. */
export const FIGURE_VERTEX_BUDGET = 45_000_000;
/**
 * A late frame raises the builds' thresholds only while the figures come to at least this share of `FIGURE_VERTEX_BUDGET`:
 * where they are a few million vertices, frames run late for something else (the level, the heat, the page), and the
 * coarser builds would save nothing. Until 2026-12-12 any late frame raised them - up to 1,200 px, the detailed models
 * then only right in front of the camera (FB12-M1), in the app always (its page has a late frame now and then).
 */
export const LATE_FIGURE_SHARE = 1 / 8;

/** A threshold's state: its value, and whether its last raise came from the vertices (it then waits for 70 % to come down). */
export interface Governed {
  px: number;
  forVertices: boolean;
}

/**
 * "Figure detail distance" (Settings and the Figures panel, `figures/detailDistance.ts`): how much further away than
 * the thresholds above a figure keeps its detailed builds - each member's own, on its own screen, never shared
 * (user test 2026-12-12, S1/M1: the detailed model came in far too late). 2 (the default since then): the full build
 * from 20 px on screen and a full-detail model's finest from 40 px, the far build below about 7 px. The governors
 * below may still raise the thresholds while frames run late (the distance then shown lowered, `effectiveDistance`).
 */
export const DETAIL_DISTANCE_DEFAULT = 2;
export const DETAIL_DISTANCE_MIN = 0.5;
/** The most a browser offers: a browser tab is capped so it does not run out of memory or crash. */
export const DETAIL_DISTANCE_MAX = 4;
/**
 * The most the app offers (2026-12-12 rule: the app, host or member, is limited by its hardware only - the frame
 * governors lower the distance in force while frames run late, nothing else caps it). At 16 the full build is drawn
 * from 2.5 px on screen: every unit that is more than a dot.
 */
export const DETAIL_DISTANCE_MAX_APP = 16;

/** The highest detail distance this kind of viewer offers: the app's or a browser's. */
export function distanceMax(app: boolean): number {
  return app ? DETAIL_DISTANCE_MAX_APP : DETAIL_DISTANCE_MAX;
}

/**
 * A detail distance kept within its range (anything unreadable: the default); `max`: the viewer's own top
 * (`distanceMax`), the app's by default - a distance someone else's viewer sent is taken as far as an app goes.
 */
export function clampDistance(d: unknown, max = DETAIL_DISTANCE_MAX_APP): number {
  return typeof d === 'number' && Number.isFinite(d) ? Math.max(DETAIL_DISTANCE_MIN, Math.min(max, d)) : DETAIL_DISTANCE_DEFAULT;
}

/** The full builds' threshold (px) at a detail distance, before any governor raises it. */
export function fullFloorPx(distance: number): number {
  return FULL_FROM_PX / clampDistance(distance);
}

/** The finest builds' threshold (px) at a detail distance, before any governor raises it. */
export function fineFloorPx(distance: number): number {
  return FINE_FROM_PX / clampDistance(distance);
}

/** The finest threshold of a template whose own (`Template.fineFromPx`, by its triangles) is `own`, scaled as `finePx`. */
export function fineFromFor(finePx: number, own = 0): number {
  return Math.max(finePx, (own * finePx) / FINE_FROM_PX);
}

/** The detail distance in force when the governor holds the full threshold at `nowPx` (the setting `distance`). */
export function effectiveDistance(distance: number, nowPx: number): number {
  const d = clampDistance(distance);
  return nowPx > 0 ? Math.min(d, (d * fullFloorPx(d)) / nowPx) : d;
}

/** Whether the distance in force is clearly below the setting (the UI says it was lowered to keep frames smooth). */
export function distanceLowered(distance: number, effective: number): boolean {
  return effective < clampDistance(distance) * 0.95;
}

/**
 * The full builds' threshold of the CPU placing for the next frame (`render/engine.ts`), from the frame time `ms`
 * (smoothed) and the vertices the figures came to last frame: raised at once while the figures are over the budget
 * (up to `FINE_PX_MAX`) or frames run late while they are a real share of it (up to `FULL_PX_MAX`: the full builds
 * still from 160 px), let down slowly while both have room. "Model detail" other than automatic: always `FULL_FROM_PX`.
 */
export function governFull(g: Governed, ms: number, drawn: number, detail: ModelDetail | string, floor = FULL_FROM_PX): Governed {
  if (detail !== 'auto') return { px: floor, forVertices: false };
  let { px, forVertices } = g;
  // The setting moved: start from its threshold (a raise for the vertices or late frames comes back by itself).
  if (px < floor) px = floor;
  const heavy = drawn > FIGURE_VERTEX_BUDGET * LATE_FIGURE_SHARE;
  if (drawn > FIGURE_VERTEX_BUDGET) {
    forVertices = true;
    px = Math.min(FINE_PX_MAX, px * 1.12 + 1);
  } else if (ms > 19 && heavy) {
    if (px < FULL_PX_MAX) px = Math.min(FULL_PX_MAX, px * 1.12 + 1);
  } else if ((ms < 17.6 || !heavy) && drawn < FIGURE_VERTEX_BUDGET * (forVertices ? 0.7 : 1)) px = Math.max(floor, px * 0.995);
  if (px <= floor) forVertices = false;
  return { px, forVertices };
}

/**
 * The finest builds' threshold for the next frame: raised at once while frames run late with the figures a real share
 * of the budget (a full-detail model is hundreds of thousands of triangles), let down slowly (about a tenth in two
 * seconds) while frames keep the display's rate or the figures are light, so a view that only just affords them does
 * not swing between both.
 */
export function governFine(px: number, ms: number, drawn: number, floor = FINE_FROM_PX): number {
  if (px < floor) px = floor;
  const heavy = drawn > FIGURE_VERTEX_BUDGET * LATE_FIGURE_SHARE;
  if (ms > 19 && heavy) return Math.min(FINE_PX_MAX, px * 1.08 + 1);
  if (ms < 17.6 || !heavy) return Math.max(floor, px * 0.999);
  return px;
}

/** How long frames must run late before the GPU tracks' full threshold is raised, ms: a hitch (a load, the page) is not. */
export const GPU_LATE_HOLD_MS = 400;

/**
 * The GPU tracks' full threshold for the next frame (they never draw a finest build, and their own triangle budget
 * already steps heavy models down): raised only while frames have run late for `GPU_LATE_HOLD_MS` (`lateFor`), up to
 * `FULL_PX_MAX`, let down slowly to the setting's `floor` once they keep the display's rate. Until 2026-12-12 any late
 * frame raised it, so in the app (its page has a late frame now and then) the detailed builds came only close up.
 */
export function governGpuFull(px: number, ms: number, lateFor: number, detail: ModelDetail | string, floor = FULL_FROM_PX): number {
  if (detail !== 'auto') return floor;
  if (px < floor) px = floor;
  if (ms > 19 && lateFor >= GPU_LATE_HOLD_MS) return Math.min(Math.max(floor, FULL_PX_MAX), px * 1.06 + 0.5);
  if (ms < 17.6) return Math.max(floor, px * 0.99);
  return px;
}
