/**
 * Mesh figures: a figure taken from a free 3D model (CC0, public domain or
 * CC BY; never one taken from a game) where it is truer than the one built
 * from a spec - remeshed, simplified to a few thousand triangles, scaled to
 * the published size and stored compactly in `meshes/` (`MeshFigureData`).
 *
 * A mesh figure is a template like any built one, so it is placed, lit,
 * outlined, turned and charred the same way: the hull, turret and gun are
 * parts of their own, the turret turning about its ring's centre and the gun
 * raising about its trunnion; the running gear is the fixed track colour and
 * the rest the team's; a propeller gets the faint disc the built aircraft
 * have; the coarse and far builds are decimated copies stored beside it.
 * Decoding and the normals take a few milliseconds a figure, done in the
 * model worker (`modelWorker.ts`) like any other build.
 */

import type { Frame3, Rgb, Vec3 } from '../race/geometry';
import { atDetail, COARSE, FAR, finish, into, joint, newKit, PAINT, type Anchor, type FigBuffer, type Kit, type Template } from './kit';
import { lodCounts, lodWords } from './figurepackBin';
import { Mesh } from './mesh';
import { ring } from './parts';
import { lodFromPx } from './detail';

/** One part of a mesh figure: the hull (no joint), a turret (`yaw`) or a gun (`pitch` on the turret `parent`). */
export interface MeshPart {
  name: string;
  /** A turret's ring centre, a gun's trunnion; template frame, metres. */
  pivot: Vec3;
  joint?: 'yaw' | 'pitch' | 'spin' | 'gear';
  /** A spinning part's shaft and turns (radians a second at full power). */
  axis?: Vec3;
  rate?: number;
  /** The joint (index among the jointed parts) a gun rides on. */
  parent?: number;
  /** A turret's yaw as built, radians, right positive: PI for a ship's after turret (default 0). */
  rest?: number;
  /** The team colour's shade on this part (default `HULL_TONE`). */
  tone?: number;
  /** Running gear: the whole part in the track colour. */
  track?: boolean;
}

export interface MeshFigureData {
  anchor: Anchor;
  /** The box the 16-bit positions span: min x, y, z, max x, y, z. */
  box: number[];
  parts: MeshPart[];
  /** Running gear: hull triangles below `top` and further out than `inner` from the middle are track. */
  gear?: { top: number; inner: number };
  /** A propeller's hub and diameter: drawn as the faint disc of a turning propeller (the blades are in the mesh). */
  prop?: { at: Vec3; diameter: number };
  /** Crease angle for the normals, degrees. */
  crease?: number;
  /** The body's box without its thin parts (antennas): the figure's bounds where they would stand far off the body. */
  bounds?: number[];
  /**
   * `built`: a hybrid - the built figure's hull and running gear (its road wheels, return rollers and track, which a
   * few thousand triangles of a free model lose) with this model's turret and gun, set on the built turret's ring;
   * the packed hull part is then empty.
   */
  hull?: 'built';
  /**
   * A hybrid's turret: on the built turret's ring (default), or `own` - where the model has it, as both are scaled
   * to the published size about the hull's middle (when the built ring sits off the model's, by the overall length).
   */
  ring?: 'own';
  /**
   * Full, coarse and far builds, base64: u16 part count, per part u16 vertex and triangle counts (two words for the
   * triangles when the part count carries `WIDE_COUNTS`), then per part its
   * positions (u16 x, y, z over `box`) and triangles (u16 vertex indices). A local figure pack's figures arrive as
   * the 16-bit words themselves (`figurepackBin.ts`).
   */
  lods: (string | Uint16Array)[];
}

/** The team colour's shade on a mesh figure's body, as on a built hull. */
export const HULL_TONE = 0.86;
/** Crease angle for a mesh figure's normals, degrees: wider than a built figure's, as a remeshed surface's facets are small. */
const CREASE = 65;
/** A frame for `ring` that stands a disc upright, facing forward (as in `air.ts`). */
const FACING_FORWARD: Frame3 = {
  o: [0, 0, 0],
  f: [0, 1, 0],
  r: [0, 0, 1],
  u: [1, 0, 0],
};

