/** The two-handled slider's sums (`RangeSlider.tsx`), apart from the page so they can be tested. */
import type { Range } from '../../vehicle/mass/analyze';

/** Kilometres where the games show them: ships and aircraft, or hits from farther than a tank fires; else metres. */
export function inKilometres(cls: string, farthest: number): boolean {
  if (farthest > 6000) return true;
  if (/tank|spg|spaa/i.test(cls)) return false;
  return /ship|boat|destroyer|cruiser|carrier|submarine|frigate|corvette|aircraft|plane|fighter|bomber|attacker|heli/i.test(cls);
}

export type Grip = 'lo' | 'hi' | 'window';

/** The two ends shown: the filter's, or the data's where the filter leaves one open. */
export function endsOf(value: Range | undefined | null, lo: number, hi: number): [number, number] {
  const a = value?.[0] ?? lo, b = value?.[1] ?? hi;
  return [Math.min(Math.max(a, lo), hi), Math.max(Math.min(b, hi), lo)];
}

/** A step that gives about two hundred places over the span: 1, 2 or 5 times a power of ten. */
export function stepOf(lo: number, hi: number): number {
  const raw = (hi - lo) / 200;
  if (!(raw > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

/**
 * The ends as a filter: an end at the data's own end is open (null), so a match loaded later is not cut off; both
 * open is no filter. Ends given the wrong way round are swapped.
 */
export function rangeFrom(a: number, b: number, lo: number, hi: number): Range | null {
  if (a > b) [a, b] = [b, a];
  const x = a <= lo ? null : a, y = b >= hi ? null : b;
  return x === null && y === null ? null : [x, y];
}

/** The ends after a grip moved by `delta` from where it was taken (`from`): one end up to the other, or both, keeping their distance. */
export function moveGrip(grip: Grip, from: readonly [number, number], delta: number, lo: number, hi: number, step: number): [number, number] {
  const round = (v: number) => (v <= lo ? lo : v >= hi ? hi : Math.min(hi, Math.max(lo, Math.round(v / step) * step)));
  if (grip === 'lo') return [Math.min(round(from[0] + delta), from[1]), from[1]];
  if (grip === 'hi') return [from[0], Math.max(round(from[1] + delta), from[0])];
  const w = from[1] - from[0];
  const a = Math.min(hi - w, Math.max(lo, round(from[0] + delta)));
  return [a, a + w];
}
