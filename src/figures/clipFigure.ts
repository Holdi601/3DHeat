/**
 * A figure moved by its own pack's clips (`clips.ts`), made ready for the GPU: every clip's poses as joint matrices
 * in one table (`PoseSet`), and a mesh whose vertices name their joints (`clipMesh`). Worked out in the pack worker;
 * drawn by `render/figureShaders.ts` (`clipPose`), which mixes up to three poses an instance.
 *
 * Pack format (skin format 1): positions stand in the idle pose; `inverseBindMatrices` and `extras.bindToIdle` on
 * the skin; joints named as in the clips' file; matrices column-major in the figure's frame.
 */

import type { Clip, ClipFacts, HandSocket } from './clips';
import { KEY_FLOATS } from './clips';
import { readGlb } from './modelpack';
import { halfBits } from './modelSkin';

/** A mesh vertex moved by joints: its `aArt` floats are kind, joints 0 and 1, joints 2 and 3, joints in all, four weights. */
export const CLIP_KIND = 7;
/** Joints a row of the pose texture holds, three texels (a matrix's rows) each. */
export const POSE_ROW = 512;
/** Half floats a joint's matrix takes. */
export const POSE_WORDS = 12;
const STRIDE = 24;

export interface BakedClip extends ClipFacts {
  /** Its first pose in the set, and how many it has, evenly over `seconds`. */
  first: number;
  keys: number;
}

export interface PoseSet {
  /** Joints a pose. */
  joints: number;
  clips: Record<string, BakedClip>;
  /** Rows of the pose texture it fills, and their half floats, pose after pose; a matrix of zeros: the clip leaves that joint alone. */
  rows: number;
  data: Uint16Array;
}

type M4 = Float64Array; // row-major 3x4

const mul = (a: M4, b: M4, o: M4 = new Float64Array(12)): M4 => {
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 4; c++) o[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + (c === 3 ? a[r * 4 + 3] : 0);
  return o;
};

function trs(q: ArrayLike<number>, t: ArrayLike<number>, s: ArrayLike<number>): M4 {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  const [x, y, z, w] = [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
  return Float64Array.of(
    (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y - z * w) * s[1], 2 * (x * z + y * w) * s[2], t[0],
    2 * (x * y + z * w) * s[0], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z - x * w) * s[2], t[1],
    2 * (x * z - y * w) * s[0], 2 * (y * z + x * w) * s[1], (1 - 2 * (x * x + y * y)) * s[2], t[2],
  );
}

/** The inverse of a 3x4; null where it has none (its volume under `flat`). */
function inverse(m: ArrayLike<number>, flat = 1e-9): M4 | null {
  const [a, b, c, , d, e, f, , g, h, i] = Array.from(m);
  const A = e * i - f * h;
  const B = f * g - d * i;
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < flat) return null;
  const k = 1 / det;
  const o = Float64Array.of(A * k, (c * h - b * i) * k, (b * f - c * e) * k, 0, B * k, (a * i - c * g) * k, (c * d - a * f) * k, 0, C * k, (b * g - a * h) * k, (a * e - b * d) * k, 0);
  for (let r = 0; r < 3; r++) o[r * 4 + 3] = -(o[r * 4] * m[3] + o[r * 4 + 1] * m[7] + o[r * 4 + 2] * m[11]);
  return o;
}

interface Skeleton {
  names: string[];
  parent: number[];
  rest: { q: number[]; t: number[]; s: number[] }[];
  inverseBind: M4[];
  bindToIdle: M4[];
}

/** The model's vertices with their joints, all levels of detail together, in the template's frame. */
interface SkinPoints {
  n: number;
  p: Float32Array;
  j: Uint16Array;
  w: Float32Array;
}

interface Accessor { bufferView: number; byteOffset?: number; componentType: number; count: number; type?: string }
interface SkinGltf {
  nodes: { name?: string; children?: number[]; mesh?: number; skin?: number; rotation?: number[]; translation?: number[]; scale?: number[] }[];
  meshes: { primitives: { attributes: Record<string, number> }[] }[];
  accessors: Accessor[];
  bufferViews: { byteOffset?: number; byteLength: number; byteStride?: number }[];
  skins?: { joints: number[]; inverseBindMatrices?: number; extras?: { bindToIdle?: number } }[];
}

