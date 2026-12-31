/**
 * Which tiles the globe draws: a quadtree of Web Mercator tiles over the whole
 * body, refined where a tile's detail would show on screen.
 *
 * A tile's geometric error is its grid's cell (its width over 64: the tile is
 * a 65 x 65 height grid); seen from `d` metres it spans `error / d * scale`
 * pixels, `scale` being the viewport's height over twice the tangent of half
 * its field of view. A tile is split into its four children while that is
 * more than `maxError` pixels, down to `maxZoom`. So from space the whole
 * earth is a few dozen tiles of continents and seas, a country fills the view
 * at zoom 6 to 8, and the streets and buildings of zoom 14 only come in a few
 * kilometres from the camera.
 *
 * Tiles wholly behind the horizon or outside the view are skipped. Heights
 * are those of the tile when known (built), else a band from below the Dead
 * Sea to above Everest, so a mountain never pokes out of a culled tile.
 */

import { tileBox } from '../world/tiles';
import { geodeticToEcef, type Ellipsoid, type Vec3d } from './geodesy';

export interface TileKey {
  z: number;
  x: number;
  y: number;
}

export const tileKey = (t: TileKey) => `${t.z}/${t.x}/${t.y}`;
/** The same as a number, one for each tile down to level 25: made for hundreds of tiles a frame, the texts were most of the choosing. */
export const tileNumber = (z: number, x: number, y: number): number => (2 ** z + x) * 2 ** 26 + y;

/** Grid cells along a tile's side (src/world/tileBuild GRID - 1). */
export const TILE_CELLS = 64;
/** Height band assumed for a tile not built yet, metres. */
export const UNKNOWN_HEIGHTS: [number, number] = [-500, 9000];

/** A plane of the view's frustum in ECEF: a point p is inside when n·p + d >= 0. */
export type Plane = [number, number, number, number];

export interface LodView {
  el: Ellipsoid;
  eye: Vec3d;
  /** Viewport height in pixels over 2 tan(fovY / 2). */
  pixelScale: number;
  /** The view's frustum, or null to keep everything in front of the horizon. */
  planes: Plane[] | null;
  /** Largest error a drawn tile may show, pixels. */
  maxError: number;
  maxZoom: number;
  /** Always split down to here: coarser tiles bend too far for a 65 x 65 grid. */
  minZoom: number;
  /** A built tile's height range, metres; null when not known. */
  heights?: (z: number, x: number, y: number) => [number, number] | null;
}

export interface TileBounds {
  min: Vec3d;
  max: Vec3d;
  centre: Vec3d;
  radius: number;
  /** The tile's top height, metres (for the horizon test). */
  hMax: number;
}

/** A tile's box in ECEF, from a grid of points over it at its lowest and highest heights. */
export function tileBounds(el: Ellipsoid, z: number, x: number, y: number, hMin: number, hMax: number): TileBounds {
  const box = tileBox(x, y, z);
  const n = z < 3 ? 9 : z < 6 ? 5 : 3;
  const min: Vec3d = [Infinity, Infinity, Infinity];
  const max: Vec3d = [-Infinity, -Infinity, -Infinity];
  const p: Vec3d = [0, 0, 0];
  for (let j = 0; j < n; j++) {
    const lat = box.north + ((box.south - box.north) * j) / (n - 1);
    for (let i = 0; i < n; i++) {
      const lon = box.west + ((box.east - box.west) * i) / (n - 1);
      for (const h of [hMin, hMax]) {
        geodeticToEcef(el, lat, lon, h, p);
        for (let k = 0; k < 3; k++) {
          if (p[k] < min[k]) min[k] = p[k];
          if (p[k] > max[k]) max[k] = p[k];
        }
      }
    }
  }
  // A tile reaching a pole or spanning a hemisphere bulges past its sample points: widen by the sag between them.
  const step = (2 * Math.PI) / 2 ** z / (n - 1);
  const sag = (el.a * step * step) / 8;
  for (let k = 0; k < 3; k++) {
    min[k] -= sag;
    max[k] += sag;
  }
  const centre: Vec3d = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const radius = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2;
  return { min, max, centre, radius, hMax };
}

/** Bounds worked out before, per body, tile and height band: the walk visits the same tiles frame after frame. */
interface Known {
  /** The heights it was worked out for, whole metres. */
  lo: number;
  hi: number;
  b: TileBounds;
  /** `tileError`. */
  error: number;
}
const boundsCache = new WeakMap<Ellipsoid, Map<number, Known>>();
const BOUNDS_KEPT = 50_000;

function boundsOf(el: Ellipsoid, z: number, x: number, y: number, hMin: number, hMax: number): Known {
  let m = boundsCache.get(el);
  if (!m) boundsCache.set(el, (m = new Map()));
  const n = tileNumber(z, x, y);
  const lo = Math.round(hMin);
  const hi = Math.round(hMax);
  let k = m.get(n);
  if (!k || k.lo !== lo || k.hi !== hi) {
    if (!k && m.size > BOUNDS_KEPT) m.clear();
    k = { lo, hi, b: tileBounds(el, z, x, y, hMin, hMax), error: tileError(el, z, y) };
    m.set(n, k);
  }
  return k;
}

