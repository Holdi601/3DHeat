/**
 * The globe's camera: it looks at a point on the ground (latitude, longitude,
 * the ground's height there) from `range` metres, turned by `heading`
 * (clockwise from north) and tipped by `tilt` (0 straight down).
 *
 * All of it in double precision on the CPU. What reaches the GPU is relative:
 * the view's rotation alone, and per tile the tile's centre minus the eye
 * (`relativeModelView`), so a vertex is a small float offset from a nearby
 * centre and nothing large is ever rounded to a float - no jitter at street
 * level, wherever on the earth (see `src/globe/geodesy.ts` splitDouble for
 * points without a tile centre).
 */

import { cross, enuBasis, geodeticToEcef, norm, surfaceDistance, type Ellipsoid, type Vec3d } from './geodesy';
import type { Plane } from './lod';

export interface GlobeCamera {
  lat: number;
  lon: number;
  /** Height of the ground at the target, metres. */
  height: number;
  /** Metres from the eye to the target. */
  range: number;
  /** Radians clockwise from north. */
  heading: number;
  /** Radians from looking straight down. */
  tilt: number;
}

export const MIN_RANGE = 25;
export const FOV_Y = (45 * Math.PI) / 180;

export const maxRange = (el: Ellipsoid) => el.a * 5;

/** The tilt allowed at a range: none from space, up to 80 degrees near the ground. */
export function maxTilt(range: number): number {
  const k = Math.max(0, Math.min(1, 1 - (range - 200_000) / 3_000_000));
  return (80 * Math.PI) / 180 * k;
}

export interface CameraFrame {
  eye: Vec3d;
  target: Vec3d;
  forward: Vec3d;
  right: Vec3d;
  up: Vec3d;
  /** The view's rotation (camera at the origin), column-major. */
  rotation: Float64Array;
  proj: Float32Array;
  near: number;
  far: number;
  fovY: number;
  aspect: number;
  pixelScale: number;
  planes: Plane[];
  width: number;
  height: number;
}

/** The camera's frame for a viewport of `width` x `height` pixels. */
export function cameraFrame(el: Ellipsoid, cam: GlobeCamera, width: number, height: number, fovY = FOV_Y, groundUnderEye = 0): CameraFrame {
  const b = enuBasis(cam.lat, cam.lon);
  const target = geodeticToEcef(el, cam.lat, cam.lon, cam.height);
  const st = Math.sin(cam.tilt);
  const ct = Math.cos(cam.tilt);
  const sh = Math.sin(cam.heading);
  const ch = Math.cos(cam.heading);
  const enu = (e: number, n: number, u: number): Vec3d => [
    b.east[0] * e + b.north[0] * n + b.up[0] * u,
    b.east[1] * e + b.north[1] * n + b.up[1] * u,
    b.east[2] * e + b.north[2] * n + b.up[2] * u,
  ];
  const forward = norm(enu(st * sh, st * ch, -ct));
  const up = norm(enu(ct * sh, ct * ch, st));
  const right = norm(cross(forward, up));
  const eye: Vec3d = [target[0] - forward[0] * cam.range, target[1] - forward[1] * cam.range, target[2] - forward[2] * cam.range];
  const rotation = new Float64Array(16);
  rotation[0] = right[0];
  rotation[4] = right[1];
  rotation[8] = right[2];
  rotation[1] = up[0];
  rotation[5] = up[1];
  rotation[9] = up[2];
  rotation[2] = -forward[0];
  rotation[6] = -forward[1];
  rotation[10] = -forward[2];
  rotation[15] = 1;
  // Near the ground, near; the far plane past the horizon and the tallest mountains behind it.
  const r = Math.hypot(eye[0], eye[1], eye[2]);
  const eyeHeight = r - (el.b + (el.a - el.b) * Math.hypot(eye[0], eye[1]) / Math.max(r, 1));
  const above = Math.max(1, eyeHeight - groundUnderEye);
  const near = Math.max(0.25, Math.min(above, cam.range) * 0.02);
  const horizon = Math.sqrt(Math.max(0, r * r - el.b * el.b));
  const far = horizon + Math.sqrt(2 * el.a * 9000) + el.a * 0.05;
  const aspect = width / Math.max(1, height);
  const f = 1 / Math.tan(fovY / 2);
  const proj = new Float32Array(16);
  proj[0] = f / aspect;
  proj[5] = f;
  proj[10] = (far + near) / (near - far);
  proj[11] = -1;
  proj[14] = (2 * far * near) / (near - far);
  const hy = fovY / 2;
  const hx = Math.atan(Math.tan(hy) * aspect);
  const plane = (n: Vec3d): Plane => [n[0], n[1], n[2], -(n[0] * eye[0] + n[1] * eye[1] + n[2] * eye[2])];
  const mix = (a: Vec3d, ka: number, c: Vec3d, kc: number): Vec3d => norm([a[0] * ka + c[0] * kc, a[1] * ka + c[1] * kc, a[2] * ka + c[2] * kc]);
  const planes: Plane[] = [
    plane(mix(forward, Math.sin(hx), right, Math.cos(hx))),
    plane(mix(forward, Math.sin(hx), right, -Math.cos(hx))),
    plane(mix(forward, Math.sin(hy), up, Math.cos(hy))),
    plane(mix(forward, Math.sin(hy), up, -Math.cos(hy))),
  ];
  return { eye, target, forward, right, up, rotation, proj, near, far, fovY, aspect, pixelScale: height / (2 * Math.tan(hy)), planes, width, height };
}

/**
 * The model-view matrix of something whose vertices are offsets from
 * `centre` (ECEF, double): the view's rotation and the centre relative to the
 * eye, worked out in double and only then rounded to floats. Written into
 * `out` (column-major).
 */
