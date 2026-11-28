/**
 * The armour a shell met: the first armour plate of the vehicle's damage
 * model (a local model pack's `dm:` parts, `figures/modelpack.ts`) along the
 * shell's way in, and its thickness along that way (line of sight, mm / cos).
 * Points and directions are the vehicle's figure frame (metres, x forward,
 * y up, z right), as the hit columns are. Plates that ride the main turret are
 * met in the turret's turned place.
 */

export interface ArmourPlate {
  name: string;
  part: string;
  mm?: number;
  /** The armour or material class (`RHA_tank`, `CHA_tank`, ...). */
  cls?: string;
  pos: Float32Array;
  idx: Uint16Array | Uint32Array;
}

export interface PlateHit {
  plate: string;
  mm: number;
  /** Cosine of the angle between the way in and the plate's normal (1 = square on). */
  cos: number;
  /** Line-of-sight thickness, mm. */
  los: number;
  /** Distance along the ray to the plate (m). */
  t: number;
}

type V3 = [number, number, number];

/** Möller-Trumbore: distance along the ray to the triangle, and its unit normal; null when it misses. */
function rayTri(o: V3, d: V3, p: Float32Array, a: number, b: number, c: number): { t: number; n: V3 } | null {
  const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
  const e1x = p[b * 3] - ax, e1y = p[b * 3 + 1] - ay, e1z = p[b * 3 + 2] - az;
  const e2x = p[c * 3] - ax, e2y = p[c * 3 + 1] - ay, e2z = p[c * 3 + 2] - az;
  const hx = d[1] * e2z - d[2] * e2y, hy = d[2] * e2x - d[0] * e2z, hz = d[0] * e2y - d[1] * e2x;
  const det = e1x * hx + e1y * hy + e1z * hz;
  if (Math.abs(det) < 1e-12) return null;
  const inv = 1 / det;
  const sx = o[0] - ax, sy = o[1] - ay, sz = o[2] - az;
  const u = (sx * hx + sy * hy + sz * hz) * inv;
  if (u < 0 || u > 1) return null;
  const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
  const v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
  if (v < 0 || u + v > 1) return null;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  if (t < 0) return null;
  const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
  const nl = Math.hypot(nx, ny, nz) || 1;
  return { t, n: [nx / nl, ny / nl, nz / nl] };
}

/** A point and a direction turned back about the vertical through `pivot` by `yaw` (radians, right positive). */
function unturn(o: V3, d: V3, yaw: number, pivot: V3): [V3, V3] {
  const c = Math.cos(-yaw), s = Math.sin(-yaw);
  const dx = o[0] - pivot[0], dz = o[2] - pivot[2];
  return [
    [pivot[0] + dx * c - dz * s, o[1], pivot[2] + dx * s + dz * c],
    [d[0] * c - d[2] * s, d[1], d[0] * s + d[2] * c],
  ];
}

/**
 * The first plate with a thickness the ray from `origin` along `dir` (unit) meets within `maxT` m. `turretYaw`
 * (radians, right positive) and `pivot` place the turret's plates; without them the turret is taken at rest.
 */
export function firstPlate(plates: readonly ArmourPlate[], origin: V3, dir: V3, maxT: number, turretYaw = 0, pivot: V3 | null = null): PlateHit | null {
  let best: PlateHit | null = null;
  for (const pl of plates) {
    if (!(pl.mm !== undefined && pl.mm > 0)) continue;
    let o = origin, d = dir;
    if ((pl.part === 'turret' || pl.part === 'gun') && pivot && turretYaw) [o, d] = unturn(origin, dir, turretYaw, pivot);
    const idx = pl.idx;
    for (let i = 0; i + 2 < idx.length; i += 3) {
      const h = rayTri(o, d, pl.pos, idx[i], idx[i + 1], idx[i + 2]);
      if (!h || h.t > maxT || (best && h.t >= best.t)) continue;
      const cos = Math.abs(h.n[0] * d[0] + h.n[1] * d[1] + h.n[2] * d[2]);
      best = { plate: pl.name, mm: pl.mm, cos, los: pl.mm / Math.max(cos, 0.05), t: h.t };
    }
  }
  return best;
}
