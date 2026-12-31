/**
 * Hit marks on a person who moves (`hitmarks.ts`): a mark is put onto the figure as built, and a person's arm or leg is
 * drawn elsewhere, by the built walk (`personRig.ts`) or by their game's own clips (`clipFigure.ts`). So each mark keeps
 * the triangle it lies on - found once, off the page's thread, where the figure is built (`markWorker.ts`): the page
 * holds no vertices of a game's model - and goes where that triangle goes: the same arithmetic as the figure's own
 * vertices, for the marks drawn only.
 */

import { bindToClips, JOINT_STEP, wayBack, type ModelSkeleton } from './clipFigure';
import { clipJoint } from './clipWords';
import { MESH_STRIDE, meshOf, type FigureMesh } from './instances';
import type { Template } from './kit';
import { regionOf, type Region } from '../vehicle/regions';
import { personArticulate } from './personRig';
import { SNAP_STRIDE } from './snap';

/** A person as drawn this frame. */
export type Limbs = WalkLimbs | ClipLimbs;

/** By the built walk: their gait, pose and stance words. */
export interface WalkLimbs {
  words: readonly [number, number, number];
}

/** By their game's clips: the instance's words (`clipWords`), `up[0]` counted from the start of `data`, their poses. */
export interface ClipLimbs {
  up: readonly number[];
  yaw: number;
  pitch: number;
  data: Uint16Array;
}

/** The triangles a vehicle's marks lie on (`LIMB_KEEP` numbers a mark, NaN first: none), as the built walk moves them and bound to the joints of the clips; null: that way they do not move. */
export interface LimbTriangles {
  walk: Float32Array | null;
  clips: Float32Array | null;
}

/** The lowest a point of each part of the upper body lies on somebody standing, metres. */
const STANDS: Partial<Record<Region, number>> = { head: 1.5, chest: 1.05, stomach: 0.85, left_arm: 1, right_arm: 1 };

/** The middle of each part on somebody standing: up and right, metres (forward: 0, within the body). */
const MIDDLE: Record<Region, readonly [number, number]> = { head: [1.66, 0], chest: [1.36, 0], stomach: [1.08, 0], left_arm: [1.2, -0.27], right_arm: [1.2, 0.27], left_leg: [0.55, -0.12], right_leg: [0.55, 0.12] };

/** Where a hit goes of which the data names the part alone: its middle; null for a name that is no part. */
export function partMiddle(region: string | null): [number, number, number] | null {
  const part = region ? regionOf(region) : null;
  return part ? [0, ...MIDDLE[part]] : null;
}

/**
 * How high a point at `y` on somebody hit in `region` lies on the figure as built, which stands: the data gives it on
 * one who may have crouched, their head where a chest is otherwise. The part is the game's own word.
 */
export function standingHeight(region: string | null, y: number): number {
  const part = region ? regionOf(region) : null;
  return part ? Math.max(y, STANDS[part] ?? y) : y;
}

/**
 * What is kept of a mark: its triangle's corners, their shares of its place, how far off the triangle it lies, and for
 * the clips how a direction on the figure as built is turned to where its nearest corner was bound (3x3, row-major).
 */
export const LIMB_KEEP = 3 * MESH_STRIDE + 4 + 9;

/** Figures' meshes as they stand in the model's file: no vertex moved to stand up, no face cut where the body bends. */
const plains = new WeakMap<Template, FigureMesh>();

function plainMesh(t: Template): FigureMesh {
  if (!t.rig) return meshOf(t);
  let m = plains.get(t);
  if (!m) plains.set(t, (m = meshOf({ ...t, rig: undefined })));
  return m;
}

/**
 * The triangle each mark lies on: the one of `t` as built nearest to it that looks its way. `snapped`: the marks on its
 * surface (`snapToFigure`); `skeleton`: the joints its game's clips move, where it has any.
 */
