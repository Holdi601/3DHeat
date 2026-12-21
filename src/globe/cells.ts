/**
 * The grid the World map's columns stand on: every cell the same area on the
 * ground, fixed to the earth, each cell made of exactly four cells of the next
 * finer size.
 *
 * It is HEALPix (Górski et al. 2005) laid on the ellipsoid through the
 * authalic latitude, so "equal area" holds on the real shape of the earth, not
 * only on a ball. Equal areas make columns honest: a tall column means more
 * there, never a larger cell. Whole cells nest, so going one size coarser adds
 * four columns into one and the total never changes (`src/globe/columnsGl.ts`
 * turns that into a smooth split when the zoom picks another size).
 *
 * Order k has 12 * 4^k cells: 6 is about 100 km across, 9 about 13 km, 13
 * about 800 m, 20 about 6 m. Keys are whole numbers below 2^53 at every order
 * used here.
 */

import { WGS84, type Ellipsoid } from './geodesy';

/** The finest order: cells of about a metre and a half. */
export const MAX_ORDER = 22;

const RAD = Math.PI / 180;
const HALF_PI = Math.PI / 2;

const E2 = 1 - (WGS84.b * WGS84.b) / (WGS84.a * WGS84.a);
const E = Math.sqrt(E2);
const qOf = (s: number) => (1 - E2) * (s / (1 - E2 * s * s) + Math.log((1 + E * s) / (1 - E * s)) / (2 * E));
const QP = qOf(1);

/** Sine of the authalic latitude: the share of the area between the equator and a parallel. */
export const areaSine = (lat: number) => qOf(Math.sin(lat * RAD)) / QP;

const A2 = E2 / 3 + (31 * E2 * E2) / 180 + (517 * E2 ** 3) / 5040;
const A4 = (23 * E2 * E2) / 360 + (251 * E2 ** 3) / 3780;
const A6 = (761 * E2 ** 3) / 45360;

/** The latitude (degrees) of an authalic sine. */
export function latOfAreaSine(z: number): number {
  const b = Math.asin(Math.max(-1, Math.min(1, z)));
  return (b + A2 * Math.sin(2 * b) + A4 * Math.sin(4 * b) + A6 * Math.sin(6 * b)) / RAD;
}

/** The whole surface of the ellipsoid, square metres. */
export const EARTH_AREA = 2 * Math.PI * WGS84.a * WGS84.a * QP;

/** One cell's area at an order, square metres. */
export const cellArea = (order: number) => EARTH_AREA / (12 * 4 ** order);
/** A cell's size: the side of a square of its area, metres. */
export const cellSize = (order: number) => Math.sqrt(cellArea(order));

/** The order whose cells come closest to a size in metres (on a scale of factors, not metres). */
export const orderFor = (metres: number) => Math.max(0, Math.min(MAX_ORDER, Math.round(Math.log2(cellSize(0) / Math.max(1e-3, metres)))));

/** Spreads the low 15 bits of v: bit i to bit 2i. */
function spread15(v: number): number {
  v &= 0x7fff;
  v = (v | (v << 8)) & 0x00ff00ff;
  v = (v | (v << 4)) & 0x0f0f0f0f;
  v = (v | (v << 2)) & 0x33333333;
  return (v | (v << 1)) & 0x55555555;
}
function gather15(v: number): number {
  v &= 0x55555555;
  v = (v | (v >>> 1)) & 0x33333333;
  v = (v | (v >>> 2)) & 0x0f0f0f0f;
  v = (v | (v >>> 4)) & 0x00ff00ff;
  return (v | (v >>> 8)) & 0x7fff;
}
const TWO30 = 2 ** 30;