/** The parts of one level of detail: positions in metres and triangles, per part. */
export function decodeLod(m: MeshFigureData, lod: number): { p: Float32Array; idx: Uint16Array }[] {
  const d = lodWords(m.lods[lod]);
  const c = lodCounts(d);
  if (!c) return [];
  let o = c.start;
  const out: { p: Float32Array; idx: Uint16Array }[] = [];
  const b = m.box;
  for (let i = 0; i < c.nv.length; i++) {
    const nv = c.nv[i];
    const nt = c.nt[i];
    const p = new Float32Array(nv * 3);
    for (let v = 0; v < nv * 3; v++) {
      const a = v % 3;
      p[v] = b[a] + (d[o + v] / 65535) * (b[a + 3] - b[a]);
    }
    o += nv * 3;
    out.push({ p, idx: d.slice(o, o + nt * 3) });
    o += nt * 3;
  }
  return out;
}

/** The built figure's hull triangles (every vertex on no joint: hull and running gear), copied with their paint and normals. */
function copyHull(k: Kit, t: Template): void {
  into(k, -1);
  copyFree(k.team, t.team, t.teamN, t.teamJ);
  copyFree(k.fixed, t.fixed, t.fixedN, t.fixedJ);
}

function copyFree(dst: FigBuffer, d: Float32Array, n: Float32Array | undefined, jn: Uint8Array | undefined): void {
  for (let v = 0; v + 2 < d.length / 7; v += 3) {
    if (jn && (jn[v] || jn[v + 1] || jn[v + 2])) continue;
    for (let i = v; i < v + 3; i++) {
      const o = i * 7;
      const q = i * 4;
      dst.vn([d[o], d[o + 1], d[o + 2]], n ? [n[q], n[q + 1], n[q + 2]] : [0, 0, 0], [d[o + 3], d[o + 4], d[o + 5]], d[o + 6], n ? n[q + 3] : 0);
    }
  }
}

/**
 * The built hull's top under a turret (its x, z box shrunk to the middle half, moved by `shift`): where a hybrid's
 * turret, cut at the model's deck, is set down, so it neither floats nor sinks on a hull of another height.
 */
function deckUnder(t: Template, p: Float32Array, shift: Vec3): number {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let v = 0; v < p.length; v += 3) {
    x0 = Math.min(x0, p[v]);
    x1 = Math.max(x1, p[v]);
    z0 = Math.min(z0, p[v + 2]);
    z1 = Math.max(z1, p[v + 2]);
  }
  const cx = (x0 + x1) / 2 + shift[0];
  const cz = (z0 + z1) / 2 + shift[2];
  const hx = (x1 - x0) / 4;
  const hz = (z1 - z0) / 4;
  let deck = -Infinity;
  const d = t.team;
  for (let v = 0; v < d.length / 7; v++) {
    if (t.teamJ?.[v]) continue;
    if (Math.abs(d[v * 7] - cx) < hx && Math.abs(d[v * 7 + 2] - cz) < hz) deck = Math.max(deck, d[v * 7 + 1]);
  }
  return Number.isFinite(deck) ? deck : t.joints?.find((q) => q.kind === 'yaw')?.pivot[1] ?? 0;
}

/**
 * Which triangles to draw: of the triangles on the same three corners (a game model's double-sided faces, drawn
 * once each way round; repeats), only the one facing most away from the part's middle. Both drawn, they would fight
 * for the same pixels (figures are drawn without culling), the one facing in lit as if it faced away: the hatched,
 * dark patches over a model's double-sided plates.
 */
