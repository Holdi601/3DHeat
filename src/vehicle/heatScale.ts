/**
 * The heat that fills the colour ramp on a vehicle's surface (docs/vehicle-hits.md, "Heat on the surface").
 *
 * A high percentile of the heated corners alone goes by how finely the surface is cut: a hundred hits on one small,
 * finely cut part took it for themselves, and every other hit was too faint to see. So the percentile by area - what
 * the eye sees - sets how far it may go: a place at that value still has a fifth of the ramp.
 */

/** The ramp's full end over the percentile by area, at most. */
const ROOM = 5;
/** Heated corners looked at, at most (a sort of them all held a frame for 30 ms). */
const LOOKED = 16_384;

/** `heat(i)` of `count` corners (0 or less: cold), each standing for `area(i)`; 0 where all are cold. */
export function fullHeat(count: number, heat: (i: number) => number, area: (i: number) => number, percentile = 0.97): number {
  let n = 0;
  for (let i = 0; i < count; i++) if (heat(i) > 1e-6) n++;
  if (!n) return 0;
  const every = Math.ceil(n / LOOKED);
  const vals = new Float64Array(Math.ceil(n / every)), areas = new Float64Array(vals.length);
  let k = 0, m = 0, total = 0;
  for (let i = 0; i < count; i++) {
    const h = heat(i);
    if (!(h > 1e-6) || k++ % every) continue;
    vals[m] = h;
    total += areas[m++] = area(i);
  }
  const order = Uint32Array.from(vals, (_, i) => i).sort((a, b) => vals[a] - vals[b]);
  const byCorner = vals[order[Math.min(m - 1, Math.floor(m * percentile))]];
  if (!(total > 0)) return byCorner;
  let i = 0;
  for (let sum = areas[order[0]]; i < m - 1 && sum < total * percentile; sum += areas[order[i]]) i++;
  const byArea = vals[order[i]];
  return Math.min(Math.max(byCorner, byArea), ROOM * byArea);
}

/** The area of the triangle at `pos` offsets `a`, `b`, `c`. */
export function triangleArea(pos: ArrayLike<number>, a: number, b: number, c: number): number {
  const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
  const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
}
