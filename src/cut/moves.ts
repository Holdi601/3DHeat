/**
 * The cut's moves: a storey up or down, a band dragged, thicker, thinner, everything, back. Each takes the cut as it
 * is and gives the settings to change, so the bar, the keys and the wheel all do the same.
 */

import type { SliceSettings } from '../state/store';
import { storeyAt, type Storey } from './storeys';

export interface Place {
  storeys: readonly Storey[];
  /** The world's heights: what the ruler spans. */
  minY: number;
  maxY: number;
  unitsPerMetre: number;
  /** There is something under the ground. */
  under?: boolean;
}

export interface Band {
  lo: number;
  hi: number;
}

/** The height band cut to; null with none (nothing cut, or a cut along another axis). */
export function bandOf(s: Pick<SliceSettings, 'enabled' | 'axis' | 'center' | 'thickness'> & { under?: boolean }): Band | null {
  return s.enabled && !s.under && s.axis === 'y' ? { lo: s.center - s.thickness / 2, hi: s.center + s.thickness / 2 } : null;
}

/** The ends of a storey's band: the lowest reaches down and the top one up past everything. */
export function storeyBand(p: Place, k: number): Band {
  const s = p.storeys[k];
  const m = p.unitsPerMetre;
  return { lo: k === 0 ? Math.min(p.minY, s.floor) - m : s.floor, hi: Number.isFinite(s.top) ? s.top : Math.max(p.maxY, s.floor + 3 * m) + m };
}

/** The settings of a band; `mapTop` where the map is cut lower than the data, under a storey's ceiling. */
export function toBand(b: Band, mapTop: number | null = null): Partial<SliceSettings> {
  return { enabled: true, under: undefined, axis: 'y', center: (b.lo + b.hi) / 2, thickness: Math.max(1e-6, b.hi - b.lo), mapTop };
}

/** From storey `a` to `b` (one storey: the same twice). */
export function toStoreys(p: Place, a: number, b = a): Partial<SliceSettings> {
  const lo = Math.max(0, Math.min(a, b));
  const hi = Math.min(p.storeys.length - 1, Math.max(a, b));
  return toBand({ lo: storeyBand(p, lo).lo, hi: storeyBand(p, hi).hi }, p.storeys[hi].mapTop);
}

const close = (a: number, b: number, p: Place) => Math.abs(a - b) < 0.05 * p.unitsPerMetre;

/** The storeys a band is, exactly; null for a free one. */
export function storeysOfBand(p: Place, b: Band | null): [number, number] | null {
  if (!b || !p.storeys.length) return null;
  let from = -1;
  let to = -1;
  for (let k = 0; k < p.storeys.length; k++) {
    const s = storeyBand(p, k);
    if (close(s.lo, b.lo, p)) from = k;
    if (close(s.hi, b.hi, p)) to = k;
  }
  return from >= 0 && to >= from ? [from, to] : null;
}

/** The storey a free band mostly lies in. */
export function mostlyIn(p: Place, b: Band): number {
  let best = storeyAt(p.storeys, (b.lo + b.hi) / 2);
  let most = 0;
  for (let k = 0; k < p.storeys.length; k++) {
    const s = storeyBand(p, k);
    const over = Math.min(b.hi, s.hi) - Math.max(b.lo, s.lo);
    if (over > most * 1.0001) {
      most = over;
      best = k;
    }
  }
  return best;
}

/** A free band's first thickness, metres, by how high the world is. */
export function firstThickness(p: Place): number {
  const span = (p.maxY - p.minY) / p.unitsPerMetre;
  for (const m of [2, 5, 10, 20, 50, 100, 200, 500, 1000]) if (span / m <= 14) return m;
  return 2000;
}

/** Only what lies under the ground. */
export const UNDER: Partial<SliceSettings> = { enabled: true, under: true, axis: 'y', mapTop: null };