/** Two joints in one number of a vertex (a 32 bit float holds whole numbers to 2^24): the second times this. */
export const JOINT_STEP = 4096;
/** What two of them have room for; no game's figure comes near it (the most met: some 400). */
export const MAX_JOINTS = JOINT_STEP - 1;

export interface ModelSkeleton {
  skeleton: Skeleton;
  points: SkinPoints;
  scale: number;
}

const SIZE: Record<number, number> = { 5121: 1, 5123: 2, 5126: 4 };
const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

/** A model's joints and weights; null: it has none (or not as format 1 has them), it keeps its built movement. */
export function readSkeleton(bytes: Uint8Array, scale = 1): ModelSkeleton | null {
  const { json, bin } = readGlb(bytes);
  const g = json as unknown as SkinGltf;
  const sk = g.skins?.[0];
  if (!sk || sk.inverseBindMatrices === undefined || sk.extras?.bindToIdle === undefined || !sk.joints.length || sk.joints.length > MAX_JOINTS) return null;
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const read = (i: number | undefined, width: number): Float32Array | null => {
    const a = i === undefined ? undefined : g.accessors[i];
    const v = a && g.bufferViews[a.bufferView];
    if (!a || !v || !SIZE[a.componentType] || WIDTH[a.type ?? 'SCALAR'] !== width) return null;
    const step = v.byteStride ?? SIZE[a.componentType] * width;
    const from = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    if (a.count && from + (a.count - 1) * step + SIZE[a.componentType] * width > bin.byteLength) return null;
    const out = new Float32Array(a.count * width);
    for (let k = 0; k < a.count; k++)
      for (let c = 0; c < width; c++) {
        const at = from + k * step + c * SIZE[a.componentType];
        out[k * width + c] = a.componentType === 5126 ? dv.getFloat32(at, true) : a.componentType === 5123 ? dv.getUint16(at, true) : dv.getUint8(at);
      }
    return out;
  };
  const matrices = (i: number | undefined): M4[] | null => {
    const m = read(i, 16);
    if (!m || m.length !== sk.joints.length * 16) return null;
    return sk.joints.map((_, k) => Float64Array.from({ length: 12 }, (_x, c) => m[k * 16 + (c % 4) * 4 + (c >> 2)]));
  };
  const inverseBind = matrices(sk.inverseBindMatrices);
  const bindToIdle = matrices(sk.extras.bindToIdle);
  if (!inverseBind || !bindToIdle) return null;
  const at = new Map(sk.joints.map((n, k) => [n, k]));
  const parent = new Array<number>(sk.joints.length).fill(-1);
  for (const [n, k] of at) for (const c of g.nodes[n].children ?? []) if (at.has(c)) parent[at.get(c)!] = k;
  const p: number[] = [];
  const j: number[] = [];
  const w: number[] = [];
  for (const node of g.nodes) {
    if (node.skin === undefined || node.mesh === undefined) continue;
    for (const q of g.meshes[node.mesh].primitives) {
      const P = read(q.attributes.POSITION, 3);
      const J = read(q.attributes.JOINTS_0, 4);
      const W = read(q.attributes.WEIGHTS_0, 4);
      if (!P || !J || !W || J.length !== W.length || J.length / 4 !== P.length / 3) return null;
      for (let v = 0; v < P.length / 3; v++) {
        const sum = W[v * 4] + W[v * 4 + 1] + W[v * 4 + 2] + W[v * 4 + 3];
        if (!(sum > 0)) return null;
        for (let c = 0; c < 3; c++) p.push(P[v * 3 + c] * scale);
        for (let c = 0; c < 4; c++) {
          j.push(W[v * 4 + c] > 0 ? J[v * 4 + c] : 0);
          w.push(W[v * 4 + c] / sum);
        }
      }
    }
  }
  if (!p.length || j.some((x) => x >= sk.joints.length)) return null;
  return {
    skeleton: {
      names: sk.joints.map((n) => g.nodes[n].name ?? ''),
      parent,
      rest: sk.joints.map((n) => ({ q: g.nodes[n].rotation ?? [0, 0, 0, 1], t: g.nodes[n].translation ?? [0, 0, 0], s: g.nodes[n].scale ?? [1, 1, 1] })),
      inverseBind,
      bindToIdle,
    },
    points: { n: p.length / 3, p: Float32Array.from(p), j: Uint16Array.from(j), w: Float32Array.from(w) },
    scale,
  };
}

