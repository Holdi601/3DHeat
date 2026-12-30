/**
 * Where a recording's points are on the earth, fast enough for every unit and
 * every trail point of a frame: earth-centred metres in double precision, and
 * which way the recording's own directions point there.
 *
 * The exact way (`GeoFrame.latLon`, then the ellipsoid) is a projection's
 * inverse and a handful of sines a point. Here the recording's plane is cut
 * into cells of a few kilometres; in each, the ground and the ellipsoid's
 * normal are a quadratic surface through nine exact points. Over two
 * kilometres a cubic remainder of the round earth is a twentieth of a
 * millimetre, so nothing is given up by it.
 */

import type { GeoFrame } from '../world/geoFrame';
import { geodeticToEcef, norm, WGS84, type Vec3d } from './geodesy';

/** Half a cell, metres. */
const HALF_M = 2000;
/** Six coefficients (1, u, v, uv, uu, vv) of three axes, for the ground and for the normal; then the three directions. */
const NORMAL = 18;
const DIRS = 36;
const SIZE = 45;
/** Cells kept: a flight across a theatre passes a few hundred. */
const MAX_CELLS = 20_000;

export class EarthPlace {
  private readonly half: number;
  private readonly cells = new Map<number, Float64Array>();
  private lastKey = NaN;
  private last: Float64Array = new Float64Array(SIZE);
  /** Height in metres of the recording's level zero, and metres a unit up. */
  private readonly h0: number;
  private readonly perUp: number;

  /** `units`: the recording's units in a metre (`unitsPerMetreOf`), for the cells' size only. */
  constructor(
    readonly frame: GeoFrame,
    units = 1,
  ) {
    this.half = HALF_M * units;
    this.h0 = frame.latLon(0, 0, 0)[2];
    this.perUp = frame.latLon(0, 1, 0)[2] - this.h0 || 1;
  }

  /** A point's height above the ellipsoid, metres. */
  height(y: number): number {
    return this.h0 + y * this.perUp;
  }

  /** The recording's own up coordinate for a height in metres. */
  up(h: number): number {
    return (h - this.h0) / this.perUp;
  }

  private cell(x: number, z: number): Float64Array {
    const w = this.half * 2;
    const i = Math.floor(x / w);
    const j = Math.floor(z / w);
    const key = i * 4_000_037 + j;
    if (key === this.lastKey) return this.last;
    let c = this.cells.get(key);
    if (!c) {
      if (this.cells.size >= MAX_CELLS) this.cells.clear();
      this.cells.set(key, (c = this.make((i + 0.5) * w, (j + 0.5) * w)));
    }
    this.lastKey = key;
    this.last = c;
    return c;
  }

  private make(cx: number, cz: number): Float64Array {
    const c = new Float64Array(SIZE);
    const s: Vec3d[] = [];
    const n: Vec3d[] = [];
    const y0 = this.up(0);
    for (let b = -1; b <= 1; b++) {
      for (let a = -1; a <= 1; a++) {
        const [lat, lon] = this.frame.latLon(cx + a * this.half, y0, cz + b * this.half);
        const p = geodeticToEcef(WGS84, lat, lon, 0);
        const phi = (lat * Math.PI) / 180;
        const lam = (lon * Math.PI) / 180;
        s.push(p);
        n.push([Math.cos(phi) * Math.cos(lam), Math.cos(phi) * Math.sin(lam), Math.sin(phi)]);
      }
    }
    for (const [of, at] of [
      [s, 0],
      [n, NORMAL],
    ] as const) {
      for (let k = 0; k < 3; k++) {
        const v = (a: number, b: number) => of[(b + 1) * 3 + a + 1][k];
        const o = at + k * 6;
        c[o] = v(0, 0);
        c[o + 1] = (v(1, 0) - v(-1, 0)) / 2;
        c[o + 2] = (v(0, 1) - v(0, -1)) / 2;
        c[o + 3] = (v(1, 1) - v(-1, 1) - v(1, -1) + v(-1, -1)) / 4;
        c[o + 4] = (v(1, 0) + v(-1, 0)) / 2 - v(0, 0);
        c[o + 5] = (v(0, 1) + v(0, -1)) / 2 - v(0, 0);
      }
    }
    // The recording's three directions here: up is the normal, the other two square to it, each the way the data goes.
    const up = norm([c[NORMAL], c[NORMAL + 6], c[NORMAL + 12]]);
    const along = (k: number): Vec3d => {
      const d: Vec3d = [c[k], c[6 + k], c[12 + k]];
      const u = d[0] * up[0] + d[1] * up[1] + d[2] * up[2];
      return norm([d[0] - up[0] * u, d[1] - up[1] * u, d[2] - up[2] * u]);
    };
    const ex = along(1);
    const ez0 = along(2);
    const skew = ex[0] * ez0[0] + ex[1] * ez0[1] + ex[2] * ez0[2];
    const ez = norm([ez0[0] - ex[0] * skew, ez0[1] - ex[1] * skew, ez0[2] - ex[2] * skew]);
    const way = Math.sign(this.perUp);
    c.set(ex, DIRS);
    c.set([up[0] * way, up[1] * way, up[2] * way], DIRS + 3);
    c.set(ez, DIRS + 6);
    return c;
  }

  /** A point of the recording as earth-centred metres, written to `out` at `at`. */
  ecef(x: number, y: number, z: number, out: Float64Array | number[], at = 0): void {
    const c = this.cell(x, z);
    const w = this.half * 2;
    const u = x / this.half - (Math.floor(x / w) * 2 + 1);
    const v = z / this.half - (Math.floor(z / w) * 2 + 1);
    const h = this.h0 + y * this.perUp;
    for (let k = 0; k < 3; k++) {
      const o = k * 6;
      const g = c[o] + c[o + 1] * u + c[o + 2] * v + c[o + 3] * u * v + c[o + 4] * u * u + c[o + 5] * v * v;
      const n = o + NORMAL;
      out[at + k] = g + h * (c[n] + c[n + 1] * u + c[n + 2] * v + c[n + 3] * u * v + c[n + 4] * u * u + c[n + 5] * v * v);
    }
  }

  /** The recording's x, y and z directions at a place, as earth-centred unit vectors: nine numbers. */
  directions(x: number, z: number): Float64Array {
    return this.cell(x, z).subarray(DIRS, DIRS + 9);
  }
}
