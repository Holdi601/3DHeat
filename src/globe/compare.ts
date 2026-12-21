/**
 * A country's shape somewhere else on the earth, at its true size: turned
 * round the earth's middle, never stretched as on a flat map. And the lines
 * of an area counted: parallels, meridians, a drawn border.
 */

import type { Mat3 } from './glCommon';
import { geodeticToEcef, WGS84, type Vec3d } from './geodesy';

const DEG = Math.PI / 180;

type M = number[];
const mul = (a: M, b: M): M => {
  const o = new Array<number>(9);
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) o[c * 3 + r] = a[r] * b[c * 3] + a[3 + r] * b[c * 3 + 1] + a[6 + r] * b[c * 3 + 2];
  return o;
};
const about = (axis: 0 | 1 | 2, a: number): M => {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return axis === 0 ? [1, 0, 0, 0, c, s, 0, -s, c] : axis === 1 ? [c, 0, -s, 0, 1, 0, s, 0, c] : [c, s, 0, -s, c, 0, 0, 0, 1];
};

/** The turn that takes one place (latitude, longitude) to another and its north to `heading` (radians, clockwise from north) there. */
export function turnTo(from: readonly [number, number], to: readonly [number, number], heading = 0): Mat3 {
  // Up is x, east y, north z at latitude and longitude 0.
  const home = mul(about(1, from[0] * DEG), about(2, -from[1] * DEG));
  const away = mul(about(2, to[1] * DEG), mul(about(1, -to[0] * DEG), about(0, -heading)));
  return mul(away, home) as unknown as Mat3;
}

/** Where the turned shape's point under a place came from: latitude, longitude. */
export function turnBack(m: Mat3, lat: number, lon: number): [number, number] {
  const c = Math.cos(lat * DEG);
  const v = [c * Math.cos(lon * DEG), c * Math.sin(lon * DEG), Math.sin(lat * DEG)];
  const x = m[0] * v[0] + m[1] * v[1] + m[2] * v[2];
  const y = m[3] * v[0] + m[4] * v[1] + m[5] * v[2];
  const z = m[6] * v[0] + m[7] * v[1] + m[8] * v[2];
  return [Math.asin(Math.max(-1, Math.min(1, z))) / DEG, Math.atan2(y, x) / DEG];
}

/** The lines round a counted area, as border segments (`ShapeMesh.lines`): parallels in tenths of a degree, so they stay round. */
export function areaLines(lat: [number, number] | null, lon: [number, number] | null, ring: number[] | null): Float32Array {
  const pts: Array<[number, number, number, number]> = [];
  const [west, east] = lon && lon[1] - lon[0] < 360 ? lon : [-180, 180];
  const south = lat ? lat[0] : -89.9;
  const north = lat ? lat[1] : 89.9;
  const run = (a: number, b: number, step: number, at: (x: number) => [number, number]) => {
    const n = Math.max(1, Math.ceil((b - a) / step));
    let p = at(a);
    for (let i = 1; i <= n; i++) {
      const q = at(a + ((b - a) * i) / n);
      pts.push([p[0], p[1], q[0], q[1]]);
      p = q;
    }
  };
  if (lat) for (const y of lat) if (Math.abs(y) < 90) run(west, east, 0.1, (x) => [y, x]);
  if (lon && lon[1] - lon[0] < 360) for (const x of lon) run(south, north, 0.5, (y) => [y, x]);
  if (ring) {
    for (let i = 0; i < ring.length; i += 2) {
      const j = (i + 2) % ring.length;
      if (ring.length === 2) break;
      const [x0, y0, x1, y1] = [ring[i], ring[i + 1], ring[j], ring[j + 1]];
      run(0, Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) || 1e-9, 0.1, (d) => {
        const k = d / (Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) || 1e-9);
        return [y0 + (y1 - y0) * k, x0 + (x1 - x0) * k];
      });
    }
  }
  const out = new Float32Array(pts.length * 12);
  const v: Vec3d = [0, 0, 0];
  pts.forEach((s, i) => {
    for (const e of [0, 1]) {
      geodeticToEcef(WGS84, s[e * 2], s[e * 2 + 1], 0, v);
      for (let c = 0; c < 3; c++) {
        const hi = Math.fround(v[c]);
        out[i * 12 + e * 6 + c] = hi;
        out[i * 12 + e * 6 + 3 + c] = v[c] - hi;
      }
    }
  });
  return out;
}
