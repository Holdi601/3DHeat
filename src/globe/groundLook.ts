/**
 * What both of the globe's renderers (the page's WebGL one and the desktop
 * app's native one) take the same: the ball under the tiles, the light, the
 * haze and the sky's strength.
 */

import type { CameraFrame } from './camera';
import { WGS84, geodeticToEcef, norm, type Ellipsoid, type Vec3d } from './geodesy';

/** A mesh as the tiles' are: position and normal (6 floats) a vertex, a colour (3), triangles. */
export interface LookMesh {
  vertices: Float32Array;
  colours: Float32Array;
  indices: Uint32Array;
}

/** The body itself, under every tile: a coarse ellipsoid a little below sea level, sea blue with ice caps. */
export function baseMesh(el: Ellipsoid, rows = 64, cols = 128): LookMesh {
  const vertices = new Float32Array((rows + 1) * (cols + 1) * 6);
  const colours = new Float32Array((rows + 1) * (cols + 1) * 3);
  const p: Vec3d = [0, 0, 0];
  let k = 0;
  for (let j = 0; j <= rows; j++) {
    const lat = 90 - (180 * j) / rows;
    for (let i = 0; i <= cols; i++) {
      const lon = -180 + (360 * i) / cols;
      // Below the deepest sag of a 3-degree chord, so tiles always cover it.
      geodeticToEcef(el, lat, lon, -el.a * 0.0012, p);
      const n = norm(p);
      vertices.set([p[0], p[1], p[2], n[0], n[1], n[2]], k * 6);
      const ice = Math.abs(lat) > 84;
      colours.set(ice ? [0.86, 0.89, 0.92] : [0.11, 0.2, 0.33], k * 3);
      k++;
    }
  }
  const indices = new Uint32Array(rows * cols * 6);
  let o = 0;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const a = j * (cols + 1) + i;
      const b = a + cols + 1;
      indices.set([a, b, a + 1, a + 1, b, b + 1], o);
      o += 6;
    }
  }
  return { vertices, colours, indices };
}

/** The light from over the viewer's shoulder, always: no night side, relief always readable. */
export const lightOf = (f: CameraFrame): Vec3d =>
  norm([f.up[0] * 0.6 - f.forward[0] * 0.5 + f.right[0] * 0.35, f.up[1] * 0.6 - f.forward[1] * 0.5 + f.right[1] * 0.35, f.up[2] * 0.6 - f.forward[2] * 0.5 + f.right[2] * 0.35]);

export const HAZE: Vec3d = [0.62, 0.72, 0.84];

/** Haze over the far ground in a tilted low view, metres; none from space. */
export const hazeRange = (eye: Vec3d) => Math.max(20_000, (Math.hypot(eye[0], eye[1], eye[2]) - 6_356_000) * 25);

/** The eye in earth radii, the earth pressed to a ball. */
export const skyEye = (eye: Vec3d): Vec3d => [eye[0] / WGS84.a, eye[1] / WGS84.a, eye[2] / WGS84.b];
export const SKY_PRESS: Vec3d = [1, 1, WGS84.a / WGS84.b];
/** How strong the sky's glow is: near the ground it fills half the view, softer there. */
export const skyStrength = (e: Vec3d) => 0.45 + 0.55 * Math.min(1, Math.max(0, Math.hypot(e[0], e[1], e[2]) - 1) / 0.05);
