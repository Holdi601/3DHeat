/**
 * The shape of a body (an ellipsoid of revolution) and positions on it, in
 * double precision: latitude, longitude and height to earth-centred,
 * earth-fixed (ECEF) metres and back, the local east/north/up frame, and the
 * split of a double into two floats for drawing far from the origin without
 * jitter (`splitDouble`).
 *
 * Everything here is body-agnostic: the Earth is WGS84, the Moon and Mars
 * their IAU reference spheroids (src/globe/bodies.ts).
 */

export interface Ellipsoid {
  /** Equatorial radius, metres. */
  a: number;
  /** Polar radius, metres. */
  b: number;
}

export const WGS84: Ellipsoid = { a: 6378137, b: 6356752.314245179 };

export type Vec3d = [number, number, number];

const RAD = Math.PI / 180;

/** Square of the first eccentricity. */
export const e2Of = (el: Ellipsoid) => 1 - (el.b * el.b) / (el.a * el.a);

/** Latitude, longitude (degrees) and height above the ellipsoid (metres) to ECEF metres. */
export function geodeticToEcef(el: Ellipsoid, lat: number, lon: number, h = 0, out: Vec3d = [0, 0, 0]): Vec3d {
  const phi = lat * RAD;
  const lam = lon * RAD;
  const s = Math.sin(phi);
  const c = Math.cos(phi);
  const e2 = e2Of(el);
  const n = el.a / Math.sqrt(1 - e2 * s * s);
  out[0] = (n + h) * c * Math.cos(lam);
  out[1] = (n + h) * c * Math.sin(lam);
  out[2] = (n * (1 - e2) + h) * s;
  return out;
}

/**
 * ECEF metres to latitude, longitude (degrees) and height (metres). Bowring's
 * start and a few fixed-point steps: below a millimetre from the core to
 * geostationary height.
 */
export function ecefToGeodetic(el: Ellipsoid, x: number, y: number, z: number): Vec3d {
  const e2 = e2Of(el);
  const p = Math.hypot(x, y);
  const lon = Math.atan2(y, x);
  if (p < 1e-9) {
    const lat = z >= 0 ? 90 : -90;
    return [lat, 0, Math.abs(z) - el.b];
  }
  const ep2 = (el.a * el.a - el.b * el.b) / (el.b * el.b);
  const th = Math.atan2(z * el.a, p * el.b);
  let phi = Math.atan2(z + ep2 * el.b * Math.sin(th) ** 3, p - e2 * el.a * Math.cos(th) ** 3);
  let h = 0;
  for (let i = 0; i < 4; i++) {
    const s = Math.sin(phi);
    const n = el.a / Math.sqrt(1 - e2 * s * s);
    h = Math.abs(phi) < Math.PI / 4 ? p / Math.cos(phi) - n : z / s - n * (1 - e2);
    phi = Math.atan2(z, p * (1 - (e2 * n) / (n + h)));
  }
  return [phi / RAD, lon / RAD, h];
}

/** The local frame at a place: east, north and up (the ellipsoid's normal), unit vectors in ECEF. */
export function enuBasis(lat: number, lon: number): { east: Vec3d; north: Vec3d; up: Vec3d } {
  const phi = lat * RAD;
  const lam = lon * RAD;
  const sp = Math.sin(phi);
  const cp = Math.cos(phi);
  const sl = Math.sin(lam);
  const cl = Math.cos(lam);
  return {
    east: [-sl, cl, 0],
    north: [-sp * cl, -sp * sl, cp],
    up: [cp * cl, cp * sl, sp],
  };
}

/**
 * A double as two floats whose sum is it: the high part as the GPU stores
 * it, and what that rounding lost. Positions relative to the eye are then
 * `(hi - eyeHi) + (lo - eyeLo)` on the GPU, exact to well under a millimetre
 * anywhere on the earth (a plain float32 ECEF position is only good to about
 * half a metre).
 */
export function splitDouble(v: number): [number, number] {
  const hi = Math.fround(v);
  return [hi, Math.fround(v - hi)];
}

export const sub = (a: Vec3d, b: Vec3d): Vec3d => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: Vec3d, b: Vec3d) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3d, b: Vec3d): Vec3d => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: Vec3d) => Math.hypot(a[0], a[1], a[2]);
export function norm(a: Vec3d): Vec3d {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

/**
 * Where a ray first meets the ellipsoid raised by `h` metres; the distance
 * along the (unit) direction, or null when it misses.
 */
export function rayEllipsoid(el: Ellipsoid, o: Vec3d, d: Vec3d, h = 0): number | null {
  const a = el.a + h;
  const b = el.b + h;
  // Scaled to a unit sphere.
  const ox = o[0] / a;
  const oy = o[1] / a;
  const oz = o[2] / b;
  const dx = d[0] / a;
  const dy = d[1] / a;
  const dz = d[2] / b;
  const A = dx * dx + dy * dy + dz * dz;
  const B = 2 * (ox * dx + oy * dy + oz * dz);
  const C = ox * ox + oy * oy + oz * oz - 1;
  const disc = B * B - 4 * A * C;
  if (disc < 0) return null;
  const sq = Math.sqrt(disc);
  const t0 = (-B - sq) / (2 * A);
  const t1 = (-B + sq) / (2 * A);
  if (t0 > 0) return t0;
  if (t1 > 0) return t1;
  return null;
}

/**
 * Whether a point is hidden behind the ellipsoid as seen from `eye`
 * (Cesium's ellipsoidal occluder): in the space where the ellipsoid is the
 * unit sphere, a point is hidden when it lies past the plane of the horizon
 * and inside the cone the sphere throws.
 */
export function behindHorizon(el: Ellipsoid, eye: Vec3d, p: Vec3d): boolean {
  const ex = eye[0] / el.a;
  const ey = eye[1] / el.a;
  const ez = eye[2] / el.b;
  const vh2 = ex * ex + ey * ey + ez * ez - 1;
  if (vh2 <= 0) return false;
  const tx = p[0] / el.a - ex;
  const ty = p[1] / el.a - ey;
  const tz = p[2] / el.b - ez;
  const vtDotVc = -(tx * ex + ty * ey + tz * ez);
  if (vtDotVc <= vh2) return false;
  return (vtDotVc * vtDotVc) / (tx * tx + ty * ty + tz * tz) > vh2;
}

/** Great-circle distance on a sphere of the body's mean radius, metres. */
export function surfaceDistance(el: Ellipsoid, lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = (2 * el.a + el.b) / 3;
  const p1 = lat1 * RAD;
  const p2 = lat2 * RAD;
  const dp = p2 - p1;
  const dl = (lon2 - lon1) * RAD;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(h)));
}
