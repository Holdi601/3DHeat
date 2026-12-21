/**
 * A span of time picked on the time bar: the heat is of what lies between its
 * two ends, wherever the playhead stands. It is the time window of `fixed`
 * with two ends of its own, so everything that counts by the window counts it.
 */

import type { TimelineSettings } from './store';

export type TimeSpan = [number, number];

/** The shortest span, of the length of the bar. */
export const SPAN_LEAST = 0.01;

type Tl = Pick<TimelineSettings, 'mode' | 'window' | 'windowSeconds' | 'span' | 'playing'>;

/** The span in force; null when the time is shown another way. */
export function spanOf(tl: Pick<TimelineSettings, 'mode' | 'window' | 'span'>): TimeSpan | null {
  return tl.mode === 'play' && tl.window === 'fixed' && tl.span ? tl.span : null;
}

/**
 * Where the window of `fixed` ends and how long it is: the span, or the last seconds before the playhead.
 * Played, the span builds up from its start to where the time is.
 */
export function fixedWindow(tl: Tl, playhead: number): { end: number; seconds: number } {
  const s = spanOf(tl);
  if (s && tl.playing && playhead >= s[0] && playhead < s[1]) return { end: playhead, seconds: playhead - s[0] };
  return s ? { end: s[1], seconds: s[1] - s[0] } : { end: playhead, seconds: tl.windowSeconds };
}

/** A span from two points of the bar in any order, inside its length and never shorter than the least. */
export function spanBetween(a: number, b: number, range: readonly number[]): TimeSpan {
  const least = (range[1] - range[0]) * SPAN_LEAST;
  let lo = Math.max(range[0], Math.min(a, b));
  let hi = Math.min(range[1], Math.max(a, b));
  if (hi - lo < least) {
    hi = Math.min(range[1], lo + least);
    lo = Math.max(range[0], hi - least);
  }
  return [lo, hi];
}

/** The span a click on "Span" sets: a quarter of the length round the playhead. */
export function spanRound(playhead: number, range: readonly number[]): TimeSpan {
  const len = (range[1] - range[0]) / 4;
  const lo = Math.max(range[0], Math.min(range[1] - len, playhead - len / 2));
  return [lo, lo + len];
}

/** A span as it came from elsewhere (a session, a saved view), or null. */
export function spanFrom(v: unknown): TimeSpan | null {
  return Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number' && Number.isFinite(x)) && v[0] < v[1] ? [v[0], v[1]] : null;
}