export interface Step {
  patch: Partial<SliceSettings> | null;
  /** At the lowest already. */
  end?: boolean;
}

/**
 * One step: everything, the top storey, then a storey a step down to the lowest; one up from the top one is
 * everything again. A band over several keeps its thickness; a free one first goes to the storey it mostly lies in.
 * Without storeys the band moves by its own thickness.
 */
export function step(p: Place, s: SliceSettings, dir: 1 | -1): Step {
  const b = bandOf(s);
  if (p.storeys.length) {
    const top = p.storeys.length - 1;
    if (!b) return dir < 0 ? { patch: toStoreys(p, top) } : { patch: null };
    const at = storeysOfBand(p, b);
    if (!at) return { patch: toStoreys(p, mostlyIn(p, b)) };
    if (dir > 0) return at[1] >= top ? { patch: { enabled: false } } : { patch: toStoreys(p, at[0] + 1, at[1] + 1) };
    return at[0] <= 0 ? { patch: null, end: true } : { patch: toStoreys(p, at[0] - 1, at[1] - 1) };
  }
  if (!b) {
    if (dir > 0) return { patch: s.enabled ? { enabled: false } : null };
    // Open ground with something under it: that first, then the heights from the top.
    if (p.under && !(s.enabled && s.under)) return { patch: UNDER };
    const t = firstThickness(p) * p.unitsPerMetre;
    return { patch: toBand({ lo: p.maxY - t, hi: p.maxY }) };
  }
  const t = b.hi - b.lo;
  if (dir > 0) return b.lo + t >= p.maxY ? { patch: { enabled: false } } : { patch: toBand({ lo: b.lo + t, hi: b.hi + t }) };
  return b.lo <= p.minY ? { patch: null, end: true } : { patch: toBand({ lo: b.lo - t, hi: b.hi - t }) };
}

/** Thicker or thinner: a storey more or less where the band is storeys, else by a quarter. */
export function thicker(p: Place, s: SliceSettings, dir: 1 | -1): Partial<SliceSettings> | null {
  const b = bandOf(s);
  if (!b) return null;
  const at = storeysOfBand(p, b);
  if (at) {
    if (dir > 0) return at[1] < p.storeys.length - 1 ? toStoreys(p, at[0], at[1] + 1) : at[0] > 0 ? toStoreys(p, at[0] - 1, at[1]) : { enabled: false };
    return at[1] > at[0] ? toStoreys(p, at[0], at[1] - 1) : null;
  }
  const mid = (b.lo + b.hi) / 2;
  const t = Math.max(THINNEST_M * p.unitsPerMetre, (b.hi - b.lo) * (dir > 0 ? 1.25 : 0.8));
  return toBand({ lo: mid - t / 2, hi: mid + t / 2 });
}

/** The least a band is thick when dragged, metres. */
export const THINNEST_M = 0.5;

/** An edge or the whole band dragged by a height; the whole keeps its thickness, and it stays on the ruler. */
export function dragBand(p: Place, from: Band, part: 'lo' | 'hi' | 'all', by: number): Partial<SliceSettings> {
  const least = THINNEST_M * p.unitsPerMetre;
  if (part === 'lo') return toBand({ lo: Math.max(p.minY, Math.min(from.hi - least, from.lo + by)), hi: from.hi });
  if (part === 'hi') return toBand({ lo: from.lo, hi: Math.min(p.maxY, Math.max(from.lo + least, from.hi + by)) });
  const d = Math.max(p.minY - from.lo, Math.min(p.maxY - from.hi, by));
  return toBand({ lo: from.lo + d, hi: from.hi + d });
}

/** To a height: its storey, or a band of the first thickness around it. */
export function toHeight(p: Place, y: number): Partial<SliceSettings> {
  if (p.storeys.length) return toStoreys(p, storeyAt(p.storeys, y));
  const t = (firstThickness(p) * p.unitsPerMetre) / 2;
  return toBand({ lo: y - t, hi: y + t });
}
