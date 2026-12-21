/**
 * A figure's surface made fine enough to paint heat on: every triangle of the
 * template cut into small ones (no edge longer than a set length), each
 * vertex with its place, its normal and its lit colour, and then the hits
 * splatted onto it as a Gaussian over the surface - the vehicle heatmap's
 * canvas.
 *
 * The figures are the viewer's own and only roughly the game's shape, so a
 * hit point is first moved onto the figure: to the nearest point of the
 * surface that faces the way the shot came from (a shot from below does not
 * land on the top of a wing). Its heat then spreads over the surface near
 * it, but not round a thin edge to the far side: a vertex whose normal
 * turns away from the hit's takes less of it.
 */

import { VertexBuffer, type Rgb, type Vec3 } from '../race/geometry';
import { LOCAL, placeFrame, type Template } from '../figures/kit';
import { MESH_STRIDE } from '../figures/instances';
import { fullHeat, triangleArea } from './heatScale';

export interface HeatMesh {
  /** Vertices: a triangle list, three a triangle. */
  count: number;
  pos: Float32Array;
  /** Unit normals, per vertex. */
  nrm: Float32Array;
  /** The lit colour without heat: r, g, b, a per vertex. */
  base: Float32Array;
  /** 1 for vertices of the template's fixed part (gun metal, tracks, glass), 0 for the painted body. */
  fixed: Uint8Array;
  min: Vec3;
  max: Vec3;
  /** The longest edge a triangle was cut to, m. */
  edge: number;
}

/** The paint a vehicle is shown in: a light neutral grey, so every colour of the ramp reads on it. */
export const BODY: Rgb = [0.66, 0.68, 0.7];

/**
 * The template cut fine: about `targetTriangles` triangles over its whole
 * surface (fewer where it is small), never a triangle cut more than `maxCut`
 * times along an edge. `shaded`: the colours lit by the scene's light, as
 * the view shows them; else the paint itself, for a picture that shades it
 * its own way (the flat sheet).
 */
export function heatMeshOf(t: Template, targetTriangles = 90_000, maxCut = 24, shaded = true): HeatMesh {
  return whole(heatMeshSteps(t, targetTriangles, maxCut, shaded));
}