export function singleSided(p: Float32Array, idx: ArrayLike<number>): Uint8Array {
  const nt = Math.floor(idx.length / 3);
  const keep = new Uint8Array(nt).fill(1);
  // Corners by position: a model may repeat a corner under other indices.
  const at = new Map<string, number>();
  const id = new Int32Array(p.length / 3);
  let mx = 0, my = 0, mz = 0;
  for (let v = 0; v < id.length; v++) {
    const k = `${p[v * 3]},${p[v * 3 + 1]},${p[v * 3 + 2]}`;
    let i = at.get(k);
    if (i === undefined) at.set(k, (i = at.size));
    id[v] = i;
    mx += p[v * 3];
    my += p[v * 3 + 1];
    mz += p[v * 3 + 2];
  }
  const n = Math.max(1, id.length);
  mx /= n;
  my /= n;
  mz /= n;
  const N = at.size + 1;
  const first = new Map<number, number>();
  const facing = (t: number): number => {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    return nx * ((p[a] + p[b] + p[c]) / 3 - mx) + ny * ((p[a + 1] + p[b + 1] + p[c + 1]) / 3 - my) + nz * ((p[a + 2] + p[b + 2] + p[c + 2]) / 3 - mz);
  };
  for (let t = 0; t < nt; t++) {
    const s = [id[idx[t * 3]], id[idx[t * 3 + 1]], id[idx[t * 3 + 2]]].sort((x, y) => x - y);
    const key = (s[0] * N + s[1]) * N + s[2];
    const o = first.get(key);
    if (o === undefined) {
      first.set(key, t);
      continue;
    }
    // A twin: the one facing outwards stays.
    if (facing(t) > facing(o)) {
      keep[o] = 0;
      first.set(key, t);
    } else keep[t] = 0;
  }
  return keep;
}

function buildLod(m: MeshFigureData, lod: number, base?: Template): Template {
  const k = newKit();
  const parts = decodeLod(m, lod);
  const joints: number[] = [];
  // A hybrid: the built hull, and this model's turret moved onto the built turret's ring.
  const hybrid = m.hull === 'built' && base !== undefined;
  const shift: Vec3 = [0, 0, 0];
  if (hybrid) {
    copyHull(k, base);
  }
  const ti = m.parts.findIndex((q) => q.joint === 'yaw');
  if (hybrid && ti >= 0) {
    const own = m.parts[ti].pivot;
    const ringOf = base.joints?.find((q) => q.kind === 'yaw' && q.parent < 0);
    if (ringOf && m.ring !== 'own') {
      shift[0] = ringOf.pivot[0] - own[0];
      shift[2] = ringOf.pivot[2] - own[2];
    }
    shift[1] = deckUnder(base, parts[ti].p, shift) - own[1];
  }
  m.parts.forEach((part, i) => {
    if (hybrid && !part.joint) return;
    let j = -1;
    if (part.joint) {
      const parent = part.parent !== undefined ? (joints[part.parent] ?? -1) : -1;
      j = joint(k, {
        kind: part.joint,
        pivot: [part.pivot[0] + shift[0], part.pivot[1] + shift[1], part.pivot[2] + shift[2]],
        parent,
        rest: part.rest ?? 0,
        ...(part.joint === 'pitch' ? { pitch: 0 } : {}),
        ...(part.joint === 'spin' ? { axis: part.axis ?? [1, 0, 0], rate: part.rate ?? 0 } : {}),
      });
      joints.push(j);
    }
    into(k, j);
    const { p, idx } = parts[i];
    if (!idx.length) return;
    const tone = part.tone ?? HULL_TONE;
    const body: Rgb = [tone, tone, tone];
    const team = new Mesh();
    const fixed = new Mesh();
    for (let v = 0; v < p.length; v += 3) {
      const at: Vec3 = [p[v] + shift[0], p[v + 1] + shift[1], p[v + 2] + shift[2]];
      team.v(at, body);
      fixed.v(at, PAINT.track);
    }
    const gear = !part.joint ? m.gear : undefined;
    const keep = singleSided(p, idx);
    for (let t = 0; t < idx.length; t += 3) {
      if (!keep[t / 3]) continue;
      const a = idx[t],
        b = idx[t + 1],
        c = idx[t + 2];
      const dst = part.track || (gear && (p[a * 3 + 1] + p[b * 3 + 1] + p[c * 3 + 1]) / 3 < gear.top && Math.abs(p[a * 3 + 2] + p[b * 3 + 2] + p[c * 3 + 2]) / 3 > gear.inner) ? fixed : team;
      dst.tri(a, b, c);
    }
    const crease = m.crease ?? CREASE;
    if (team.idx.length) team.emit(k.team, { crease, wound: true });
    if (fixed.idx.length) fixed.emit(k.fixed, { crease, wound: true });
  });
  into(k, -1);
  if (m.prop) ring(k.fixed, FACING_FORWARD, m.prop.at[1], m.prop.at[2], m.prop.at[0] - 0.02, m.prop.diameter / 2, PAINT.rotor, 0.18, 28);
  return finish(k, m.anchor);
}

