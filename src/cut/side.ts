/**
 * The two cuts from the side: the front of the map taken away, so one looks in as into a doll's house, and a box
 * around a room. Both are upright and go through every height; the height is the band's. World units.
 */

import type { SliceSettings } from '../state/store';

export interface SideCut {
  /** Away from the one looking, along the ground; length 1. */
  x: number;
  z: number;
  /** What lies nearer than this along it is taken away. */
  from: number;
  /** A slab: only so deep from there on. */
  deep?: number | null;
}

export interface BoxCut {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Anything cut away at all. */
export const anyCut = (s: Pick<SliceSettings, 'enabled' | 'side' | 'box'>): boolean => s.enabled || !!s.side || !!s.box;

/** The side cut through a place on the ground; `away` leads from the one looking. */
export function sideFacing(away: { x: number; z: number }, at: { x: number; z: number }): SideCut {
  const l = Math.hypot(away.x, away.z);
  const [x, z] = l > 1e-9 ? [away.x / l, away.z / l] : [0, -1];
  return { x, z, from: at.x * x + at.z * z };
}

/** The stretch of a ground rectangle along a side cut's direction. */
export function reachOf(s: SideCut, b: BoxCut): [number, number] {
  const x = [b.minX * s.x, b.maxX * s.x];
  const z = [b.minZ * s.z, b.maxZ * s.z];
  return [Math.min(...x) + Math.min(...z), Math.max(...x) + Math.max(...z)];
}

/** Pushed by so much, never off the map. */
export function pushed(s: SideCut, by: number, map: BoxCut): SideCut {
  const [lo, hi] = reachOf(s, map);
  return { ...s, from: Math.max(lo - (s.deep ?? 0), Math.min(hi, s.from + by)) };
}

/** Where the side cut's handle stands: on its line, beside what is looked at. */
export function handleOf(s: SideCut, beside: { x: number; z: number }): { x: number; z: number } {
  const off = s.from - (beside.x * s.x + beside.z * s.z);
  return { x: beside.x + s.x * off, z: beside.z + s.z * off };
}

/**
 * A pointer's way as a way along a direction: `a` is the handle on the screen, `b` where one unit further along lies.
 * Seen end-on the direction has no length on the screen; then up is away.
 */
export function alongScreen(dx: number, dy: number, a: readonly [number, number], b: readonly [number, number] | null, perPixel: number): number {
  const v = b ? [b[0] - a[0], b[1] - a[1]] : [0, 0];
  const l = v[0] * v[0] + v[1] * v[1];
  if (Math.sqrt(l) * perPixel < 0.15) return -dy * perPixel;
  return (dx * v[0] + dy * v[1]) / l;
}

/** A box from two corners, at least `least` wide each way. */
export function boxOf(a: { x: number; z: number }, b: { x: number; z: number }, least: number): BoxCut {
  const side = (u: number, v: number): [number, number] => {
    const [lo, hi] = [Math.min(u, v), Math.max(u, v)];
    const more = Math.max(0, least - (hi - lo)) / 2;
    return [lo - more, hi + more];
  };
  const [minX, maxX] = side(a.x, b.x);
  const [minZ, maxZ] = side(a.z, b.z);
  return { minX, maxX, minZ, maxZ };
}

export const movedBox = (b: BoxCut, dx: number, dz: number): BoxCut => ({ minX: b.minX + dx, maxX: b.maxX + dx, minZ: b.minZ + dz, maxZ: b.maxZ + dz });

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** From a session or a saved view; anything odd is no cut. */
export function sideFrom(v: unknown): SideCut | undefined {
  const s = v as Partial<SideCut> | null | undefined;
  if (!s || !finite(s.x) || !finite(s.z) || !finite(s.from)) return undefined;
  const l = Math.hypot(s.x, s.z);
  if (l < 1e-6) return undefined;
  return { x: s.x / l, z: s.z / l, from: s.from, ...(finite(s.deep) && s.deep > 0 ? { deep: s.deep } : {}) };
}

export function boxFrom(v: unknown): BoxCut | undefined {
  const b = v as Partial<BoxCut> | null | undefined;
  if (!b || !finite(b.minX) || !finite(b.maxX) || !finite(b.minZ) || !finite(b.maxZ) || b.maxX <= b.minX || b.maxZ <= b.minZ) return undefined;
  return { minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ };
}
