/**
 * Hit marks on a person who moves (`hitmarks.ts`): a mark is put onto the figure as built, and a person's arm or leg is
 * drawn elsewhere (`personRig.ts`). So each mark takes the triangle it lies on, once, and goes where that
 * triangle goes: the same arithmetic as the figure's own vertices, for the marks drawn only.
 */

import { MESH_STRIDE, type FigureMesh } from './instances';
import { regionOf, type Region } from '../vehicle/regions';
import { personArticulate } from './personRig';

/** A person as drawn this frame: their mesh and the gait, pose and stance words. */
export interface Limbs {
  mesh: FigureMesh;
  words: readonly [number, number, number];
}

/** The lowest a point of each part of the upper body lies on somebody standing, metres. */
const STANDS: Partial<Record<Region, number>> = { head: 1.5, chest: 1.05, stomach: 0.85, left_arm: 1, right_arm: 1 };

/**
 * How high a point at `y` on somebody hit in `region` lies on the figure as built, which stands: the data gives it on
 * one who may have crouched, their head where a chest is otherwise. The part is the game's own word.
 */
export function standingHeight(region: string | null, y: number): number {
  const part = region ? regionOf(region) : null;
  return part ? Math.max(y, STANDS[part] ?? y) : y;
}

/** Marks a frame may look up the limbs of: each goes over the figure's triangles once. */
const FINDS = 4;
/** What is kept of a mark: its triangle's corners, their shares of its place, how far off the triangle it lies. */
const KEEP = 3 * MESH_STRIDE + 4;

export class LimbMarks {
  private readonly near: Float32Array;
  private readonly known: Uint8Array;
  private left = FINDS;
  private readonly a = [0, 0, 0];
  private readonly b = [0, 0, 0];
  private readonly c = [0, 0, 0];

  constructor(marks: number) {
    this.near = new Float32Array(marks * KEEP);
    this.known = new Uint8Array(marks);
  }

  /** A new frame. */
  frame(): void {
    this.left = FINDS;
  }

  /** The mark is put somewhere else (`retarget`). */
  forget(k: number): void {
    this.known[k] = 0;
  }

  /** Whether mark `k` has its limb: the triangle nearest to (`x`, `y`, `z`) that looks its way; false: another frame. */
  find(k: number, mesh: FigureMesh, x: number, y: number, z: number, nx: number, ny: number, nz: number): boolean {
    if (this.known[k]) return true;
    if (this.left <= 0) return false;
    this.left--;
    const D = mesh.data;
    const S = MESH_STRIDE;
    let best = -1;
    let least = Infinity;
    let u = 0;
    let v = 0;
    let h = 0;
    for (let p = 0; p + 3 * S <= mesh.count * S; p += 3 * S) {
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
    if (best < 0) return false;
    const o = k * KEEP;
    this.near.set(D.subarray(best, best + 3 * S), o);
    this.near.set([1 - u - v, u, v, h], o + 3 * S);
    this.known[k] = 1;
    return true;
  }

  /** Which way a direction at mark `k` goes on the person as they stand now, into `out`, a unit long. */
  turn(k: number, words: readonly [number, number, number], x: number, y: number, z: number, out: number[]): void {
    const o = k * KEEP;
    const w = this.near;
    // By the corner nearest to it.
    let j = 0;
    for (let i = 1; i < 3; i++) if (w[o + 3 * MESH_STRIDE + i] > w[o + 3 * MESH_STRIDE + j]) j = i;
    personArticulate(w, o + j * MESH_STRIDE, x, y, z, words[0], words[1], words[2], false, 0, out);
    const l = Math.hypot(out[0], out[1], out[2]) || 1;
    for (let m = 0; m < 3; m++) out[m] /= l;
  }

  /** Where mark `k` is on the person as they stand now, into `out`; (`nx`, `ny`, `nz`): its surface's way now. */
  place(k: number, words: readonly [number, number, number], nx: number, ny: number, nz: number, out: number[]): void {
    const o = k * KEEP;
    const w = this.near;
    const s = o + 3 * MESH_STRIDE;
    const [A, B, C] = words;
    [this.a, this.b, this.c].forEach((to, i) => {
      const p = o + i * MESH_STRIDE;
      personArticulate(w, p, w[p], w[p + 1], w[p + 2], A, B, C, true, 0, to);
    });
    const n = [nx, ny, nz];
    for (let m = 0; m < 3; m++) out[m] = w[s] * this.a[m] + w[s + 1] * this.b[m] + w[s + 2] * this.c[m] + w[s + 3] * n[m];
  }
}