/**
 * Above this many triangles a model's finest build is not made with the figure (`fine`): a game's full-detail model
 * is hundreds of thousands of triangles, tens of megabytes as a mesh, and a recording draws dozens of models.
 */
export const FINE_EAGER_TRIS = 50_000;

/** Triangles in a build of a mesh figure, from its counts alone. */
export function lodTriangles(m: MeshFigureData, lod: number): number {
  const c = m.lods[lod] === undefined ? null : lodCounts(lodWords(m.lods[lod]));
  return c ? c.nt.reduce((s, n) => s + n, 0) : 0;
}

/** Whether a mesh figure's finest build waits until it is asked for (`buildMeshFigure`). */
export function finestDeferred(m: MeshFigureData): boolean {
  return m.hull !== 'built' && m.lods.length >= 3 && lodTriangles(m, 0) > FINE_EAGER_TRIS;
}

/** A mesh figure's finest build on its own (`fine` of a deferred one), with the figure's bounds. */
export function buildMeshFine(m: MeshFigureData): Template {
  const t = buildLod(m, 0);
  if (m.bounds?.length === 6 && m.bounds.every(Number.isFinite)) {
    t.min = [m.bounds[0], m.bounds[1], m.bounds[2]];
    t.max = [m.bounds[3], m.bounds[4], m.bounds[5]];
  }
  return t;
}

/**
 * A mesh figure's template, its coarse and far builds made when first asked for, with the full one's bounds. A
 * hybrid (`hull: 'built'`) takes its hull from `built` (the catalogue's own builder for the name), level by level.
 * A full-detail model (`finestDeferred`) is its second build, which is also its coarse one, with its finest as
 * `fine`, made when first asked for.
 */
export function buildMeshFigure(m: MeshFigureData, built?: () => Template): Template {
  if (finestDeferred(m)) {
    const t = buildMeshFine({ ...m, lods: [m.lods[1]] });
    let f: Template | undefined;
    let fine: Template | undefined;
    t.coarse = () => t;
    t.far = () => {
      if (!f) {
        f = atDetail(FAR, () => buildLod(m, 2));
        f.min = t.min;
        f.max = t.max;
      }
      return f;
    };
    t.fine = () => {
      if (!fine) {
        fine = buildMeshFine(m);
        fine.min = t.min;
        fine.max = t.max;
      }
      return fine;
    };
    // Its second build drawn only where its triangles pay, its finest likewise (`detail.ts` `lodFromPx`).
    t.farFromPx = lodFromPx(lodTriangles(m, 1));
    t.fineFromPx = lodFromPx(lodTriangles(m, 0));
    return t;
  }
  const base = m.hull === 'built' && built ? built() : undefined;
  const t = buildLod(m, 0, base);
  if (m.bounds?.length === 6 && m.bounds.every(Number.isFinite)) {
    t.min = [m.bounds[0], m.bounds[1], m.bounds[2]];
    t.max = [m.bounds[3], m.bounds[4], m.bounds[5]];
  }
  let c: Template | undefined;
  let f: Template | undefined;
  const lod = (i: number): Template => {
    const b = base && ((i === 1 ? base.coarse?.() : base.far?.()) ?? base);
    const x = atDetail(i === 1 ? COARSE : FAR, () => buildLod(m, Math.min(i, m.lods.length - 1), b));
    x.min = t.min;
    x.max = t.max;
    return x;
  };
  t.coarse = () => (c ??= lod(1));
  t.far = () => (f ??= lod(2));
  // A heavy coarse build hands over to a lighter far one earlier (`detail.ts` `lodFromPx`).
  if (m.lods.length >= 3 && lodTriangles(m, 2) < lodTriangles(m, 1)) t.farFromPx = lodFromPx(lodTriangles(m, 1));
  return t;
}