/** `heatMeshOf` in steps: a game's own model takes a tenth of a second. */
export function* heatMeshSteps(t: Template, targetTriangles = 90_000, maxCut = 24, shaded = true): Steps<HeatMesh> {
  const lit = new VertexBuffer();
  if (shaded) {
    // The fixed vertices, then the team's, as one call writes them, some at a time.
    for (const own of ['fixed', 'team'] as const) {
      const d = t[own], normals = own === 'fixed' ? t.fixedN : t.teamN;
      for (let v = 0; v < d.length / 7; v += STEP_POINTS) {
        const part = { fixed: NO_VERTICES, team: NO_VERTICES, fixedN: undefined, teamN: undefined, [own]: d.subarray(v * 7, (v + STEP_POINTS) * 7), [`${own}N`]: normals?.subarray(v * 4, (v + STEP_POINTS) * 4) };
        placeFrame(lit, { ...t, ...part }, LOCAL, 1, BODY, 1);
        yield;
      }
    }
  } else {
    // The template frame is the mesh's: the same vertices placeFrame writes, in the same order, unlit.
    for (const [d, tint] of [[t.fixed, null], [t.team, BODY]] as const) {
      for (let i = 0; i < d.length; i += 7) {
        const k = tint ?? [1, 1, 1];
        lit.vertex(d[i], d[i + 1], d[i + 2], k[0] * d[i + 3], k[1] * d[i + 4], k[2] * d[i + 5], d[i + 6]);
      }
    }
  }
  const src = lit.data;
  const n = lit.count;
  // The template's normals, in the order `placeFrame` writes: fixed, then team.
  const fixedCount = t.fixed.length / 7;
  const normals = new Float32Array(n * 3);
  const put = (from: Float32Array | undefined, at: number, count: number) => {
    for (let i = 0; i < count; i++) {
      if (from) {
        normals[(at + i) * 3] = from[i * 4];
        normals[(at + i) * 3 + 1] = from[i * 4 + 1];
        normals[(at + i) * 3 + 2] = from[i * 4 + 2];
      }
    }
  };
  put(t.fixedN, 0, fixedCount);
  put(t.teamN, fixedCount, n - fixedCount);
  yield;

  // The surface's area, for the edge length that gives about the target count.
  let area = 0;
  for (let v = 0; v + 2 < n; v += 3) area += triArea(src, v);
  let edge = Math.max(0.01, Math.sqrt((4 * area) / (Math.sqrt(3) * Math.max(1000, targetTriangles))));

  // How many cuts each triangle needs, so the arrays are made once at their size. Long thin triangles (a
  // hull's side) cut by their longest edge make far more than their area says: the edge grows until the
  // count is near the target.
  const cuts = new Uint8Array(n / 3);
  let total = 0;
  for (let round = 0; round < 6; round++) {
    yield;
    total = 0;
    for (let v = 0, tri = 0; v + 2 < n; v += 3, tri++) {
      const longest = Math.max(dist(src, v, v + 1), dist(src, v + 1, v + 2), dist(src, v + 2, v));
      const c = Math.min(maxCut, Math.max(1, Math.ceil(longest / edge)));
      cuts[tri] = c;
      total += c * c * 3;
    }
    if (total / 3 <= Math.max(targetTriangles, n / 3) * 1.5) break;
    edge *= Math.sqrt(total / 3 / targetTriangles);
  }
  const pos = new Float32Array(total * 3);
  const nrm = new Float32Array(total * 3);
  const base = new Float32Array(total * 4);
  const fixed = new Uint8Array(total);
  let o = 0;
  const p0: number[] = [0, 0, 0];
  const corner = (v0: number, a: number, b: number, c: number, isFixed: number, face: Vec3) => {
    // Barycentric a, b, c of the corners v0, v0+1, v0+2.
    for (let k = 0; k < 3; k++) {
      p0[k] = src[v0 * 7 + k] * a + src[(v0 + 1) * 7 + k] * b + src[(v0 + 2) * 7 + k] * c;
      pos[o * 3 + k] = p0[k];
    }
    let nx = 0, ny = 0, nz = 0;
    for (let j = 0; j < 3; j++) {
      const w = j === 0 ? a : j === 1 ? b : c;
      nx += normals[(v0 + j) * 3] * w;
      ny += normals[(v0 + j) * 3 + 1] * w;
      nz += normals[(v0 + j) * 3 + 2] * w;
    }
    let l = Math.hypot(nx, ny, nz);
    if (l < 1e-6) {
      nx = face[0];
      ny = face[1];
      nz = face[2];
      l = 1;
    }
    nrm[o * 3] = nx / l;
    nrm[o * 3 + 1] = ny / l;
    nrm[o * 3 + 2] = nz / l;
    for (let k = 0; k < 4; k++) base[o * 4 + k] = src[v0 * 7 + 3 + k] * a + src[(v0 + 1) * 7 + 3 + k] * b + src[(v0 + 2) * 7 + 3 + k] * c;
    fixed[o] = isFixed;
    o++;
  };
  const face: Vec3 = [0, 1, 0];
  let next = STEP_POINTS;
  yield;
  for (let v = 0, tri = 0; v + 2 < n; v += 3, tri++) {
    if (o > next) {
      next = o + STEP_POINTS;
      yield;
    }
    faceNormal(src, v, face);
    const isFixed = v < fixedCount ? 1 : 0;
    const c = cuts[tri];
    // The triangle's grid of c x c small ones: rows i (from corner 0 towards 1), steps j along each row.
    for (let i = 0; i < c; i++) {
      for (let j = 0; j < c - i; j++) {
        const b0 = i / c, c0 = j / c;
        const b1 = (i + 1) / c, c1 = (j + 1) / c;
        corner(v, 1 - b0 - c0, b0, c0, isFixed, face);
        corner(v, 1 - b1 - c0, b1, c0, isFixed, face);
        corner(v, 1 - b0 - c1, b0, c1, isFixed, face);
        if (j < c - i - 1) {
          corner(v, 1 - b1 - c0, b1, c0, isFixed, face);
          corner(v, 1 - b1 - c1, b1, c1, isFixed, face);
          corner(v, 1 - b0 - c1, b0, c1, isFixed, face);
        }
      }
    }
  }
  return { count: o, pos: pos.subarray(0, o * 3), nrm: nrm.subarray(0, o * 3), base: base.subarray(0, o * 4), fixed: fixed.subarray(0, o), min: [...t.min], max: [...t.max], edge };
}