/** Metres from a point to a box (0 inside). */
export function distanceToBox(p: Vec3d, min: Vec3d, max: Vec3d): number {
  let s = 0;
  for (let k = 0; k < 3; k++) {
    const d = p[k] < min[k] ? min[k] - p[k] : p[k] > max[k] ? p[k] - max[k] : 0;
    s += d * d;
  }
  return Math.sqrt(s);
}

/** A tile's cell on the ground, metres: its width at its middle latitude over the grid's cells. */
export function tileError(el: Ellipsoid, z: number, y: number): number {
  const n = 2 ** z;
  const my = (y + 0.5) / n;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * my)));
  return (2 * Math.PI * el.a * Math.cos(lat)) / n / TILE_CELLS;
}

/** Pixels a tile's cell spans seen from `distance` metres. */
export function screenError(error: number, distance: number, pixelScale: number): number {
  return (error / Math.max(distance, 1e-3)) * pixelScale;
}

export interface Selected extends TileKey {
  /** Metres from the eye to the tile's box. */
  distance: number;
  /** Pixels its cell spans. */
  error: number;
}

/** Whether a box is in front of every plane of the frustum (by its bounding sphere). */
function inFrustum(planes: Plane[], b: TileBounds): boolean {
  for (const [nx, ny, nz, d] of planes) if (nx * b.centre[0] + ny * b.centre[1] + nz * b.centre[2] + d < -b.radius) return false;
  return true;
}

/**
 * Whether the whole tile is surely behind the horizon. In scaled space (x, y
 * over a, z over b) the ellipsoid is the unit sphere; a point of scaled radius
 * rp is seen from a scaled eye of radius re only within sqrt(re^2-1) +
 * sqrt(rp^2-1) of it (both tangent lengths). Every point of the tile lies in
 * its box and below its top height (scaled radius at most 1 + hMax/b), so the
 * tile is hidden when even the box's nearest point is further than that.
 * Conservative: never hides a tile any part of which can be seen. (Testing
 * sample points over the tile instead hid the very tile the eye stood in:
 * near the ground every sample of a big tile can lie past the horizon.)
 */
export function hidden(el: Ellipsoid, eye: Vec3d, b: TileBounds): boolean {
  const ex = eye[0] / el.a;
  const ey = eye[1] / el.a;
  const ez = eye[2] / el.b;
  const re2 = ex * ex + ey * ey + ez * ez;
  if (re2 <= 1) return false;
  const rp = 1 + Math.max(0, b.hMax) / el.b;
  const reach = Math.sqrt(re2 - 1) + Math.sqrt(rp * rp - 1);
  const s = [el.a, el.a, el.b];
  const e = [ex, ey, ez];
  let d2 = 0;
  for (let k = 0; k < 3; k++) {
    const lo = b.min[k] / s[k];
    const hi = b.max[k] / s[k];
    const d = e[k] < lo ? lo - e[k] : e[k] > hi ? e[k] - hi : 0;
    d2 += d * d;
  }
  return d2 > reach * reach;
}

/**
 * The tiles to draw for a view, coarse where far and fine where near; and how
 * many nodes were looked at. Leaves only: a tile and its children are never
 * both listed.
 */
export function selectTiles(v: LodView): { tiles: Selected[]; visited: number } {
  const tiles: Selected[] = [];
  let visited = 0;
  const walk = (z: number, x: number, y: number) => {
    visited++;
    const hr = v.heights?.(z, x, y) ?? UNKNOWN_HEIGHTS;
    const { b, error: cell } = boundsOf(v.el, z, x, y, Math.min(hr[0], 0), Math.max(hr[1], 0));
    // The first levels are each a hemisphere or more: always kept, always split.
    if (z >= 2) {
      if (hidden(v.el, v.eye, b)) return;
      if (v.planes && !inFrustum(v.planes, b)) return;
    }
    const distance = distanceToBox(v.eye, b.min, b.max);
    const error = screenError(cell, distance, v.pixelScale);
    if (z < v.minZoom || (z < v.maxZoom && error > v.maxError)) {
      for (let k = 0; k < 4; k++) walk(z + 1, x * 2 + (k & 1), y * 2 + (k >> 1));
      return;
    }
    tiles.push({ z, x, y, distance, error });
  };
  walk(0, 0, 0);
  return { tiles, visited };
}

/** The tile of zoom `z` holding a place. */
export function tileAt(lat: number, lon: number, z: number): TileKey {
  const n = 2 ** z;
  const l = Math.max(-85.0511287798066, Math.min(85.0511287798066, lat)) * (Math.PI / 180);
  const mx = (lon + 180) / 360;
  const my = 0.5 - Math.log(Math.tan(Math.PI / 4 + l / 2)) / (2 * Math.PI);
  const clamp = (v: number) => Math.max(0, Math.min(n - 1, Math.floor(v * n)));
  return { z, x: clamp(mx), y: clamp(my) };
}

/** The parent of a tile, `up` levels above. */
export function ancestor(t: TileKey, up = 1): TileKey {
  return { z: t.z - up, x: t.x >> up, y: t.y >> up };
}