/**
 * What each joint hangs on, for the poses: its own parent, but a joint that no clip moves, itself or through one above
 * it, hangs on the body its vertices are sewn to. Games work out cloth as they run, so a coat's joints stand beside the
 * skeleton and no clip has them: left alone, the coat stays behind while the body walks away from it. From seam to hem,
 * each one takes the joint the way through the shared vertices is shortest to; a piece sewn to nothing hangs in one
 * from the joint its top is nearest to.
 */
export function hangsOn(m: ModelSkeleton, clips: readonly Clip[]): number[] {
  const { names, parent, inverseBind } = m.skeleton;
  const { j, w, n } = m.points;
  const tracked = new Set(clips.flatMap((c) => c.joints));
  const moved = names.map((_, i) => {
    for (let a = i; a >= 0; a = parent[a]) if (tracked.has(names[a])) return true;
    return false;
  });
  const above = new Set<number>();
  for (const [i, on] of moved.entries()) if (on) for (let a = parent[i]; a >= 0; a = parent[a]) above.add(a);
  const worn = new Set<number>();
  for (let x = 0; x < n * 4; x++) if (w[x] > 0) worn.add(j[x]);
  const loose = new Set([...worn].filter((i) => !moved[i] && !above.has(i)));
  const out = [...parent];
  if (!loose.size) return out;
  const at = inverseBind.map((b) => {
    const i = inverse(b);
    return i ? [i[3], i[7], i[11]] : [0, 0, 0];
  });
  const far = (a: number, b: number) => Math.hypot(at[a][0] - at[b][0], at[a][1] - at[b][1], at[a][2] - at[b][2]);
  const sewn = new Map<number, Set<number>>();
  for (let v = 0; v < n; v++)
    for (let a = 0; a < 4; a++) {
      const from = j[v * 4 + a];
      if (!w[v * 4 + a] || !loose.has(from)) continue;
      for (let b = 0; b < 4; b++) {
        const to = j[v * 4 + b];
        if (!w[v * 4 + b] || to === from || !(loose.has(to) || moved[to])) continue;
        for (const [x, y] of [[from, to], [to, from]]) sewn.set(x, (sewn.get(x) ?? new Set()).add(y));
      }
    }
  const way = new Map<number, { far: number; host: number }>();
  for (const i of worn) if (moved[i]) way.set(i, { far: 0, host: i });
  const open = new Set([...way.keys()].filter((i) => sewn.has(i)));
  while (open.size) {
    let next = -1;
    for (const i of open) if (next < 0 || way.get(i)!.far < way.get(next)!.far) next = i;
    open.delete(next);
    const { far: gone, host } = way.get(next)!;
    for (const to of sewn.get(next) ?? []) {
      const all = gone + far(next, to);
      if (moved[to] || all >= (way.get(to)?.far ?? Infinity)) continue;
      way.set(to, { far: all, host });
      open.add(to);
    }
  }
  const body = [...worn].filter((i) => moved[i]);
  for (const i of loose) {
    if (way.has(i)) continue;
    const piece = new Set([i]);
    for (const a of piece) for (const b of sewn.get(a) ?? []) piece.add(b);
    const top = [...piece].reduce((a, b) => (at[b][1] > at[a][1] ? b : a));
    const host = body.reduce((a, b) => (a < 0 || far(top, b) < far(top, a) ? b : a), -1);
    for (const a of piece) way.set(a, { far: 0, host });
  }
  // A chain of loose joints hangs on by each one's own place, not through its loose parent.
  for (const i of loose) if (way.get(i)!.host >= 0) out[i] = way.get(i)!.host;
  return out;
}