function dist(d: Float32Array, a: number, b: number): number {
  return Math.hypot(d[a * 7] - d[b * 7], d[a * 7 + 1] - d[b * 7 + 1], d[a * 7 + 2] - d[b * 7 + 2]);
}

function triArea(d: Float32Array, v: number): number {
  const ux = d[(v + 1) * 7] - d[v * 7], uy = d[(v + 1) * 7 + 1] - d[v * 7 + 1], uz = d[(v + 1) * 7 + 2] - d[v * 7 + 2];
  const wx = d[(v + 2) * 7] - d[v * 7], wy = d[(v + 2) * 7 + 1] - d[v * 7 + 1], wz = d[(v + 2) * 7 + 2] - d[v * 7 + 2];
  return 0.5 * Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx);
}

function faceNormal(d: Float32Array, v: number, out: Vec3): void {
  const ux = d[(v + 1) * 7] - d[v * 7], uy = d[(v + 1) * 7 + 1] - d[v * 7 + 1], uz = d[(v + 1) * 7 + 2] - d[v * 7 + 2];
  const wx = d[(v + 2) * 7] - d[v * 7], wy = d[(v + 2) * 7 + 1] - d[v * 7 + 1], wz = d[(v + 2) * 7 + 2] - d[v * 7 + 2];
  const x = uy * wz - uz * wy, y = uz * wx - ux * wz, z = ux * wy - uy * wx;
  const l = Math.hypot(x, y, z) || 1;
  out[0] = x / l;
  out[1] = y / l;
  out[2] = z / l;
}

/** Work the page does a slice a frame (`data/slices.ts`): on a vehicle of 400,000 vertices the heat takes tens of milliseconds to a second. */
export type Steps<T> = Generator<void, T, void>;
/** Points put into a grid, and vertices or cells looked at, between two yields: well under a millisecond. */
const STEP_POINTS = 4096;
/** Pairs of a hit and a vertex weighed between two yields. */
const STEP_WORK = 20_000;
const NO_VERTICES = new Float32Array(0);

/** Steps run to their end at once. */
export function whole<T>(g: Steps<T>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** A uniform grid over points, for the near ones of a place: each cell's points in one run of `order`. */
class Grid {
  /** Each cell with points: its number, by which `start` says where its run in `order` begins (and ends: the next one's). */
  private readonly cells = new Map<number, number>();
  order = new Uint32Array(0);
  private start = new Uint32Array(1);
  constructor(readonly cell: number) {}

  /** The grid over `count` points, in steps. */
  static *of(pts: Float32Array, count: number, cell: number): Steps<Grid> {
    const g = new Grid(cell);
    const at = new Uint32Array(count);
    const sizes: number[] = [];
    for (let i = 0; i < count; i++) {
      if (i % STEP_POINTS === STEP_POINTS - 1) yield;
      const k = g.key(Math.floor(pts[i * 3] / cell), Math.floor(pts[i * 3 + 1] / cell), Math.floor(pts[i * 3 + 2] / cell));
      let c = g.cells.get(k);
      if (c === undefined) {
        g.cells.set(k, (c = sizes.length));
        sizes.push(0);
      }
      at[i] = c;
      sizes[c]++;
    }
    yield;
    const start = (g.start = new Uint32Array(sizes.length + 1));
    for (let c = 0; c < sizes.length; c++) start[c + 1] = start[c] + sizes[c];
    const next = start.slice();
    g.order = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
      if (i % (STEP_POINTS * 8) === 0) yield;
      g.order[next[at[i]]++] = i;
    }
    return g;
  }

  private key(x: number, y: number, z: number): number {
    return ((x + 512) * 1024 + (y + 512)) * 1024 + (z + 512);
  }

  /** The runs of `order` (first, end, pairs into `out`) with every point within `r` cells of the cell of (x, y, z); how many numbers. */
  near(x: number, y: number, z: number, r: number, out: number[]): number {
    const cx = Math.floor(x / this.cell), cy = Math.floor(y / this.cell), cz = Math.floor(z / this.cell);
    let n = 0;
    for (let a = cx - r; a <= cx + r; a++)
      for (let b = cy - r; b <= cy + r; b++) {
        const row = this.key(a, b, cz);
        for (let c = -r; c <= r; c++) {
          const i = this.cells.get(row + c);
          if (i === undefined) continue;
          out[n++] = this.start[i];
          out[n++] = this.start[i + 1];
        }
      }
    return n;
  }

  /** Calls `fn` with every point in the cells exactly `r` from the one of (x, y, z): each is more than `r - 1` cells away. */
  shell(x: number, y: number, z: number, r: number, fn: (i: number) => void): void {
    const cx = Math.floor(x / this.cell), cy = Math.floor(y / this.cell), cz = Math.floor(z / this.cell);
    for (let a = -r; a <= r; a++)
      for (let b = -r; b <= r; b++) {
        const side = Math.abs(a) === r || Math.abs(b) === r;
        for (let c = -r; c <= r; c += side || r === 0 ? 1 : 2 * r) {
          const i = this.cells.get(this.key(cx + a, cy + b, cz + c));
          if (i !== undefined) for (let k = this.start[i]; k < this.start[i + 1]; k++) fn(this.order[k]);
        }
      }
  }
}

