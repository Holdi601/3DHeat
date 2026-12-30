/**
 * Open roofs: in the match replay an indoor level is drawn without what lies above the floor its people reach, so
 * the first look from above shows the rooms and the people in them instead of a flat roof. Following someone, the
 * cut comes down to the floor they are on. It rides on the slice the level shaders test already (`subjectCut.ts`):
 * nothing is rebuilt, the figures and the data are never cut, and a slice of the viewer's own takes precedence.
 */

import type { Dataset } from '../state/types';
import { placedStructureTriangles, type Level } from './level';
import type { LevelDraw } from './types';
import { planLanes } from './planLook';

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
  /** Where nine rows in ten lie each way: the building, more or less, without the spawns outside. */
  at: { minX: number; minZ: number; maxX: number; maxZ: number };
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
  const out =
    y.length && x.length && z.length
      ? { top: at(y, TOP_FLOOR_SHARE), span: Math.max(wide(x), wide(z)), at: { minX: at(x, 0.05), minZ: at(z, 0.05), maxX: at(x, 0.95), maxZ: at(z, 0.95) } }
      : null;
  known.set(d.py, out);
  return out;
}

/** Whether open roofs do anything for this level and recording: a level of rooms drawn see-through, reaching above its people. */
export function roofsCanOpen(level: Level | null, d: Dataset | null, unitsPerMetre: number): boolean {
  // A piece of the real earth or a streamed landscape is no building.
  if (!d || !d.count || level?.kind !== 'model' || level.placement || level.stream) return false;
  // Placed structures count with the baked ones: a level whose structures are cells with detail steps has rooms too.
  if ((level.structureTriangles ?? (level.structureIndices?.length ?? 0) / 3) + placedStructureTriangles(level.plants) <= ROOMS_FROM_TRIANGLES) return false;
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

/** The eye is in the rooms from this far over the cut down (metres), and out of them again this far over it. */
const IN_BELOW_M = 0.5;
const OUT_ABOVE_M = 1;

/**
 * Whether the eye is among the people rather than over them: open roofs and see-through walls are for looking in from
 * above. From inside a room the open roof is a black sky over walls cut off at the head, and a dozen see-through walls
 * behind one another are fog, in which a hole in the nearest cannot be told. `was`: the answer the frame before.
 */
export function amongPeople(was: boolean, eyeY: number, cut: number | null, unitsPerMetre: number): boolean {
  return cut !== null && eyeY < cut + (was ? OUT_ABOVE_M : IN_BELOW_M) * unitsPerMetre;
}

/** Beside someone at their height: this near and this far over their feet (metres), and a little more to leave again. */
const BESIDE_M = 5;
const OVER_FEET_M = 3;
const LEAVE = 1.4;

/**
 * Whether the eye is beside one of the people wherever they are, on a roof too: what they stand on is there and solid
 * then. (The open roof is cut over the top floor much used, so someone over it stood on nothing, under a black sky.)
 */
export function besideSomeone(was: boolean, eye: ArrayLike<number>, people: readonly { x: number; y: number; z: number }[], unitsPerMetre: number): boolean {
  const k = unitsPerMetre * (was ? LEAVE : 1);
  return people.some((p) => {
    const over = eye[1] - p.y;
    return over > -k && over < OVER_FEET_M * k && Math.hypot(eye[0] - p.x, eye[2] - p.z) < BESIDE_M * k;
  });
}

/** The eye looks down on the open level from this far over the cut (metres); under it a followed one's camera is among walls. */
const ABOVE_M = 1.5;

/** Whether the eye is over the open level, to draw it as a plan (`planLook.ts`). `was`: the answer the frame before. */
export function overPlan(was: boolean, eyeY: number, cut: number | null, unitsPerMetre: number): boolean {
  return cut !== null && eyeY > cut + ABOVE_M * unitsPerMetre * (was ? 0.6 : 1);
}

/** The lanes (`cut/draw.ts`) of an open level drawn as a plan, over the recording's building. */
export function planOf(cut: Float32Array, d: Dataset, unitsPerMetre: number): Float32Array {
  const h = heightsOf(d);
  return h ? planLanes(cut, h.at, unitsPerMetre) : cut;
}

/** The see-through look an indoor level opens with (`ui/replay/buildings.ts`): changed by the viewer, it is theirs. */
const SHELL_AT_MOST = 0.25;

/** The level as it is drawn from inside its rooms, and as a plan: its walls solid, in the ground's own grey, without edges over them. */
export function fromInside(draw: LevelDraw): LevelDraw {
  const s = draw.structure;
  if (s.textured || !s.showFaces || s.faceOpacity > SHELL_AT_MOST) return draw;
  return { ...draw, structure: { ...s, textured: true, faceOpacity: 1, showWire: false } };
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
