/**
 * How much of the graphics card the figures' atlases may take, and how it is shared out (`figureSkins.ts`).
 *
 * In the app only the card limits them: what the system gives this program, less what the rest of it holds there now
 * (levels, heat, the figures' shapes, the page itself) and a reserve, worked out again with every reading of the machine
 * (`liveBudget.ts`, every few seconds). In a browser, which says nothing of the card, a fixed cap stays.
 *
 * Where not every model fits at its full size, all have at least the smallest one; then, the largest on screen first,
 * each gets the size its length on screen needs, then its full size. No model drawn is ever left without.
 */

import type { HostMemory } from '../data/hostMemory';
import { gpuReading, type Held } from '../data/memory';
import { bc7Bytes } from '../figures/bc7';
import { SKIN_LEVELS, surfaceSize, type SkinRef } from '../figures/skinLayout';

/** A browser's cap for all renderers' figure atlases together, bytes; the app's too until its first reading of the card. */
export const FIGURE_SKIN_BUDGET = 256 * 1024 * 1024;

/** The smallest an atlas is drawn at: its fourth level, an eighth of its sides (256 px of 2048), 1/64 of its bytes. */
export const LAST_STEP = 3;

/** Whether an atlas can be compressed: blocks are 4 x 4, at every size it may be drawn at. */
export function packable(ref: Pick<SkinRef, 'w' | 'h' | 'surface'>): boolean {
  const s = surfaceSize(ref.w, ref.h);
  const whole = (n: number) => n % (4 << LAST_STEP) === 0;
  return whole(ref.w) && whole(ref.h) && (!ref.surface || (whole(s.w) && whole(s.h)));
}

/** GPU bytes of an atlas (with its surface atlas) from level `step` down. */
export function skinStepBytes(ref: Pick<SkinRef, 'w' | 'h' | 'surface'>, packed: boolean, step = 0): number {
  const of = (w: number, h: number) => {
    let n = 0;
    for (let l = step; l < SKIN_LEVELS; l++) {
      const [lw, lh] = [Math.max(1, w >> l), Math.max(1, h >> l)];
      n += packed ? bc7Bytes(lw, lh) : lw * lh * 4;
    }
    return n;
  };
  const s = surfaceSize(ref.w, ref.h);
  return of(ref.w, ref.h) + (ref.surface ? of(s.w, s.h) : 0);
}

/**
 * The atlases' room on the card in the app, bytes; `atlases`: what they held when `host` was read. Null: the card was
 * not read. Never under 0: a card that others fill leaves none, and every model is drawn at the smallest size.
 */
export function appSkinRoom(host: HostMemory | null, held: Held, atlases: number): number | null {
  const g = host && gpuReading(host, held);
  if (!g) return null;
  // Everything else of ours there: as the system counts it, else as this viewer does.
  const rest = Math.max(0, Math.max(g.own ?? 0, held.gpuRows + held.gpuOther) - atlases);
  return Math.max(0, g.forUs - g.headroom - rest);
}

/** An atlas asking for room. */
export interface SkinAsker {
  key: string;
  /** Its bytes at each step, the full size first. */
  bytes: readonly number[];
  /** Its longer side at full size, px. */
  side: number;
  /** The longest it is on screen, px; 0: not known (placed by the graphics card). */
  px: number;
  /** The step it is drawn at; null: not on the card yet. */
  now: number | null;
}

/** Atlas pixels a figure needs for each of its own on screen: an atlas holds all its sides beside each other. */
const TEXELS_A_PX = 4;
/** One that is there at a finer size keeps it against one this much larger on screen: two of a size do not take turns. */
const HOLD = 1.5;

/** The step whose size is enough for a figure `px` long on screen. */
export function stepFor(side: number, px: number): number {
  let s = LAST_STEP;
  while (s > 0 && side >> s < px * TEXELS_A_PX) s--;
  return s;
}

/** The step each atlas is to be drawn at within `room` bytes. */
export function shareSkins(asking: readonly SkinAsker[], room: number): Map<string, number> {
  const out = new Map<string, number>();
  let used = 0;
  let drawn = 0;
  for (const a of asking) {
    out.set(a.key, LAST_STEP);
    used += a.bytes[LAST_STEP];
    drawn += a.bytes[a.now ?? LAST_STEP];
  }
  // A little is left over before anything grows, and what fits now is not shrunk for it: a room that moves by a few
  // megabytes between two readings changes nothing.
  const limit = drawn > room ? room * 0.95 : Math.max(room * 0.9, drawn);
  const order = [...asking].sort((a, b) => weight(b) - weight(a) || (a.key < b.key ? -1 : 1));
  for (const goal of [(a: SkinAsker) => stepFor(a.side, a.px), () => 0])
    for (const a of order) {
      const at = out.get(a.key)!;
      for (let s = goal(a); s < at; s++) {
        const more = a.bytes[s] - a.bytes[at];
        if (used + more > limit) continue;
        used += more;
        out.set(a.key, s);
        break;
      }
    }
  return out;
}

const weight = (a: SkinAsker) => a.px * (a.now !== null && a.now < LAST_STEP ? HOLD : 1);