/** A hit as the surface takes it: where it landed on the figure, the normal there, how much it counts. */
export interface Splat {
  p: Vec3;
  /** The surface normal at the point, or null when the hit was too far from the figure to move onto it. */
  n: Vec3 | null;
  weight: number;
}

/**
 * Moves each hit onto the surface: the nearest vertex within `reach` whose
 * normal does not face along the shot (it was hit from outside), else the
 * nearest at all; a hit further than `reach` from the figure keeps its place.
 * A hit with a `tag` goes only onto vertices of that tag in `tags` (a body
 * part: a point the game says is on the arm stays on the figure's arm).
 */
export function snapHits(mesh: HeatMesh, hits: Landed[], reach: number, tags?: Uint8Array | null): Splat[] {
  return whole(snapSteps(mesh, hits, reach, tags));
}

/** The cells a mesh's vertices are kept in to find the ones near a hit. */
export const snapCell = (mesh: HeatMesh, reach: number): number => Math.max(mesh.edge * 2, reach / 12);

/** A hit to be put on the surface: its point, its way in, its weight, the body region it has to lie on. */
export interface Landed {
  p: Vec3;
  dir: Vec3 | null;
  weight: number;
  tag?: number;
}

/** `snapHits` in steps. */
export function* snapSteps(mesh: HeatMesh, hits: Landed[], reach: number, tags?: Uint8Array | null): Steps<Splat[]> {
  if (!hits.length || mesh.count === 0) return [];
  const cell = snapCell(mesh, reach);
  const grid = yield* gridOf(mesh, cell);
  const rings = Math.max(1, Math.ceil(reach / cell));
  const out: Splat[] = [];
  let looked = 0;
  for (const h of hits) {
    let best = -1;
    let bestScore = Infinity;
    const [x, y, z] = h.p;
    const tag = tags && h.tag !== undefined ? h.tag : -1;
    // Outwards from the point, until no vertex further out can be nearer than the one found.
    const last = tag >= 0 ? rings * 2 : rings;
    const look = (i: number) => {
      looked++;
      if (tag >= 0 && tags![i] !== tag) return;
      const ex = mesh.pos[i * 3] - x, ey = mesh.pos[i * 3 + 1] - y, ez = mesh.pos[i * 3 + 2] - z;
      const d = Math.hypot(ex, ey, ez);
      if (d > (tag >= 0 ? reach * 2 : reach)) return;
      let score = d;
      if (h.dir) {
        // A surface facing along the shot is its far side: only taken when nothing else is near.
        const facing = mesh.nrm[i * 3] * h.dir[0] + mesh.nrm[i * 3 + 1] * h.dir[1] + mesh.nrm[i * 3 + 2] * h.dir[2];
        if (facing > 0.1) score += reach;
      }
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    };
    for (let r = 0; r <= last && bestScore > (r - 1) * cell; r++) {
      grid.shell(x, y, z, r, look);
      looked += r * r;
      if (looked > STEP_WORK) {
        looked = 0;
        yield;
      }
    }
    if (best < 0) out.push({ p: [x, y, z], n: null, weight: h.weight });
    else
      out.push({
        p: [mesh.pos[best * 3], mesh.pos[best * 3 + 1], mesh.pos[best * 3 + 2]],
        n: [mesh.nrm[best * 3], mesh.nrm[best * 3 + 1], mesh.nrm[best * 3 + 2]],
        weight: h.weight,
      });
  }
  return out;
}

