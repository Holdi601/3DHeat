/**
 * Under ground: which rows lie below the level's surface. A tunnel under a hill is not at one height, so no band finds
 * it. Worked out off the frames, once for a data set on a level: first whether there is anything at all (from some of
 * the rows), then a flag a row when it is asked for; the heat takes the flags as it takes any filter's column.
 */

import type { Level } from '../render/level';
import type { ActiveFilter } from '../render/types';
import type { Dataset } from '../state/types';
import { surfaceAt, surfaceGridSteps, type HeightGrid } from '../data/groundFit';

/** The flags' name as a filter's column; no column read from a file starts with a NUL. */
export const UNDER_COLUMN = '\u0000under';
/** This far below the surface counts as under it, metres: deeper than a ditch or a data error. */
export const DEPTH_M = 2;
/** From this share of the rows (and this many) there is an under ground to show. */
const SHARE = 0.002;
const LEAST = 50;
const LOOKED_AT = 200_000;
/** Over a head: where the level is cut above the deepest-lying data's top. */
const HEAD_M = 2.2;

export interface Under {
  /** Share of the rows looked at. */
  share: number;
  /** The level is cut here: over the heads of nearly all of what lies under ground. */
  top: number;
  /** Whether a place lies under ground. */
  at: (x: number, y: number, z: number) => boolean;
  /** 1 for each row under ground; null until asked for (`underFlags`). */
  flags: Uint16Array | null;
}

/** The heat's filter: only the rows under ground. */
export const UNDER_FILTER: ActiveFilter = { column: UNDER_COLUMN, kind: 'categories', min: 0, max: 0, mask: Uint8Array.of(0, 1), key: 'under' };

const known = new WeakMap<Float32Array, { level: unknown; under: Under | null }>();

/** What was found for a data set; null: nothing lies under ground, or it has not been looked at. */
export function underOf(d: Pick<Dataset, 'py'> | null): Under | null {
  return (d && known.get(d.py)?.under) ?? null;
}

type Rows = Pick<Dataset, 'px' | 'py' | 'pz' | 'count' | 'bounds'>;

export function* underSteps(d: Rows, level: Level | null, unitsPerMetre: number, surface?: (x: number, z: number) => number): Generator<void, Under | null, void> {
  if (level?.kind !== 'model' || !d.count) return null;
  const have = known.get(d.py);
  if (have && have.level === level) return have.under;
  const b = d.bounds;
  let ground = surface ?? null;
  if (!ground) {
    const grid: HeightGrid | null = yield* surfaceGridSteps(level.vertices, level.indices, { minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ }, unitsPerMetre);
    if (!grid) return null;
    ground = (x, z) => surfaceAt(grid, x, z);
  }
  const depth = DEPTH_M * unitsPerMetre;
  const at = (x: number, y: number, z: number): boolean => y < ground(x, z) - depth;
  const step = Math.max(1, Math.floor(d.count / LOOKED_AT));
  const ys: number[] = [];
  let seen = 0;
  for (let i = 0; i < d.count; i += step) {
    if (at(d.px[i], d.py[i], d.pz[i])) ys.push(d.py[i]);
    if (++seen % 16_384 === 0) yield;
  }
  const share = ys.length / seen;
  let under: Under | null = null;
  if (share >= SHARE && ys.length >= Math.min(LEAST, seen * 0.05)) {
    ys.sort((a, c) => a - c);
    under = { share, top: ys[Math.floor((ys.length - 1) * 0.995)] + HEAD_M * unitsPerMetre, at, flags: null };
  }
  known.set(d.py, { level, under });
  return under;
}

/** The flag of every row, worked out the first time. */
export function* underFlags(d: Rows, u: Under): Generator<void, Uint16Array, void> {
  if (u.flags) return u.flags;
  const out = new Uint16Array(d.count);
  for (let i = 0; i < d.count; i++) {
    if (u.at(d.px[i], d.py[i], d.pz[i])) out[i] = 1;
    if ((i & 16_383) === 16_383) yield;
  }
  u.flags = out;
  return out;
}