/** The cell a place lies in. */
export function cellOf(order: number, lat: number, lon: number): number {
  const n = 2 ** order;
  const z = areaSine(lat);
  const za = Math.abs(z);
  let tt = (lon / 90) % 4;
  if (tt < 0) tt += 4;
  if (tt >= 4) tt = 0;
  let face: number;
  let ix: number;
  let iy: number;
  if (za <= 2 / 3) {
    const t1 = n * (0.5 + tt);
    const t2 = n * z * 0.75;
    const jp = Math.floor(t1 - t2);
    const jm = Math.floor(t1 + t2);
    const fp = Math.floor(jp / n);
    const fm = Math.floor(jm / n);
    face = fp === fm ? (fp & 3) + 4 : fp < fm ? fp & 3 : (fm & 3) + 8;
    ix = jm - fm * n;
    iy = n - (jp - fp * n) - 1;
  } else {
    const nt = Math.min(3, Math.floor(tt));
    const tp = tt - nt;
    const tmp = n * Math.sqrt(3 * (1 - za));
    const jp = Math.min(n - 1, Math.floor(tp * tmp));
    const jm = Math.min(n - 1, Math.floor((1 - tp) * tmp));
    if (z >= 0) {
      face = nt;
      ix = n - jm - 1;
      iy = n - jp - 1;
    } else {
      face = nt + 8;
      ix = jp;
      iy = jm;
    }
  }
  const lo = spread15(ix) + 2 * spread15(iy);
  const hi = order > 15 ? spread15(ix >>> 15) + 2 * spread15(iy >>> 15) : 0;
  return face * 4 ** order + hi * TWO30 + lo;
}

const JR = [2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4];
const JP = [1, 3, 5, 7, 0, 2, 4, 6, 1, 3, 5, 7];

/** A cell's middle: latitude and longitude, degrees (longitude -180 to 180). */
export function cellCentre(order: number, key: number, out: [number, number] = [0, 0]): [number, number] {
  const n = 2 ** order;
  const per = 4 ** order;
  const face = Math.floor(key / per);
  const rest = key - face * per;
  const hi = Math.floor(rest / TWO30);
  const lo = rest - hi * TWO30;
  const ix = gather15(lo) + gather15(hi) * 32768;
  const iy = gather15(lo >>> 1) + gather15(hi >>> 1) * 32768;
  const jr = JR[face] * n - ix - iy - 1;
  let nr: number;
  let z: number;
  let shift = 0;
  if (jr < n) {
    nr = jr;
    z = 1 - (nr * nr) / (3 * n * n);
  } else if (jr > 3 * n) {
    nr = 4 * n - jr;
    z = (nr * nr) / (3 * n * n) - 1;
  } else {
    nr = n;
    z = ((2 * n - jr) * 2) / (3 * n);
    shift = (jr - n) & 1;
  }
  let jp = (JP[face] * nr + ix - iy + 1 + shift) / 2;
  if (jp > 4 * nr) jp -= 4 * nr;
  if (jp < 1) jp += 4 * nr;
  let lon = ((jp - (shift + 1) * 0.5) * HALF_PI) / nr / RAD;
  if (lon > 180) lon -= 360;
  out[0] = latOfAreaSine(z);
  out[1] = lon;
  return out;
}

/** The area between two parallels and two meridians (degrees, `west` to `east` eastwards), square metres. */
export function boxArea(south: number, north: number, west: number, east: number): number {
  const dl = (((east - west) % 360) + 360) % 360 || (east !== west ? 360 : 0);
  return Math.abs(areaSine(north) - areaSine(south)) * (dl / 360) * (EARTH_AREA / 2);
}

/**
 * The area inside a ring of [lon, lat, lon, lat, ...] on the ellipsoid, its
 * edges straight in latitude and longitude (as map files mean them), square
 * metres; positive counter-clockwise. Exact for such edges up to the
 * integration of the authalic sine along each (Simpson, edges of a degree or
 * less are good to parts in a billion).
 */
export function ringArea(ring: ArrayLike<number>): number {
  let sum = 0;
  const n = ring.length;
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    let dl = ring[j] - ring[i];
    if (dl > 180) dl -= 360;
    else if (dl < -180) dl += 360;
    if (dl === 0) continue;
    const a = ring[i + 1];
    const b = ring[j + 1];
    const steps = Math.max(1, Math.ceil(Math.abs(b - a)));
    let s = 0;
    for (let k = 0; k < steps; k++) {
      const p = a + ((b - a) * k) / steps;
      const q = a + ((b - a) * (k + 1)) / steps;
      s += areaSine(p) + 4 * areaSine((p + q) / 2) + areaSine(q);
    }
    sum -= (dl * s) / (6 * steps);
  }
  return (sum / 360) * (EARTH_AREA / 2);
}

export type { Ellipsoid };