const grids = new WeakMap<HeatMesh, Map<number, Grid>>();

/** A mesh's vertices in cells of `cell`, kept with the mesh. */
function* gridOf(mesh: HeatMesh, cell: number): Steps<Grid> {
  let byCell = grids.get(mesh);
  if (!byCell) grids.set(mesh, (byCell = new Map()));
  const key = Math.round(cell * 1e4);
  let g = byCell.get(key);
  if (!g) byCell.set(key, (g = yield* Grid.of(mesh.pos, mesh.count, cell)));
  return g;
}

/**
 * Each vertex's heat: the sum over the splats of weight x a Gaussian of the
 * distance (`sigma` m), times how far the vertex's normal agrees with the
 * splat's (none past a right angle), so heat stays on the side it landed on.
 */
export function splatHeat(mesh: HeatMesh, splats: Splat[], sigma: number): Float32Array {
  return whole(splatSteps(mesh, splats, sigma));
}

/**
 * `splatHeat` in steps. Few splats go through the vertices near each (the grid `snapHits` has made already), many
 * have each vertex go through the splats near it: whichever looks at fewer cells.
 */
export function* splatSteps(mesh: HeatMesh, splats: Splat[], sigma: number, cell = 0): Steps<Float32Array> {
  const heat = new Float32Array(mesh.count);
  if (!splats.length) return heat;
  const cut = 3 * sigma, cut2 = cut * cut;
  const inv = 1 / (2 * sigma * sigma);
  const { pos, nrm } = mesh;
  // The splats flat: point, normal (nothing: 0), weight.
  const n = splats.length;
  const s = new Float32Array(n * 7);
  splats.forEach((x, i) => s.set([...x.p, ...(x.n ?? [0, 0, 0]), x.weight], i * 7));
  const runs: number[] = [];
  /** What splat `i` gives vertex `v`: full on the side it landed on, fading out to nothing at a right angle and beyond. */
  const of = (i: number, v: number): number => {
    const o = i * 7, q = v * 3;
    const ex = pos[q] - s[o], ey = pos[q + 1] - s[o + 1], ez = pos[q + 2] - s[o + 2];
    const d2 = ex * ex + ey * ey + ez * ez;
    if (d2 > cut2) return 0;
    const nx = s[o + 3], ny = s[o + 4], nz = s[o + 5];
    let w = s[o + 6];
    if (nx !== 0 || ny !== 0 || nz !== 0) {
      const agree = nrm[q] * nx + nrm[q + 1] * ny + nrm[q + 2] * nz;
      if (agree <= 0) return 0;
      if (agree < 0.5) w *= agree * 2;
    }
    return w * Math.exp(-d2 * inv);
  };
  const rings = cell > 0 ? Math.ceil(cut / cell) : 0;
  let work = 0;
  if (rings && n * (2 * rings + 1) ** 3 < mesh.count * 27) {
    const near = yield* gridOf(mesh, cell);
    for (let i = 0; i < n; i++) {
      const m = near.near(s[i * 7], s[i * 7 + 1], s[i * 7 + 2], rings, runs);
      for (let r = 0; r < m; r += 2) {
        for (let k = runs[r]; k < runs[r + 1]; k++) {
          const v = near.order[k];
          heat[v] += of(i, v);
        }
        work += runs[r + 1] - runs[r] + 8;
      }
      if (work > STEP_WORK) {
        work = 0;
        yield;
      }
    }
    return heat;
  }
  const pts = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) pts[i * 3 + a] = s[i * 7 + a];
  const grid = yield* Grid.of(pts, n, cut);
  for (let v = 0; v < mesh.count; v++) {
    const m = grid.near(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2], 1, runs);
    let sum = 0;
    for (let r = 0; r < m; r += 2) {
      for (let k = runs[r]; k < runs[r + 1]; k++) sum += of(grid.order[k], v);
      work += runs[r + 1] - runs[r];
    }
    heat[v] = sum;
    work += 27;
    if (work > STEP_WORK) {
      work = 0;
      yield;
    }
  }
  return heat;
}

