/**
 * The light and the laser of a weapon in a person's hands, while the recording says they are on (`WEAPON_LIGHT_COLUMNS`,
 * `WEAPON_LASER_COLUMNS`): a small see-through cone from the lamp and a thin line from the laser, where the game's own
 * attachment has them (`weaponFit.ts` `PartLight`). Each is a mesh of a few triangles bound to the joint that holds the
 * weapon, drawn with the person's own words, so it moves with the hands.
 *
 * How far they reach is not in a recording: they fade out in the air after `CONE_M` and `LINE_M`, and lay no light on
 * the level.
 */

import { rowReader } from '../data/packed';
import type { AttributeColumn } from '../state/types';
import { CLIP_KIND } from './clipFigure';
import { MESH_STRIDE, newMesh, type FigureMesh } from './instances';
import type { PartLight } from './weaponFit';

/** A weapon's light as the pack worker gives it: `at` is a 3x4 matrix by rows, from the light (x forward) to the figure as its joints bind it. */
export interface HeldLight extends PartLight {
  joint: number;
  /** The joints a pose of this figure has. */
  joints: number;
}

/** How far a lamp's cone is drawn, metres. */
export const CONE_M = 2.5;
/** How far a laser's line is drawn, metres. */
export const LINE_M = 10;
/** Half a laser's thickness, metres: some times a real one's, to be seen a room away. */
const LINE_R = 0.003;
/** Half the cone's angle, degrees, at least and at most: the game's own reach from 5 to 45. */
const CONE_DEG = [5, 22] as const;
const SIDES = 14;
/** An infrared laser, seen by night vision only: drawn pale, and fainter. */
const IR: readonly [number, number, number] = [0.72, 0.62, 0.9];

const made = new WeakMap<HeldLight, FigureMesh>();

/** What a light is drawn as, in the frame of the figure as bound. */
export function beamMesh(l: HeldLight): FigureMesh {
  let m = made.get(l);
  if (m) return m;
  const v: number[] = [];
  const lamp = l.kind === 'light';
  const c = l.kind === 'ir' ? IR : l.colour;
  const strong = l.kind === 'ir' ? 0.45 : 1;
  const slope = Math.tan((Math.min(CONE_DEG[1], Math.max(CONE_DEG[0], l.cone)) * Math.PI) / 180);
  // Along it: how far, how wide, how strong there.
  const rings: [number, number, number][] = lamp
    ? [
        [0, 0.012, 0.55],
        [0.25, 0.012 + 0.25 * slope, 0.22],
        [1, 0.012 + slope, 0.08],
        [CONE_M, 0.012 + CONE_M * slope, 0],
      ]
    : [
        [0, LINE_R, 0.95],
        [LINE_M * 0.4, LINE_R, 0.6],
        [LINE_M, LINE_R, 0],
      ];
  const n = lamp ? SIDES : 4;
  const put = (x: number, r: number, k: number, a: number): void => {
    const p = [x, r * Math.sin((k * 2 * Math.PI) / n), r * Math.cos((k * 2 * Math.PI) / n)];
    for (let i = 0; i < 3; i++) v.push(l.at[i * 4] * p[0] + l.at[i * 4 + 1] * p[1] + l.at[i * 4 + 2] * p[2] + l.at[i * 4 + 3]);
    v.push(c[0], c[1], c[2], a * strong, 0, 0, 0, 0, 0, CLIP_KIND, l.joint, 0, l.joints, 1, 0, 0, 0, 0, 0, 0, 0);
  };
  for (let s = 0; s + 1 < rings.length; s++) {
    const [x0, r0, a0] = rings[s];
    const [x1, r1, a1] = rings[s + 1];
    for (let k = 0; k < n; k++) {
      put(x0, r0, k, a0), put(x1, r1, k, a1), put(x1, r1, k + 1, a1);
      put(x0, r0, k, a0), put(x1, r1, k + 1, a1), put(x0, r0, k + 1, a0);
    }
  }
  m = newMesh(Float32Array.from(v), v.length / MESH_STRIDE);
  made.set(l, m);
  return m;
}

/** Whether a light is on: `light` and `laser` are the row's own words (a laser's 2: the infrared one alone). */
export function beamOn(l: Pick<PartLight, 'kind'>, light: number, laser: number): boolean {
  if (l.kind === 'light') return light > 0;
  return l.kind === 'ir' ? laser === 2 : laser === 1;
}

/** Per row the word of a lamp's or laser's column, 0 to 2; a row that does not say (an event's) as its person's row before. Null where none is ever on. */
export function beamWords(col: AttributeColumn | undefined, rows: number, whose: ArrayLike<number> | null, count: number): Uint8Array | null {
  if (!col) return null;
  const cell = rowReader(col);
  const said = col.kind === 'category' ? (col.categories ?? []).map((c) => (String(c).trim() === '' ? NaN : /^(true|yes|y|on)$/i.test(String(c).trim()) ? 1 : Number(c) || 0)) : null;
  const read = said ? (r: number) => said[cell(r)] ?? NaN : cell;
  const last = new Uint8Array(Math.max(1, count));
  const out = new Uint8Array(rows);
  let any = false;
  for (let i = 0; i < rows; i++) {
    const v = read(i);
    const p = whose ? whose[i] : 0;
    if (v >= 0) last[p] = Math.min(2, v);
    out[i] = last[p];
    any ||= out[i] > 0;
  }
  return any ? out : null;
}
