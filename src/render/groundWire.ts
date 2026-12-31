/**
 * The ground wire by how far apart its lines are on the screen (2026-12-22): a dense ground's wire (the
 * War Thunder terrain, a cell of some 3 m) was a white net over the whole view, its far part a solid white
 * band. The wire is drawn only where its lines are at least `WIRE_LEAST_PX` apart, fully only from
 * `WIRE_FULL_PX`, and is off by default on a ground whose lines would be closer than that from a quarter
 * of the level away.
 */

import { kthSmallest } from './actionFrame';

/** Pixels apart below which the wire's lines are not drawn at all. */
export const WIRE_LEAST_PX = 6;
/** Pixels apart from which the wire is drawn at its full opacity. */
export const WIRE_FULL_PX = 12;
/** A window's focal length in pixels the default is judged at (a 60 degree view 800 px high). */
export const WIRE_REFERENCE_FOCAL_PX = 700;
/** The wire's opacity where it is on by default. */
export const WIRE_DEFAULT_OPACITY = 0.3;

export interface GroundSpan {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Floats a vertex of a level takes (`ModelLevel.vertices`: position and normal). */
const STRIDE = 6;
/** Triangles looked at, at most, spread over the ground. */
const SAMPLED = 20_000;
/** Of the edges looked at, the length this share of them is shorter than: a fine battle area inside a coarse surround counts. */
const SHORT_SHARE = 0.1;

const edgeCache = new WeakMap<Uint32Array, number>();

/**
 * The length of a ground's short edges, in its own units: of up to `SAMPLED` of its triangles spread over it, the
 * length a tenth of their edges are shorter than. A War Thunder level's fine battle area (cells of some 4 m) lies in a
 * surround of cells over 100 m: an average over the span said 110 m and kept the fine net. 0 for no ground.
 */
export function groundEdgeLength(vertices: Float32Array, indices: Uint32Array): number {
  const known = edgeCache.get(indices);
  if (known !== undefined) return known;
  const tris = Math.floor(indices.length / 3);
  const every = Math.max(1, Math.floor(tris / SAMPLED));
  // Squared, in one typed array, the one wanted picked: as numbers in a list sorted by a function it was 28-39 ms
  // of the frame a level arrived in, this 2-10 ms.
  const lengths = new Float32Array(3 * Math.ceil(tris / every));
  let n = 0;
  for (let t = 0; t < tris; t += every) {
    for (let e = 0; e < 3; e++) {
      const a = indices[t * 3 + e];
      const b = indices[t * 3 + ((e + 1) % 3)];
      if ((Math.max(a, b) + 1) * STRIDE > vertices.length) continue;
      const p = a * STRIDE;
      const q = b * STRIDE;
      const dx = vertices[p] - vertices[q];
      const dy = vertices[p + 1] - vertices[q + 1];
      const dz = vertices[p + 2] - vertices[q + 2];
      const len = dx * dx + dy * dy + dz * dz;
      if (len > 0) lengths[n++] = len;
    }
  }
  const out = n ? Math.sqrt(kthSmallest(lengths.subarray(0, n), Math.floor(n * SHORT_SHARE))) : 0;
  edgeCache.set(indices, out);
  return out;
}

/** How far the wire's lines are apart on the screen at `distance`, with a view's focal length in pixels. */
export function wirePx(edge: number, distance: number, focalPx: number): number {
  return distance > 0 ? (edge * focalPx) / distance : Infinity;
}

/**
 * The wire's default opacity for a ground: on where, a quarter of the level away, its short edges are at least
 * `WIRE_LEAST_PX` apart on the screen (a coarse traced ground, a track); off where they would be closer (a dense
 * terrain).
 */
export function groundWireDefault(vertices: Float32Array, indices: Uint32Array, bounds: GroundSpan, focalPx = WIRE_REFERENCE_FOCAL_PX): number {
  const edge = groundEdgeLength(vertices, indices);
  const extent = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ);
  if (!(edge > 0) || !(extent > 0)) return 0;
  return wirePx(edge, extent / 4, focalPx) >= WIRE_LEAST_PX ? WIRE_DEFAULT_OPACITY : 0;
}

/**
 * Distances over which the wire fades out (the renderers' `groundWireFade`): full up to where its lines are
 * `WIRE_FULL_PX` apart, gone where they are `WIRE_LEAST_PX` apart. Null where it cannot be told (no
 * perspective, no edge length): the caller keeps its own.
 */
export function groundWireFadeOf(edge: number, focalPx: number): [number, number] | null {
  if (!(edge > 0) || !(focalPx > 0)) return null;
  return [(edge * focalPx) / WIRE_FULL_PX, (edge * focalPx) / WIRE_LEAST_PX];
}
