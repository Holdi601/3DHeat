/**
 * The level near the people, copied for the worker in metres: ground and structures within reach of anybody's way,
 * glass apart (one sees through it), plants left out (what their leaves hide is not known), door leaves apart by their
 * door, placed structures (walls and floors a level repeats) each at its places. A slice a frame; the level is only read.
 * It comes in pieces of one size, which the worker joins (`joinShape`): one array grown and cut to length copied
 * hundreds of megabytes in single frames. A full piece can go to the worker at once (`send`), so the page never
 * holds the copy: its collector counts array memory and stops the frames for it.
 */

import type { SliceJob } from '../data/slices';
import type { ModelLevel } from '../render/level';
import { PLANT_FLOATS } from '../render/plants';
import { doorOfPart } from './doors';
import type { Rows } from './read';
import type { Shape } from './sight';

/** Triangles or rows between two looks at the clock, and how long a step may take, ms: what it costs a triangle depends on the level. */
const LOOK = 1 << 8;
const STEP_MS = 3;
const LOOKS = 1 << 12;
/** How far round the people's ways the level is kept, m; and over and under them. */
const AROUND = 15;
const OVER = 10;
const UNDER = 6;
/** Beside the ways of a wide map only what is near a way: cells of this size, m. */
const CELL = 8;

/** Vertices and corners a piece holds. */
const PIECE = 1 << 16;

/** A cropped level as it is handed to the worker: full pieces but the last. */
export interface ShapePieces {
  /** Positions, three a vertex. */
  vertices: Float32Array[];
  vertexCount: number;
  indices: Uint32Array[];
  indexCount: number;
  /** Panes, and how many corners they have. */
  glass: Uint32Array[];
  glassCount: number;
  leaves: Shape['leaves'];
}

/** The pieces as one level; the worker's work. */
export function joinShape(p: ShapePieces): Shape {
  const vertices = new Float32Array(p.vertexCount * 6);
  for (let i = 0; i < p.vertexCount; i++) {
    const a = p.vertices[Math.floor(i / PIECE)];
    const at = (i % PIECE) * 3;
    vertices[i * 6] = a[at];
    vertices[i * 6 + 1] = a[at + 1];
    vertices[i * 6 + 2] = a[at + 2];
  }
  const joined = (pieces: Uint32Array[], count: number): Uint32Array => {
    const out = new Uint32Array(count);
    pieces.forEach((a, i) => out.set(i * PIECE + a.length > count ? a.subarray(0, count - i * PIECE) : a, i * PIECE));
    return out;
  };
  return { vertices, indices: joined(p.indices, p.indexCount), glass: joined(p.glass, p.glassCount), leaves: p.leaves };
}