/** Every clip that moves, as joint matrices; null: none does. */
export function bakePoses(m: ModelSkeleton, clips: readonly Clip[], facts: Record<string, ClipFacts>): PoseSet | null {
  const { skeleton: k, scale } = m;
  const N = k.names.length;
  const on = hangsOn(m, clips);
  // One that hangs on another than its parent keeps the place beside it that it was bound at.
  const beside = on.map((p, i) => {
    const own = p !== k.parent[i] ? inverse(k.inverseBind[i]) : null;
    return own && mul(k.inverseBind[p], own);
  });
  const out: PoseSet['clips'] = {};
  const poses: Float32Array[] = [];
  for (const c of clips) {
    const f = facts[c.name];
    if (!f || c.keys < 2) continue;
    const track = k.names.map((n) => c.joints.indexOf(n));
    if (track.every((t) => t < 0)) continue;
    // A layered clip leaves alone what no key of it moves, itself or through a joint above.
    const moved = track.map((t) => t >= 0);
    const under = (i: number): boolean => moved[i] || (on[i] >= 0 && under(on[i]));
    const first = poses.length;
    for (let key = 0; key < c.keys; key++) {
      const world: (M4 | null)[] = new Array<M4 | null>(N).fill(null);
      const of = (i: number): M4 => {
        if (world[i]) return world[i]!;
        if (beside[i]) return (world[i] = mul(of(on[i]), beside[i]!));
        const r = k.rest[i];
        const at = (key * c.joints.length + track[i]) * KEY_FLOATS;
        const local = track[i] < 0 ? trs(r.q, r.t, r.s) : trs(c.data.subarray(at, at + 4), c.data.subarray(at + 4, at + 7), r.s);
        return (world[i] = k.parent[i] < 0 ? local : mul(of(k.parent[i]), local));
      };
      const pose = new Float32Array(N * POSE_WORDS);
      for (let i = 0; i < N; i++) {
        if (f.layer && !under(i)) continue;
        const a = mul(of(i), k.inverseBind[i]);
        for (let r = 0; r < 3; r++) a[r * 4 + 3] *= scale;
        pose.set(a, i * POSE_WORDS);
      }
      poses.push(pose);
    }
    if (f.end === 'falls') land(m, poses, first, c.keys);
    out[c.name] = { ...f, seconds: c.seconds, first, keys: c.keys };
  }
  if (!poses.length) return null;
  const rows = Math.ceil((poses.length * N) / POSE_ROW);
  const data = new Uint16Array(rows * POSE_ROW * POSE_WORDS);
  for (const [i, pose] of poses.entries()) for (let x = 0; x < pose.length; x++) data[i * N * POSE_WORDS + x] = halfBits(pose[x]);
  return { joints: N, clips: out, rows, data };
}

/** A flier's death ends in the air, as the game drops it from there: brought down (or up) to the ground by its last pose. */
function land(m: ModelSkeleton, poses: Float32Array[], first: number, keys: number): void {
  const { p, j, w, n } = m.points;
  const last = poses[first + keys - 1];
  let low = Infinity;
  for (let v = 0; v < n; v++) {
    const b = toBind(m, v, p[v * 3], p[v * 3 + 1], p[v * 3 + 2]);
    if (!b) continue;
    let y = 0;
    for (let c = 0; c < 4; c++) {
      const a = j[v * 4 + c] * POSE_WORDS + 4;
      y += w[v * 4 + c] * (last[a] * b[0] + last[a + 1] * b[1] + last[a + 2] * b[2] + last[a + 3]);
    }
    low = Math.min(low, y);
  }
  if (!Number.isFinite(low)) return;
  for (let key = 0; key < keys; key++) for (let i = 0; i < m.skeleton.names.length; i++) poses[first + key][i * POSE_WORDS + 7] -= (low * key) / (keys - 1);
}

/** Joints that turn against each other can press the space around a vertex flat: nothing flatter than this is undone. */
const FLAT = 1e-3;

/**
 * The matrix that takes vertex `v` of the model from its idle place back to where it was bound. Where its joints
 * together press it flat there is no way back: from then on it hangs on the heaviest of them alone.
 */