export function relativeModelView(f: CameraFrame, centre: Vec3d, out: Float32Array): Float32Array {
  const R = f.rotation;
  const dx = centre[0] - f.eye[0];
  const dy = centre[1] - f.eye[1];
  const dz = centre[2] - f.eye[2];
  for (let i = 0; i < 12; i++) out[i] = R[i];
  out[3] = 0;
  out[7] = 0;
  out[11] = 0;
  out[12] = R[0] * dx + R[4] * dy + R[8] * dz;
  out[13] = R[1] * dx + R[5] * dy + R[9] * dz;
  out[14] = R[2] * dx + R[6] * dy + R[10] * dz;
  out[15] = 1;
  return out;
}

/** The ray through a pixel (from the top left), as a unit direction in ECEF. */
export function pixelRay(f: CameraFrame, px: number, py: number): Vec3d {
  const nx = (px / f.width) * 2 - 1;
  const ny = 1 - (py / f.height) * 2;
  const ty = Math.tan(f.fovY / 2);
  const tx = ty * f.aspect;
  return norm([
    f.forward[0] + f.right[0] * nx * tx + f.up[0] * ny * ty,
    f.forward[1] + f.right[1] * nx * tx + f.up[1] * ny * ty,
    f.forward[2] + f.right[2] * nx * tx + f.up[2] * ny * ty,
  ]);
}

/** A point projected to the viewport (pixels from the top left) and its depth; null when behind the eye. */
export function project(f: CameraFrame, p: Vec3d): { x: number; y: number; depth: number } | null {
  const dx = p[0] - f.eye[0];
  const dy = p[1] - f.eye[1];
  const dz = p[2] - f.eye[2];
  const z = f.forward[0] * dx + f.forward[1] * dy + f.forward[2] * dz;
  if (z <= f.near) return null;
  const x = f.right[0] * dx + f.right[1] * dy + f.right[2] * dz;
  const y = f.up[0] * dx + f.up[1] * dy + f.up[2] * dz;
  return { x: f.width / 2 + (x / z) * f.pixelScale, y: f.height / 2 - (y / z) * f.pixelScale, depth: z };
}

const wrap = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;
const clampLat = (lat: number) => Math.max(-89, Math.min(89, lat));

/** Drags the ground under the pointer by (dx, dy) pixels. */
export function panBy(el: Ellipsoid, cam: GlobeCamera, dx: number, dy: number, pixelScale: number): GlobeCamera {
  // Metres a pixel at the target; a tilted view reaches further for the same drag.
  const mpp = cam.range / pixelScale / Math.max(0.3, Math.cos(cam.tilt));
  const sh = Math.sin(cam.heading);
  const ch = Math.cos(cam.heading);
  const e = -(dx * ch) * mpp + dy * sh * mpp;
  const n = dx * sh * mpp + dy * ch * mpp;
  const lat = clampLat(cam.lat + (n / el.a) * (180 / Math.PI));
  const lon = wrap(cam.lon + (e / (el.a * Math.max(0.05, Math.cos((cam.lat * Math.PI) / 180)))) * (180 / Math.PI));
  return { ...cam, lat, lon };
}

/** Zooms by `factor` (below 1 closer), towards `toward` (the ground under the pointer) when given. */
export function zoomBy(el: Ellipsoid, cam: GlobeCamera, factor: number, toward?: { lat: number; lon: number } | null): GlobeCamera {
  const range = Math.max(MIN_RANGE, Math.min(maxRange(el), cam.range * factor));
  const k = 1 - range / cam.range;
  let lat = cam.lat;
  let lon = cam.lon;
  if (toward && k !== 0) {
    let dl = toward.lon - cam.lon;
    dl = wrap(dl);
    lat = clampLat(cam.lat + (toward.lat - cam.lat) * k);
    lon = wrap(cam.lon + dl * k);
  }
  return { ...cam, lat, lon, range, tilt: Math.min(cam.tilt, maxTilt(range)) };
}

/** Turns and tips the view. */
export function orbitBy(cam: GlobeCamera, dHeading: number, dTilt: number): GlobeCamera {
  const tilt = Math.max(0, Math.min(maxTilt(cam.range), cam.tilt + dTilt));
  let heading = (cam.heading + dHeading) % (2 * Math.PI);
  if (heading < 0) heading += 2 * Math.PI;
  return { ...cam, heading, tilt };
}

/**
 * A flight from one view to another, `t` from 0 to 1: across the ground on
 * the short way round, out and back in so the way is seen from high enough.
 */
export function flight(el: Ellipsoid, a: GlobeCamera, b: GlobeCamera, t: number): GlobeCamera {
  const s = t * t * (3 - 2 * t);
  const dl = wrap(b.lon - a.lon);
  const d = surfaceDistance(el, a.lat, a.lon, b.lat, b.lon);
  const la = Math.log(a.range);
  const lb = Math.log(b.range);
  const peak = Math.log(Math.max(a.range, b.range, Math.min(d * 1.2, maxRange(el) * 0.6)));
  const hump = Math.max(0, peak - Math.max(la, lb));
  const range = Math.exp(la + (lb - la) * s + hump * Math.sin(Math.PI * s));
  return {
    lat: a.lat + (b.lat - a.lat) * s,
    lon: wrap(a.lon + dl * s),
    height: a.height + (b.height - a.height) * s,
    range,
    heading: a.heading + wrap(((b.heading - a.heading) * 180) / Math.PI) * (Math.PI / 180) * s,
    tilt: Math.min(a.tilt + (b.tilt - a.tilt) * s, maxTilt(range)),
  };
}

/** A view of a place from a sensible height for how exactly it was given. */
export function viewOf(lat: number, lon: number, range: number): GlobeCamera {
  return { lat, lon, height: 0, range, heading: 0, tilt: 0 };
}