export function limbTriangles(t: Template, snapped: Float32Array, skeleton?: ModelSkeleton | null): LimbTriangles {
  const n = snapped.length / SNAP_STRIDE;
  const built = meshOf(t);
  // Where the marks were put, and where the clips' joints have its vertices.
  const plain = plainMesh(t);
  const walk = built.person ? new Float32Array(n * LIMB_KEEP).fill(NaN) : null;
  const clips = skeleton ? new Float32Array(n * LIMB_KEEP).fill(NaN) : null;
  const S = 3 * MESH_STRIDE;
  const same = built.count === plain.count;
  for (let k = 0; k < n; k++) {
    const p = snapped.subarray(k * SNAP_STRIDE, k * SNAP_STRIDE + 6);
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[3])) continue;
    const o = k * LIMB_KEEP;
    const at = clips || same ? nearestTriangle(plain.data, plain.count, p) : null;
    if (walk) {
      const w = same ? at : nearestTriangle(built.data, built.count, p);
      if (w) {
        walk.set(built.data.subarray(w.at, w.at + S), o);
        walk.set(w.share, o + S);
      }
    }
    if (clips && at) {
      clips.set(plain.data.subarray(at.at, at.at + S), o);
      clips.set(at.share, o + S);
      const c = o + nearestCorner(clips, o + S) * MESH_STRIDE;
      const way = wayBack(skeleton!, clips[c], clips[c + 1], clips[c + 2]);
      if (way) for (let i = 0; i < 9; i++) clips[o + S + 4 + i] = way[Math.floor(i / 3) * 4 + (i % 3)];
      if (!way || !bindToClips(skeleton!, clips, o, 3)) clips.fill(NaN, o, o + LIMB_KEEP);
    }
  }
  return { walk, clips };
}

/** The corner with the most share of the mark, their shares at `s`. */
function nearestCorner(w: Float32Array, s: number): number {
  let j = 0;
  for (let c = 1; c < 3; c++) if (w[s + c] > w[s + j]) j = c;
  return j;
}

/** The triangle nearest to a place (x y z, then the way its surface looks): its first corner in `D`, the corners' shares of the place, how far off it lies. */
function nearestTriangle(D: Float32Array, count: number, to: ArrayLike<number>): { at: number; share: [number, number, number, number] } | null {
  const [x, y, z, nx, ny, nz] = [to[0], to[1], to[2], to[3], to[4], to[5]];
  const S = MESH_STRIDE;
  let best = -1;
  let least = Infinity;
  let u = 0;
  let v = 0;
  let h = 0;
  for (let p = 0; p + 3 * S <= count * S; p += 3 * S) {
    const ax = D[p] - x, ay = D[p + 1] - y, az = D[p + 2] - z;
    const bx = D[p + S] - x, by = D[p + S + 1] - y, bz = D[p + S + 2] - z;
    const cx = D[p + 2 * S] - x, cy = D[p + 2 * S + 1] - y, cz = D[p + 2 * S + 2] - z;
    // Its box is farther than the nearest so far.
    const ox = Math.max(Math.min(ax, bx, cx), -Math.max(ax, bx, cx), 0);
    const oy = Math.max(Math.min(ay, by, cy), -Math.max(ay, by, cy), 0);
    const oz = Math.max(Math.min(az, bz, cz), -Math.max(az, bz, cz), 0);
    if (ox * ox + oy * oy + oz * oz >= least) continue;
    const ex = bx - ax, ey = by - ay, ez = bz - az;
    const fx = cx - ax, fy = cy - ay, fz = cz - az;
    const mx = ey * fz - ez * fy, my = ez * fx - ex * fz, mz = ex * fy - ey * fx;
    const mm = mx * mx + my * my + mz * mz;
    if (!(mm > 1e-18)) continue;
    // Where on the triangle's plane the point is, brought into the triangle.
    const ee = ex * ex + ey * ey + ez * ez, ff = fx * fx + fy * fy + fz * fz, ef = ex * fx + ey * fy + ez * fz;
    const ea = -(ax * ex + ay * ey + az * ez), fa = -(ax * fx + ay * fy + az * fz);
    let s = (ff * ea - ef * fa) / mm;
    let t = (ee * fa - ef * ea) / mm;
    if (s < 0 || t < 0 || s + t > 1) {
      // The nearest of its three edges.
      const s1 = Math.max(0, Math.min(1, ea / ee));
      const t2 = Math.max(0, Math.min(1, fa / ff));
      const w3 = Math.max(0, Math.min(1, (ee - ef - ea + fa) / (ee - 2 * ef + ff)));
      const far = (p: number, q: number) => (ax + ex * p + fx * q) ** 2 + (ay + ey * p + fy * q) ** 2 + (az + ez * p + fz * q) ** 2;
      const [d1, d2, d3] = [far(s1, 0), far(0, t2), far(1 - w3, w3)];
      if (d1 <= d2 && d1 <= d3) [s, t] = [s1, 0];
      else if (d2 <= d3) [s, t] = [0, t2];
      else [s, t] = [1 - w3, w3];
    }
    const qx = ax + ex * s + fx * t, qy = ay + ey * s + fy * t, qz = az + ez * s + fz * t;
    let d = qx * qx + qy * qy + qz * qz;
    // The arm beside the chest looks the other way.
    if (D[p + 7] * nx + D[p + 8] * ny + D[p + 9] * nz < 0) d = 4 * d + 1e-4;
    if (d >= least) continue;
    least = d;
    best = p;
    u = s;
    v = t;
    h = -(qx * nx + qy * ny + qz * nz);
  }
  return best < 0 ? null : { at: best, share: [1 - u - v, u, v, h] };
}