function fromIdle(m: ModelSkeleton, v: number): M4 | null {
  const { j, w } = m.points;
  const sum = new Float64Array(12);
  let most = 0;
  for (let c = 0; c < 4; c++) {
    const f = w[v * 4 + c];
    if (f > w[v * 4 + most]) most = c;
    if (!f) continue;
    const b = m.skeleton.bindToIdle[j[v * 4 + c]];
    for (let i = 0; i < 12; i++) sum[i] += f * b[i] * (i % 4 === 3 ? m.scale : 1);
  }
  const back = inverse(sum, FLAT);
  if (back) return back;
  const one = m.skeleton.bindToIdle[j[v * 4 + most]].map((x, i) => x * (i % 4 === 3 ? m.scale : 1));
  const alone = inverse(one);
  if (alone) for (let c = 0; c < 4; c++) w[v * 4 + c] = c === most ? 1 : 0;
  return alone;
}

function toBind(m: ModelSkeleton, v: number, x: number, y: number, z: number): [number, number, number] | null {
  const i = fromIdle(m, v);
  return i && [i[0] * x + i[1] * y + i[2] * z + i[3], i[4] * x + i[5] * y + i[6] * z + i[7], i[8] * x + i[9] * y + i[10] * z + i[11]];
}

/** The vertices of an item in a person's hands (`holdItem.ts`): all on one joint, their own origin (`grip`) on it. */
export interface HeldPart {
  from: number;
  to: number;
  joint: number;
  grip: readonly [number, number, number];
  /** From the item's own frame (metres) to the joint's, where that is not a turn of nothing (`socketMatrix`). */
  toJoint?: M4;
}

/** A game that names no place for the hand on an item: its grip in the palm, along the fingers. */
const PALM = [0.085, -0.03] as const;

/**
 * From a point of a held item, seen from its grip (`gripOf`), to the joint of the hand that holds it: the item's own
 * place for that hand laid on the joint, its `forward` on the joint's y axis and its `up` on the z axis.
 */
export function socketMatrix(socket: HandSocket | null, grip: readonly number[]): M4 {
  const s = socket ?? { at: [grip[0] - PALM[0], grip[1], grip[2] - PALM[1]], forward: [0, 0, -1], up: [0, 1, 0] };
  const [f, u] = [s.forward, s.up];
  const axes = [[f[1] * u[2] - f[2] * u[1], f[2] * u[0] - f[0] * u[2], f[0] * u[1] - f[1] * u[0]], f, u];
  return Float64Array.from(axes.flatMap((a) => [...a, a[0] * (grip[0] - s.at[0]) + a[1] * (grip[1] - s.at[1]) + a[2] * (grip[2] - s.at[2])]));
}

/** From a point of a held item, seen from its grip, to where the figure's joints bind it; null: the joint has no way back. */
export function holdMatrix(m: ModelSkeleton, held: Pick<HeldPart, 'joint' | 'toJoint'>): M4 | null {
  const back = inverse(m.skeleton.inverseBind[held.joint]);
  return back && held.toJoint ? mul(back, held.toJoint) : back;
}

/** Vertices of a mesh that may stand where the model has none (a disc or ring drawn beside it), of all. */
const STRAY = 0.02;

/** A model's vertices by their place, and each one's way back to where it was bound; made once a model. */
interface Binder {
  /** The model's vertex at a place; -1: none there. */
  at(x: number, y: number, z: number): number;
  back(v: number): M4 | null;
}

const binders = new WeakMap<ModelSkeleton, Binder>();

function binderOf(m: ModelSkeleton): Binder {
  const made = binders.get(m);
  if (made) return made;
  const { p, n } = m.points;
  let size = 1e-3;
  for (let i = 0; i < p.length; i++) size = Math.max(size, Math.abs(p[i]));
  // The builds keep 16 bits of the box: far finer than this.
  const cell = size / 1000;
  const grid = new Map<string, number[]>();
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  for (let v = 0; v < n; v++) {
    const k = key(Math.round(p[v * 3] / cell), Math.round(p[v * 3 + 1] / cell), Math.round(p[v * 3 + 2] / cell));
    const l = grid.get(k);
    if (l) l.push(v);
    else grid.set(k, [v]);
  }
  const back = new Map<number, M4 | null>();
  const b: Binder = {
    at(x, y, z) {
      const [cx, cy, cz] = [Math.round(x / cell), Math.round(y / cell), Math.round(z / cell)];
      let best = -1;
      let near = cell * cell;
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (let dz = -1; dz <= 1; dz++)
            for (const v of grid.get(key(cx + dx, cy + dy, cz + dz)) ?? []) {
              const d = (p[v * 3] - x) ** 2 + (p[v * 3 + 1] - y) ** 2 + (p[v * 3 + 2] - z) ** 2;
              if (d < near) {
                near = d;
                best = v;
              }
            }
      return best;
    },
    back(v) {
      let i = back.get(v);
      if (i === undefined) back.set(v, (i = fromIdle(m, v)));
      return i;
    },
  };
  binders.set(m, b);
  return b;
}

