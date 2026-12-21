/**
 * Open roofs: in the match replay an indoor level is drawn without what lies above the floor its people reach, so
 * the first look from above shows the rooms and the people in them instead of a flat roof. Following someone, the
 * cut comes down to the floor they are on. It rides on the slice the level shaders test already (`subjectCut.ts`):
 * nothing is rebuilt, the figures and the data are never cut, and a slice of the viewer's own takes precedence.
 */

import type { Dataset } from '../state/types';
import type { Level } from './level';

/** Above this many structure triangles a level is a place with rooms rather than a few boxes. */
const ROOMS_FROM_TRIANGLES = 300_000;
/** The widest play space taken for an indoor level, metres: over a landscape a level cut would open the hills. */
const INDOOR_SPAN_M = 700;
/** The share of the rows that lie at or under the top floor's; the rest are roofs climbed, drops, things thrown. */
const TOP_FLOOR_SHARE = 0.85;
/** Metres above the feet where the level is cut: over a standing person's head, under the ceiling. */
export const ROOF_ABOVE_FEET_M = 2;

interface Heights {
  /** The feet on the highest floor much used, data units. */
  top: number;
  /** The width of the space nearly all rows lie in, data units. */
  span: number;
}

const known = new WeakMap<Float32Array, Heights | null>();

/** The height at a share of a list of numbers. */
const at = (sorted: Float32Array, share: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];

/** Where a recording's people are, from at most fifty thousand of its rows; worked out once a table. */
export function heightsOf(d: Pick<Dataset, 'px' | 'py' | 'pz' | 'count'>): Heights | null {
  const have = known.get(d.py);
  if (have !== undefined) return have;
  const step = Math.max(1, Math.floor(d.count / 50_000));
  const take = (from: Float32Array) => {
    const out = new Float32Array(Math.ceil(d.count / step));
    let n = 0;
    for (let i = 0; i < d.count; i += step) if (Number.isFinite(from[i])) out[n++] = from[i];
    return out.subarray(0, n).sort();
  };
  const y = take(d.py);
  const [x, z] = [take(d.px), take(d.pz)];
  const wide = (v: Float32Array) => at(v, 0.98) - at(v, 0.02);
  const out = y.length && x.length && z.length ? { top: at(y, TOP_FLOOR_SHARE), span: Math.max(wide(x), wide(z)) } : null;
  known.set(d.py, out);
  return out;
}

/** Whether open roofs do anything for this level and recording: a level of rooms drawn see-through, reaching above its people. */
export function roofsCanOpen(level: Level | null, d: Dataset | null, unitsPerMetre: number): boolean {
  // A piece of the real earth or a streamed landscape is no building.
  if (!d || !d.count || level?.kind !== 'model' || level.placement || level.stream) return false;
  if ((level.structureTriangles ?? (level.structureIndices?.length ?? 0) / 3) <= ROOMS_FROM_TRIANGLES) return false;
  // Solid buildings in their own colours are looked at from outside, as a town.
  if (level.structureTexture === true && (level.structureOpacity ?? 0) >= 0.999) return false;
  const h = heightsOf(d);
  return !!h && h.span <= INDOOR_SPAN_M * unitsPerMetre && level.bounds.maxY > h.top + ROOF_ABOVE_FEET_M * unitsPerMetre;
}

/** Where the level is cut, world units: over the head of the one followed, else over the highest floor much used. */
export function roofCut(d: Dataset, unitsPerMetre: number, followedFeet: number | null): number | null {
  const feet = followedFeet ?? heightsOf(d)?.top ?? null;
  return feet === null || !Number.isFinite(feet) ? null : feet + ROOF_ABOVE_FEET_M * unitsPerMetre;
}

/** Lines (seven floats a vertex, two a line) that lie under a height: what is cut away takes the outlines drawn on it along. */
export function linesUnder(lines: { data: Float32Array; count: number }, y: number): { data: Float32Array; count: number } | null {
  const out = new Float32Array(lines.count * 7);
  let n = 0;
  for (let i = 0; i + 1 < lines.count; i += 2) {
    const o = i * 7;
    if (lines.data[o + 1] > y || lines.data[o + 8] > y) continue;
    out.set(lines.data.subarray(o, o + 14), n);
    n += 14;
  }
  return n ? { data: out.subarray(0, n), count: n / 7 } : null;
}
