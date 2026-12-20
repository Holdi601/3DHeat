/**
 * A unit's own frame, for marks drawn on a unit: where its figure is, which
 * way it points (forward and up, with its pitch and roll) and how many times
 * true size it is drawn. A point on the unit is kept in this frame - so many
 * of the unit's lengths ahead, above and to the right of its middle - and put
 * back into the world at any other moment from the unit's pose then: the mark
 * moves and turns with the unit, playing forwards or backwards, scrubbing or
 * jumping, and stays on the figure when the figure is drawn bigger than true
 * size from far away.
 *
 * Pure arithmetic; the engine gives the frames (`Engine.unitFrame`).
 */

export type V3 = { x: number; y: number; z: number };

export interface UnitFrame {
  x: number;
  y: number;
  z: number;
  /** Forward and up, unit length. */
  f: [number, number, number];
  u: [number, number, number];
  /** How many times true size the figure is drawn (1 for true size). */
  scale: number;
}

export const emptyFrame = (): UnitFrame => ({ x: 0, y: 0, z: 0, f: [1, 0, 0], u: [0, 1, 0], scale: 1 });

/** Right = forward × up, made square to both (a frame read from data is near square, not exactly). */
function basis(fr: UnitFrame): { f: number[]; u: number[]; r: number[] } {
  const f = fr.f;
  let fl = Math.hypot(f[0], f[1], f[2]) || 1;
  const fx = f[0] / fl;
  const fy = f[1] / fl;
  const fz = f[2] / fl;
  // Up with its forward part taken out.
  const d = fr.u[0] * fx + fr.u[1] * fy + fr.u[2] * fz;
  let ux = fr.u[0] - d * fx;
  let uy = fr.u[1] - d * fy;
  let uz = fr.u[2] - d * fz;
  fl = Math.hypot(ux, uy, uz);
  if (fl < 1e-9) {
    ux = 0;
    uy = 1;
    uz = 0;
  } else {
    ux /= fl;
    uy /= fl;
    uz /= fl;
  }
  return { f: [fx, fy, fz], u: [ux, uy, uz], r: [fy * uz - fz * uy, fz * ux - fx * uz, fx * uy - fy * ux] };
}

/** A world point in the unit's frame: [ahead, above, right], in true-size lengths. */
export function toLocal(fr: UnitFrame, p: V3): [number, number, number] {
  const { f, u, r } = basis(fr);
  const s = fr.scale > 0 ? fr.scale : 1;
  const dx = p.x - fr.x;
  const dy = p.y - fr.y;
  const dz = p.z - fr.z;
  return [(dx * f[0] + dy * f[1] + dz * f[2]) / s, (dx * u[0] + dy * u[1] + dz * u[2]) / s, (dx * r[0] + dy * r[1] + dz * r[2]) / s];
}

/** A point of the unit's frame back in the world, by the unit's pose now. */
export function toWorld(fr: UnitFrame, a: number, b: number, c: number, out: V3 = { x: 0, y: 0, z: 0 }): V3 {
  const { f, u, r } = basis(fr);
  const s = fr.scale > 0 ? fr.scale : 1;
  out.x = fr.x + (a * f[0] + b * u[0] + c * r[0]) * s;
  out.y = fr.y + (a * f[1] + b * u[1] + c * r[1]) * s;
  out.z = fr.z + (a * f[2] + b * u[2] + c * r[2]) * s;
  return out;
}

/** Many points (flat [a,b,c, a,b,c, ...]) back in the world. */
export function allToWorld(fr: UnitFrame, rel: readonly number[]): V3[] {
  const out: V3[] = [];
  for (let i = 0; i + 2 < rel.length; i += 3) out.push(toWorld(fr, rel[i], rel[i + 1], rel[i + 2]));
  return out;
}

/** Vector (x, y, z) turned by quaternion q = [x, y, z, w] into `out`. */
export function rotateByQuat(q: ArrayLike<number>, x: number, y: number, z: number, out: number[]): void {
  const qx = q[0];
  const qy = q[1];
  const qz = q[2];
  const qw = q[3];
  // t = 2 q.xyz × v; v' = v + w t + q.xyz × t
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  out[0] = x + qw * tx + (qy * tz - qz * ty);
  out[1] = y + qw * ty + (qz * tx - qx * tz);
  out[2] = z + qw * tz + (qx * ty - qy * tx);
}