/** The vertex of `data` at `o`, standing in the idle pose, bound to the joints of the model's vertex `v`, into `out` at `to`; false: it cannot be. */
function bindVertex(m: ModelSkeleton, v: number, data: Float32Array, o: number, out: Float32Array, to: number): boolean {
  const i = binderOf(m).back(v);
  if (!i) return false;
  const { j, w } = m.points;
  const [x, y, z, nx, ny, nz] = [data[o], data[o + 1], data[o + 2], data[o + 7], data[o + 8], data[o + 9]];
  for (let r = 0; r < 3; r++) {
    out[to + r] = i[r * 4] * x + i[r * 4 + 1] * y + i[r * 4 + 2] * z + i[r * 4 + 3];
    out[to + 7 + r] = i[r * 4] * nx + i[r * 4 + 1] * ny + i[r * 4 + 2] * nz;
  }
  out[to + 12] = CLIP_KIND;
  out[to + 13] = j[v * 4] + JOINT_STEP * j[v * 4 + 1];
  out[to + 14] = j[v * 4 + 2] + JOINT_STEP * j[v * 4 + 3];
  out[to + 15] = m.skeleton.names.length;
  out.set(w.subarray(v * 4, v * 4 + 4), to + 16);
  out[to + 20] = 0;
  out[to + 21] = 0;
  return true;
}

/** The way back (row-major 3x4) of the model's vertex at a place of the idle pose to where it was bound; null: none there. */
export function wayBack(m: ModelSkeleton, x: number, y: number, z: number): ArrayLike<number> | null {
  const b = binderOf(m);
  const v = b.at(x, y, z);
  return v < 0 ? null : b.back(v);
}

/** `n` vertices of a figure as built, at `o` in `data`, bound to the joints as `clipMesh` binds them, in place; false: one of them is none of the model's. */
export function bindToClips(m: ModelSkeleton, data: Float32Array, o: number, n: number): boolean {
  const b = binderOf(m);
  for (let p = o; p < o + n * STRIDE; p += STRIDE) {
    const v = b.at(data[p], data[p + 1], data[p + 2]);
    if (v < 0 || !bindVertex(m, v, data, p, data, p)) return false;
  }
  return true;
}

/**
 * A build's mesh (`meshOf`) again, its vertices bound to joints: each takes those of the model's vertex at its
 * place, whichever build it is of. Null where too many have none there: the figure keeps its built movement.
 */
export function clipMesh(data: Float32Array, count: number, m: ModelSkeleton, held?: HeldPart): Float32Array | null {
  const b = binderOf(m);
  const out = data.slice(0, count * STRIDE);
  let stray = 0;
  const hold = held ? holdMatrix(m, held) : null;
  for (let o = 0; o < count * STRIDE; o += STRIDE) {
    if (held && hold && o >= held.from * STRIDE && o < held.to * STRIDE) {
      const v = [data[o] - held.grip[0], data[o + 1] - held.grip[1], data[o + 2] - held.grip[2]];
      for (let r = 0; r < 3; r++) {
        out[o + r] = hold[r * 4] * v[0] + hold[r * 4 + 1] * v[1] + hold[r * 4 + 2] * v[2] + hold[r * 4 + 3];
        out[o + 7 + r] = hold[r * 4] * data[o + 7] + hold[r * 4 + 1] * data[o + 8] + hold[r * 4 + 2] * data[o + 9];
      }
      out.set([CLIP_KIND, held.joint, 0, m.skeleton.names.length, 1, 0, 0, 0, 0, 0], o + 12);
      continue;
    }
    let best = b.at(data[o], data[o + 1], data[o + 2]);
    if (best < 0) {
      if (++stray > count * STRAY) return null;
      best = 0;
    }
    if (!bindVertex(m, best, data, o, out, o)) return null;
  }
  return out;
}