const A = [0, 0, 0];
const B = [0, 0, 0];
const C = [0, 0, 0];

// One person's joints as they are drawn now, each worked out once however many marks lie on it: a person's marks are
// drawn one after another, and how they are drawn (`ClipLimbs`) is made anew each frame.
let joints = new Float64Array(0);
let jointsAt = new Int32Array(0);
let jointsOf: ClipLimbs | null = null;
let stamp = 0;

/** Lets go of the poses last read (their match was unloaded). */
export function forgetJoints(): void {
  jointsOf = null;
}

function jointNow(l: ClipLimbs, n: number, j: number): number {
  if (l !== jointsOf || n > jointsAt.length) {
    jointsOf = l;
    stamp++;
    if (n > jointsAt.length) {
      joints = new Float64Array(n * 12);
      jointsAt = new Int32Array(n);
    }
  }
  if (jointsAt[j] !== stamp) {
    jointsAt[j] = stamp;
    clipJoint(l.data, n, j, l.up, l.yaw, l.pitch, joints, j * 12);
  }
  return j * 12;
}

function moved(w: Float32Array, p: number, l: Limbs, x: number, y: number, z: number, point: boolean, out: number[]): void {
  if (!('data' in l)) {
    personArticulate(w, p, x, y, z, l.words[0], l.words[1], l.words[2], point, 0, out);
    return;
  }
  // As `clipArticulate`, with the joints kept.
  out[0] = out[1] = out[2] = 0;
  const one = point ? 1 : 0;
  for (let c = 0; c < 4; c++) {
    const s = w[p + 16 + c];
    if (!(s > 0)) continue;
    const ids = w[p + (c < 2 ? 13 : 14)];
    const m = jointNow(l, w[p + 15], c % 2 ? Math.floor(ids / JOINT_STEP) : ids % JOINT_STEP);
    for (let r = 0; r < 3; r++) out[r] += s * (joints[m + r * 4] * x + joints[m + r * 4 + 1] * y + joints[m + r * 4 + 2] * z + one * joints[m + r * 4 + 3]);
  }
}

/** A direction turned as the vertex at `p` is, in place, a unit long; `back`: where its turn to the bound place is kept. */
function turned(w: Float32Array, p: number, back: number, l: Limbs, d: number[]): void {
  let x = d[0], y = d[1], z = d[2];
  if ('data' in l) {
    x = w[back] * d[0] + w[back + 1] * d[1] + w[back + 2] * d[2];
    y = w[back + 3] * d[0] + w[back + 4] * d[1] + w[back + 5] * d[2];
    z = w[back + 6] * d[0] + w[back + 7] * d[1] + w[back + 8] * d[2];
  }
  moved(w, p, l, x, y, z, false, d);
  const len = Math.hypot(d[0], d[1], d[2]) || 1;
  for (let m = 0; m < 3; m++) d[m] /= len;
}

/** The triangles that move as the person is drawn now; null: none are known that way. */
export function trianglesFor(t: LimbTriangles | null | undefined, l: Limbs): Float32Array | null {
  return (t && ('data' in l ? t.clips : t.walk)) || null;
}

/** Whether mark `i` of the triangles `w` has one. */
export function onLimb(w: Float32Array, i: number): boolean {
  return Number.isFinite(w[i * LIMB_KEEP]);
}

/**
 * Where a mark goes on the person as they stand now: `n` the way its surface looks and `d` the way of its shot (NaN:
 * not known), both turned in place, a unit long; `out` its place.
 */
export function moveWithLimb(w: Float32Array, i: number, l: Limbs, n: number[], d: number[], out: number[]): void {
  const o = i * LIMB_KEEP;
  const s = o + 3 * MESH_STRIDE;
  // Turned by the corner nearest to it.
  const p = o + nearestCorner(w, s) * MESH_STRIDE;
  turned(w, p, s + 4, l, n);
  if (Number.isFinite(d[0])) turned(w, p, s + 4, l, d);
  moved(w, o, l, w[o], w[o + 1], w[o + 2], true, A);
  moved(w, o + MESH_STRIDE, l, w[o + MESH_STRIDE], w[o + MESH_STRIDE + 1], w[o + MESH_STRIDE + 2], true, B);
  moved(w, o + 2 * MESH_STRIDE, l, w[o + 2 * MESH_STRIDE], w[o + 2 * MESH_STRIDE + 1], w[o + 2 * MESH_STRIDE + 2], true, C);
  for (let m = 0; m < 3; m++) out[m] = w[s] * A[m] + w[s + 1] * B[m] + w[s + 2] * C[m] + w[s + 3] * n[m];
}