/** `send` takes each piece as it is full, in order; those are not in the result then, its counts say how many there were. */
export function* cropLevel(level: ModelLevel, rows: Rows, send?: (piece: Float32Array | Uint32Array) => void): SliceJob<ShapePieces | null> {
  const k = 1 / rows.upm;
  let since = performance.now();
  const due = () => performance.now() - since > STEP_MS;
  const v = level.vertices;
  if (!v?.length) return null;
  let y0 = Infinity;
  let y1 = -Infinity;
  const near = new Set<number>();
  const cell = (x: number, z: number) => (Math.floor(x / CELL) + 32768) * 65536 + (Math.floor(z / CELL) + 32768);
  const ring = Math.ceil(AROUND / CELL);
  let last = NaN;
  for (let i = 0; i < rows.n; i++) {
    if (i % LOOK === LOOK - 1 && due()) {
      yield;
      since = performance.now();
    }
    const x = rows.p[i * 3];
    const y = rows.p[i * 3 + 1];
    if (!Number.isFinite(x) || rows.kind[i]) continue;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    const c = cell(x, rows.p[i * 3 + 2]);
    if (c === last) continue;
    last = c;
    for (let a = -ring; a <= ring; a++) for (let b = -ring; b <= ring; b++) near.add(c + a * 65536 + b);
  }
  if (!near.size) return null;
  const names = level.partNames ?? [];
  const doors = names.map(doorOfPart);
  const leafTris = new Map<string, number[]>();
  // Which copy a level's vertex has, plus one; 0 none yet. A piece is there once one of its vertices is wanted.
  const map: (Int32Array | undefined)[] = [];
  const used: Float32Array[] = [];
  let nv = 0;
  const idx: Uint32Array[] = [];
  let ni = 0;
  const fresh = (x: number, y: number, z: number): number => {
    const m = nv++;
    const at = (m % PIECE) * 3;
    if (!at) {
      if (send && m) send(used.pop()!);
      used.push(new Float32Array(PIECE * 3));
    }
    const u = used[used.length - 1];
    u[at] = x;
    u[at + 1] = y;
    u[at + 2] = z;
    return m;
  };
  const vertex = (a: number): number => {
    const piece = (map[(a / PIECE) | 0] ??= new Int32Array(PIECE));
    const at = a % PIECE;
    return (piece[at] ||= fresh(v[a * 6] * k, v[a * 6 + 1] * k, v[a * 6 + 2] * k) + 1) - 1;
  };
  /** Cells looked at since the clock was: a triangle hundreds of metres wide asks thousands. */
  let looks = 0;
  const keep = (xa: number, ya: number, za: number, xb: number, yb: number, zb: number, xc: number, yc: number, zc: number): boolean => {
    if (Math.min(ya, yb, yc) > y1 + OVER || Math.max(ya, yb, yc) < y0 - UNDER) return false;
    if (near.has(cell(xa, za)) || near.has(cell(xb, zb)) || near.has(cell(xc, zc))) return true;
    // A big wall or floor may pass by people without a corner near them.
    const x0 = Math.min(xa, xb, xc);
    const x1 = Math.max(xa, xb, xc);
    const z0 = Math.min(za, zb, zc);
    const z1 = Math.max(za, zb, zc);
    if (x1 - x0 < CELL && z1 - z0 < CELL) return false;
    if ((x1 - x0) * (z1 - z0) > 4e5) return true;
    for (let x = x0; x <= x1 + CELL; x += CELL) for (let z = z0; z <= z1 + CELL; z += CELL) {
      looks++;
      if (near.has(cell(Math.min(x, x1), Math.min(z, z1)))) return true;
    }
    return false;
  };
  const corner = (m: number) => {
    const at = ni++ % PIECE;
    if (!at) {
      if (send && ni > 1) send(idx.pop()!);
      idx.push(new Uint32Array(PIECE));
    }
    idx[idx.length - 1][at] = m;
  };
  const panes: Uint32Array[] = [];
  let np = 0;
  const pane = (m: number) => {
    const at = np++ % PIECE;
    if (!at) panes.push(new Uint32Array(PIECE));
    panes[panes.length - 1][at] = m;
  };
  const doorParts = doors.flatMap((d, i) => (d ? [i] : []));
  const pb = level.partBounds;
  const inBox = (part: number, a: number) => {
    if (!pb) return false;
    for (let c = 0; c < 3; c++) if (v[a * 6 + c] < pb[part * 6 + c] - 1e-3 || v[a * 6 + c] > pb[part * 6 + 3 + c] + 1e-3) return false;
    return true;
  };
  // The door boxes by the cells they reach into: held against every box of the level, a triangle cost 50 looks.
  const doorsAt = new Map<number, number[]>();
  if (pb)
    for (const p of doorParts) {
      const [x0, x1] = [pb[p * 6] - 1e-3, pb[p * 6 + 3] + 1e-3].map((x) => Math.floor((x * k) / CELL));
      const [z0, z1] = [pb[p * 6 + 2] - 1e-3, pb[p * 6 + 5] + 1e-3].map((z) => Math.floor((z * k) / CELL));
      for (let x = x0; x <= x1; x++)
        for (let z = z0; z <= z1; z++) {
          const at = (x + 32768) * 65536 + (z + 32768);
          const list = doorsAt.get(at);
          if (list) list.push(p);
          else doorsAt.set(at, [p]);
        }
    }
  const structures = level.structureIndices ?? new Uint32Array(0);
  const sets: [Uint32Array, number, Uint32Array | null | undefined, boolean][] = [
    [level.indices, level.indices.length, level.partRuns?.ground, false],
    [structures, structures.length - (level.structureGlass ?? 0), level.partRuns?.structure, true],
  ];
  for (const [ix, count, runs, leaves] of sets) {
    let run = 0;
    for (let i = 0; i + 2 < count; i += 3) {
      if ((i % (LOOK * 3) === 0 && i) || looks > LOOKS) {
        looks = 0;
        if (due()) {
          yield;
          since = performance.now();
        }
      }
      const a = ix[i];
      const b = ix[i + 1];
      const c = ix[i + 2];
      const xa = v[a * 6] * k;
      const ya = v[a * 6 + 1] * k;
      const za = v[a * 6 + 2] * k;
      const xb = v[b * 6] * k;
      const yb = v[b * 6 + 1] * k;
      const zb = v[b * 6 + 2] * k;
      const xc = v[c * 6] * k;
      const yc = v[c * 6 + 1] * k;
      const zc = v[c * 6 + 2] * k;
      if (!keep(xa, ya, za, xb, yb, zb, xc, yc, zc)) continue;
      if (leaves && doorParts.length) {
        let part = -1;
        if (runs?.length) {
          const tri = i / 3;
          while (run * 2 + 1 < runs.length && runs[run * 2 + 1] <= tri) run++;
          part = runs[run * 2] ?? -1;
          if (part >= 0 && !doors[part]) part = -1;
        } else part = doorsAt.get(cell(xa, za))?.find((p) => inBox(p, a) && inBox(p, b) && inBox(p, c)) ?? -1;
        if (part >= 0) {
          const name = doors[part]!;
          const l = leafTris.get(name) ?? [];
          l.push(xa, ya, za, xb, yb, zb, xc, yc, zc);
          leafTris.set(name, l);
          continue;
        }
      }
      corner(vertex(a));
      corner(vertex(b));
      corner(vertex(c));
    }
  }
  for (let i = structures.length - (level.structureGlass ?? 0); i + 2 < structures.length; i += 3) {
    if (i % (LOOK * 3) === 0 || looks > LOOKS) {
      looks = 0;
      if (due()) {
        yield;
        since = performance.now();
      }
    }
    const [a, b, c] = [structures[i], structures[i + 1], structures[i + 2]];
    if (!keep(v[a * 6] * k, v[a * 6 + 1] * k, v[a * 6 + 2] * k, v[b * 6] * k, v[b * 6 + 1] * k, v[b * 6 + 2] * k, v[c * 6] * k, v[c * 6 + 1] * k, v[c * 6 + 2] * k)) continue;
    for (const q of [a, b, c]) pane(vertex(q));
  }
  // The placed structures, each in its finest shape at every place near the people.
  const p = level.plants;
  if (p) {
    let work = 0;
    const m = p.instances;
    for (let e = 0; e < p.entries; e++) {
      const kind = p.entryKind[e];
      if (kind < p.firstStructure) continue;
      const shape = p.kinds[kind].lods[0];
      const { vertices: sv, indices: si } = shape;
      const solid = si.length - (shape.glass ?? 0);
      const n = sv.length / 6;
      const w = new Float32Array(n * 3);
      const to = new Int32Array(n);
      for (let tree = p.entryFirst[e], end = tree + p.entryCount[e]; tree < end; tree++) {
        const o = tree * PLANT_FLOATS;
        for (let c = 0; c < n; c++) for (let r = 0; r < 3; r++) w[c * 3 + r] = (m[o + r * 4] * sv[c * 6] + m[o + r * 4 + 1] * sv[c * 6 + 1] + m[o + r * 4 + 2] * sv[c * 6 + 2] + m[o + r * 4 + 3]) * k;
        to.fill(-1);
        for (let i = 0; i + 2 < si.length; i += 3) {
          if (i % (LOOK * 3) === 0 && due()) {
            yield;
            since = performance.now();
          }
          const a = si[i];
          const b = si[i + 1];
          const c = si[i + 2];
          if (!keep(w[a * 3], w[a * 3 + 1], w[a * 3 + 2], w[b * 3], w[b * 3 + 1], w[b * 3 + 2], w[c * 3], w[c * 3 + 1], w[c * 3 + 2])) continue;
          for (const q of [a, b, c]) {
            if (to[q] < 0) to[q] = fresh(w[q * 3], w[q * 3 + 1], w[q * 3 + 2]);
            if (i < solid) corner(to[q]);
            else pane(to[q]);
          }
        }
        work += n + si.length;
        if (work >= LOOK) {
          work = 0;
          if (due()) {
            yield;
            since = performance.now();
          }
        }
      }
    }
  }
  return { vertices: used, vertexCount: nv, indices: idx, indexCount: ni, glass: panes, glassCount: np, leaves: [...leafTris].map(([name, t]) => ({ name, tris: Float32Array.from(t) })) };
}
