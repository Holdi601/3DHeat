/**
 * Where a parallel view's cut (`FlyCamera.cut`) passes through the scene: the
 * outline of the cut plane inside the scene's box, in canvas pixels, for the
 * thin line the badge draws over the view (ProjectionBadge.tsx).
 */

import { Vector3 } from 'three';
import type { Bounds } from '../state/types';
import type { Engine } from '../render/engine';

type V3 = [number, number, number];

/**
 * The polygon where the plane `n · p = d` meets a box: up to six points, in
 * order round the polygon; empty when the plane misses the box. `n` need not
 * be of unit length.
 */
export function planeBoxPolygon(b: Bounds, n: V3, d: number): V3[] {
  const xs = [b.minX, b.maxX];
  const ys = [b.minY, b.maxY];
  const zs = [b.minZ, b.maxZ];
  const corner = (i: number): V3 => [xs[i & 1], ys[(i >> 1) & 1], zs[(i >> 2) & 1]];
  const side = (p: V3) => n[0] * p[0] + n[1] * p[1] + n[2] * p[2] - d;
  const pts: V3[] = [];
  // The box's twelve edges: corner pairs one bit apart.
  for (let i = 0; i < 8; i++) {
    for (const bit of [1, 2, 4]) {
      if (i & bit) continue;
      const a = corner(i);
      const c = corner(i | bit);
      const sa = side(a);
      const sc = side(c);
      if ((sa < 0 && sc < 0) || (sa > 0 && sc > 0) || sa === sc) continue;
      const k = sa / (sa - sc);
      pts.push([a[0] + (c[0] - a[0]) * k, a[1] + (c[1] - a[1]) * k, a[2] + (c[2] - a[2]) * k]);
    }
  }
  if (pts.length < 3) return [];
  // Round the middle, in the plane's own axes.
  const m: V3 = [0, 0, 0];
  for (const p of pts) for (let j = 0; j < 3; j++) m[j] += p[j] / pts.length;
  const len = Math.hypot(n[0], n[1], n[2]) || 1;
  const nn: V3 = [n[0] / len, n[1] / len, n[2] / len];
  const helper: V3 = Math.abs(nn[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u: V3 = [nn[1] * helper[2] - nn[2] * helper[1], nn[2] * helper[0] - nn[0] * helper[2], nn[0] * helper[1] - nn[1] * helper[0]];
  const v: V3 = [nn[1] * u[2] - nn[2] * u[1], nn[2] * u[0] - nn[0] * u[2], nn[0] * u[1] - nn[1] * u[0]];
  const angle = (p: V3) => {
    const q = [p[0] - m[0], p[1] - m[1], p[2] - m[2]];
    return Math.atan2(q[0] * v[0] + q[1] * v[1] + q[2] * v[2], q[0] * u[0] + q[1] * u[1] + q[2] * u[2]);
  };
  // Corners on the plane come twice, once per edge.
  const unique = pts.filter((p, i) => pts.findIndex((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < 1e-6) === i);
  return unique.length < 3 ? [] : unique.sort((a, c) => angle(a) - angle(c));
}

/** The cut's near plane (and a slice's far one) on the scene's box, in CSS pixels of the canvas; null without a cut. */
export function cutOutline(engine: Engine): { near: [number, number][] | null; far: [number, number][] | null; nearWorld: V3[]; farWorld: V3[] } | null {
  const c = engine.camera;
  const boxes = c.sceneBoxes;
  if (c.projection !== 'orthographic' || !boxes?.length || !c.cutOn) return null;
  const box: Bounds = { ...boxes[0] };
  for (const b of boxes) {
    box.minX = Math.min(box.minX, b.minX);
    box.minY = Math.min(box.minY, b.minY);
    box.minZ = Math.min(box.minZ, b.minZ);
    box.maxX = Math.max(box.maxX, b.maxX);
    box.maxY = Math.max(box.maxY, b.maxY);
    box.maxZ = Math.max(box.maxZ, b.maxZ);
  }
  const f = c.forward(new Vector3());
  const n: V3 = [f.x, f.y, f.z];
  const at = f.dot(c.position);
  const cam = c.camera;
  const w = engine.canvas.clientWidth;
  const h = engine.canvas.clientHeight;
  const toScreen = (poly: V3[]): [number, number][] | null => {
    if (poly.length < 3) return null;
    const p = new Vector3();
    return poly.map((q) => {
      p.set(q[0], q[1], q[2]).project(cam);
      return [(p.x * 0.5 + 0.5) * w, (1 - (p.y * 0.5 + 0.5)) * h];
    });
  };
  const nearWorld = planeBoxPolygon(box, n, at + cam.near);
  const farWorld = c.slab > 0 ? planeBoxPolygon(box, n, at + cam.far) : [];
  const near = toScreen(nearWorld);
  const far = c.slab > 0 ? toScreen(farWorld) : null;
  return { near, far, nearWorld, farWorld };
}