/** The heat that fills the ramp (`heatScale.ts`): one hot spot does not dim the rest. */
export function autoSaturation(heat: Float32Array, mesh: Pick<HeatMesh, 'count' | 'pos'>): number {
  return Math.max(1e-6, fullHeat(mesh.count, (i) => heat[i], (i) => ((i -= i % 3), triangleArea(mesh.pos, i * 3, i * 3 + 3, i * 3 + 6))) || 1);
}

/** Where the heat's own light comes from, in the figure's frame (it stands unturned at the origin). */
const LIGHT: Vec3 = (() => {
  const l: Vec3 = [0.35, 0.85, 0.4];
  const n = Math.hypot(...l);
  return [l[0] / n, l[1] / n, l[2] / n];
})();

/** A colour ramp sampled at 0..1: r, g, b, a in 0..1 (the heatmap's own LUT row 0, RGBA8). */
export type Ramp = (t: number, out: number[]) => void;

export function rampOfLut(lut: Uint8Array, width = 256): Ramp {
  return (t, out) => {
    const i = Math.max(0, Math.min(width - 1, Math.round(t * (width - 1)))) * 4;
    out[0] = lut[i] / 255;
    out[1] = lut[i + 1] / 255;
    out[2] = lut[i + 2] / 255;
    out[3] = lut[i + 3] / 255;
  };
}

/**
 * The mesh's colours with the heat on them: the ramp at heat / saturation,
 * laid over the lit paint by the ramp's own opacity (the low end of a
 * heatmap ramp is clear, so cold metal shows as metal). The heat is not
 * shaded: it reads as the same value from every side.
 */
export function paint(mesh: HeatMesh, heat: Float32Array, saturation: number, ramp: Ramp, out: VertexBuffer, offset: Vec3 = [0, 0, 0]): void {
  const { pos } = mesh, c = [0, 0, 0, 0], at = painter(mesh, heat, saturation, ramp);
  for (let v = 0; v < mesh.count; v++) {
    at(v, c);
    out.vertex(pos[v * 3] + offset[0], pos[v * 3 + 1] + offset[1], pos[v * 3 + 2] + offset[2], c[0], c[1], c[2], c[3]);
  }
}

/** `paint` in steps, as the vertices of a figure mesh (`figures/instances.ts`), lifted by `lift`. */
export function* paintMeshSteps(mesh: HeatMesh, heat: Float32Array, saturation: number, ramp: Ramp, lift: number): Steps<Float32Array> {
  const { pos } = mesh, c = [0, 0, 0, 0], at = painter(mesh, heat, saturation, ramp);
  const out = new Float32Array(mesh.count * MESH_STRIDE);
  for (let v = 0; v < mesh.count; v++) {
    if (v % STEP_POINTS === STEP_POINTS - 1) yield;
    at(v, c);
    const o = v * MESH_STRIDE;
    out[o] = pos[v * 3];
    out[o + 1] = pos[v * 3 + 1] + lift;
    out[o + 2] = pos[v * 3 + 2];
    out[o + 3] = c[0];
    out[o + 4] = c[1];
    out[o + 5] = c[2];
    out[o + 6] = c[3];
  }
  return out;
}

/** Writes a vertex's colour (r, g, b, a) with its heat on it. */
function painter(mesh: HeatMesh, heat: Float32Array, saturation: number, ramp: Ramp): (v: number, out: number[]) => void {
  const c = [0, 0, 0, 0];
  const inv = saturation > 0 ? 1 / saturation : 0;
  const { base, nrm } = mesh;
  return (v, out) => {
    let r = base[v * 4], g = base[v * 4 + 1], b = base[v * 4 + 2];
    const h = heat[v] * inv;
    if (h > 1e-4) {
      ramp(Math.min(1, h), c);
      // Even the faintest heat shows a little, so a single hit is never lost on the paint.
      const a = Math.max(c[3], Math.min(1, h * 6) * 0.35);
      // A little of the light on the heat too, so a hot surface keeps its form.
      const lit = 0.72 + 0.28 * Math.max(0, nrm[v * 3] * LIGHT[0] + nrm[v * 3 + 1] * LIGHT[1] + nrm[v * 3 + 2] * LIGHT[2]);
      r = r * (1 - a) + c[0] * lit * a;
      g = g * (1 - a) + c[1] * lit * a;
      b = b * (1 - a) + c[2] * lit * a;
    }
    out[0] = r;
    out[1] = g;
    out[2] = b;
    out[3] = base[v * 4 + 3];
  };
}
