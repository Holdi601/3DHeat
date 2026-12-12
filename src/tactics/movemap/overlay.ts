/**
 * The movement map's picture on the board: every spot coloured by how long it
 * takes to reach, in bands of whole seconds (each band's edge an isochrone:
 * everywhere on it is reached at the same time), and the way to the chosen
 * spot as a line. Built once per answer into its own buffers, which the board
 * scene appends as they are (`BoardView.move`), so moving the cursor costs a
 * copy, not a rebuild.
 */

import { VertexBuffer, type Rgb } from "../../race/geometry";
import type { MoveMap } from "./format";
import type { MoveField } from "./route";
import type { Point } from "./query";

/** At most this many squares drawn: a large map is drawn every second or third column. */
const MAX_QUADS = 40_000;

export interface MoveOverlay {
  tris: VertexBuffer;
  lines: VertexBuffer;
  /** Seconds a band spans, and how many bands up to the farthest spot drawn. */
  band: number;
  bands: number;
}

/** A band width giving 6 to 12 bands over `t` seconds: 1, 2, 2.5, 5, 10, 15, 30 s. */
export function bandWidth(t: number): number {
  for (const w of [1, 2, 2.5, 5, 10, 15, 30]) if (t / w <= 12) return w;
  return 60;
}

/** Green (soon) to red (late), every other band a little darker so the edges read as lines. */
export function bandColor(k: number, bands: number): Rgb {
  const u = bands > 1 ? Math.min(1, k / (bands - 1)) : 0;
  const c: Rgb =
    u < 0.5
      ? [0.15 + u * 1.6, 0.85, 0.3]
      : [0.95, 0.85 - (u - 0.5) * 1.4, 0.25];
  const d = k % 2 ? 0.78 : 1;
  return [c[0] * d, c[1] * d, c[2] * d];
}

export function buildMoveOverlay(
  m: MoveMap,
  f: MoveField,
  path: Point[],
  limit = Infinity,
): MoveOverlay {
  const tris = new VertexBuffer();
  const lines = new VertexBuffer();
  const n = m.y.length;
  const stride = Math.max(1, Math.ceil(Math.sqrt(n / MAX_QUADS)));
  const tMax = Math.min(limit, f.tMax);
  const band = bandWidth(tMax);
  const bands = Math.max(1, Math.ceil(tMax / band));
  const size = m.cell * stride;
  const lift = m.cell * 0.05;
  for (let s = 0; s < n; s++) {
    const t = f.t[s];
    if (!(t <= tMax)) continue;
    const c = m.colOf[s];
    const i = c % m.nx;
    const j = (c - i) / m.nx;
    if (i % stride || j % stride) continue;
    const x0 = m.x0 + i * m.cell;
    const z0 = m.z0 + j * m.cell;
    const y = m.y[s] + lift;
    const k = Math.min(bands - 1, Math.floor(t / band));
    tris.quad(
      [x0, y, z0],
      [x0 + size, y, z0],
      [x0 + size, y, z0 + size],
      [x0, y, z0 + size],
      bandColor(k, bands),
      0.4,
    );
  }
  const white: Rgb = [1, 1, 1];
  const up = m.cell * 0.5;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    lines.line([a.x, a.y + up, a.z], [b.x, b.y + up, b.z], white, 1);
  }
  for (const p of [path[0], path[path.length - 1]]) {
    if (!p) continue;
    const r = m.cell * 2;
    for (let k = 0; k < 24; k++) {
      const a0 = (k / 24) * Math.PI * 2;
      const a1 = ((k + 1) / 24) * Math.PI * 2;
      lines.line(
        [p.x + Math.cos(a0) * r, p.y + up, p.z + Math.sin(a0) * r],
        [p.x + Math.cos(a1) * r, p.y + up, p.z + Math.sin(a1) * r],
        white,
        1,
      );
    }
  }
  return { tris, lines, band, bands };
}
