/**
 * Figures drawn by the GPU: each template (full and coarse) is uploaded once
 * as a mesh, and every figure on screen is one instance of it - its place,
 * its turn, its size, its team's colour - so a frame writes 16 floats a
 * figure instead of every vertex of it. The vertex shader does what
 * `placeFrame` does on the CPU, light included (`light.ts`), and
 * `expand` below is that same arithmetic in JavaScript: the reference the
 * shaders are tested against and what a renderer without them would draw.
 *
 * Mesh vertex (24 floats): x, y, z (template metres; x forward, y up, z
 * right), r, g, b (the unlit colour: the shade on the team part), a, nx, ny,
 * nz (template-frame normal; 0 0 0 unlit), gloss, the tint word (`tint.ts`:
 * 1 times the team's colour, 2 a model's paint washed with it, a cut-out's
 * threshold), then how it moves (`articulate`): kind (0 fixed, 1 a turret, 2 a
 * gun on a turret, 3 a gun on the hull), the turret's pivot x and z and the
 * yaw it was built facing, the gun's trunnion x, y, z and the yaw it was
 * built pointing, the elevation it was built at, a spare (a dart's shape,
 * `symbols/darts.ts`), the edge code (`markEdges`) and the vertex's packed
 * place in its mesh's atlas (`SKIN_AT`; 0 none).
 *
 * Instance (16 floats): o.x, o.y, o.z, scale, f.x, f.y, f.z, alpha, u.x, u.y,
 * u.z, turret yaw (radians from the hull's forward, right positive), team r,
 * g, b (negative: a wreck of that colour, `wreck.ts`), gun elevation
 * (radians, up positive; `NO_PITCH`: as built). The right axis is
 * cross(f, u), as `poseFrame` and a quaternion's frame both have it.
 */

import { VertexBuffer, type Frame3, type Rgb } from '../race/geometry';
import type { Joint, Template } from './kit';
import { shade } from './light';
import type { SkinRef } from './skinLayout';
import { TINT_TEAM, tintOf, washed } from './tint';
import { bends, cutAcross, personArticulate, personTint, HELD_MARK, PERSON_KIND, rigMesh, STANCE_MARK, standUp } from './personRig';
import { wreckShade } from './wreck';
import { mountKeys, partOfJoints, turretParts } from './mounts';

export const MESH_STRIDE = 24;
export const INSTANCE_STRIDE = 16;
/** An instance's gun elevation when the data has none: the gun stays as it was built. */
export const NO_PITCH = -100;
/** Below this an instance's gun elevation means `NO_PITCH`. */
export const NO_PITCH_BELOW = -50;
/**
 * Taken off an instance's gun elevation slot (`NO_PITCH`, or a spinning part's power) when its landing gear is up:
 * the gear (a `gear` joint) is folded into its pivot. Gear is down unless the slot says up.
 */
export const GEAR_UP = 200;
/** Below this (and above a dart's word) an instance's gun elevation slot says the gear is up. */
export const GEAR_UP_BELOW = -250;

/** An instance's gun elevation slot with its landing gear up: `NO_PITCH` or a spinning part's power, lowered. */
export function gearUpPitch(pitch: number): number {
  return pitch <= NO_PITCH_BELOW && pitch > GEAR_UP_BELOW ? pitch - GEAR_UP : pitch;
}

export interface FigureMesh {
  /** Stable for the life of the template: what a renderer keys its upload on. */
  readonly id: number;
  readonly data: Float32Array;
  /** Vertices (a triangle list). */
  readonly count: number;
  /**
   * The atlas its vertices' packed places (`SKIN_AT`) are in: a pack model's build drawn big on screen. A renderer
   * draws the mesh with it once it is on the GPU (`render/figureSkins.ts`), in its vertex colours until then.
   */
  readonly skin?: SkinRef;
  /** A person's mesh (`personRig.ts`): its instances carry the gait and pose words in the yaw and elevation slots, the stance word in the up axis's x. */
  readonly person?: boolean;
  /**
   * A figure with several turrets that turn on their own (a ship): its vertices laid out by part - part 0 the hull
   * and all that moves with it, part k + 1 the k-th turret with its guns (`turretParts` in mounts.ts) - and here
   * each part's first vertex and vertex count, two numbers a part. Each part can then be drawn with its own
   * turret yaw and gun elevation (`InstanceBatches.add` with `part`). Absent: one part.
   */
  readonly parts?: Uint32Array;
  /**
   * Its turrets' vertices name their gun (`GUN_AT`): placed by the GPU (`render/gpuTracks/`), each turns by its own
   * rows (`mounts.ts`) in one draw of the whole mesh.
   */
  readonly guns?: boolean;
  /**
   * Sent to the GPU in one go, ahead of the meshes waiting, whatever a frame may send (`residency.ts`): a mesh of a few
   * megabytes at most that follows a hand (the heat under a dragged filter). In slices each takes its own turn, and the
   * native viewport's shared memory a round trip a slice.
   */
  readonly whole?: boolean;
  /**
   * Its maker's way to give its vertices once more. A mesh with one keeps them on the GPU only: `data` is empty from
   * when a renderer has it whole until it is asked for again (`meshVertices.ts`).
   */
  readonly again?: () => void;
  /** Bytes of its vertices, once `data` was let go. */
  readonly bytes?: number;
  /** The first vertex's `GUN_AT` word, once `data` was let go (`meshVertices.ts` `legWord`). */
  readonly leg?: number;
  /** Its figure was let go by the page (`meshBudget.ts`): its copy on the GPU goes once it is not drawn. */
  readonly dropped?: boolean;
}

/** Where a turret's vertex keeps the gun it is: minus one minus its key (`mountKeys` in mounts.ts); 0: none. Darts have their shape there (over 0), persons their leg (`personRig.ts`). */
export const GUN_AT = 21;

/** Where a mesh vertex keeps its packed place in its mesh's atlas (`skinLayout.ts` `packSkinUv`; 0: none), the last float. */
export const SKIN_AT = 23;

/** One mesh's instances this frame. */
export interface FigureBatch {
  mesh: FigureMesh;
  data: Float32Array;
  count: number;
  /** The atlas these instances draw with in place of the mesh's: one of its model's looks (`skinLayout.ts` `lookSkin`). */
  skin?: SkinRef;
  /** Only this part of the mesh is drawn (`FigureMesh.parts`): its first vertex and vertex count. Absent: the whole mesh. */
  first?: number;
  verts?: number;
}

let nextId = 1;
const meshes = new WeakMap<Template, FigureMesh>();

/** A template as a mesh, built once. */
export function meshOf(t: Template): FigureMesh {
  let m = meshes.get(t);
  if (m) return m;
  const parts: [Float32Array, Float32Array | undefined, Uint8Array | undefined, number, Float32Array | undefined][] = [
    [t.fixed, t.fixedN, t.fixedJ, 0, t.fixedX],
    [t.team, t.teamN, t.teamJ, TINT_TEAM, undefined],
  ];
  const joints = t.joints ?? [];
  let count = (t.fixed.length + t.team.length) / 7;
  let data: Float32Array = new Float32Array(count * MESH_STRIDE);
  // Several turrets that turn on their own: each vertex's part, for laying them out part by part (`FigureMesh.parts`).
  const split = turretParts(joints).length >= 2;
  const jointPart = split ? partOfJoints(joints) : null;
  const vpart = split ? new Uint16Array(count) : null;
  // Which gun each turret is, on its vertices (`GUN_AT`).
  const keys = joints.length && !t.rig ? mountKeys(t) : null;
  const gunPart = keys?.some((k) => k >= 0) ? partOfJoints(joints) : null;
  let o = 0;
  for (const [d, n, jn, tint, x] of parts) {
    for (let i = 0, j = 0, v = 0; i < d.length; i += 7, j += 4, v++) {
      data[o] = d[i];
      data[o + 1] = d[i + 1];
      data[o + 2] = d[i + 2];
      data[o + 3] = d[i + 3];
      data[o + 4] = d[i + 4];
      data[o + 5] = d[i + 5];
      data[o + 6] = d[i + 6];
      data[o + 7] = n ? n[j] : 0;
      data[o + 8] = n ? n[j + 1] : 0;
      data[o + 9] = n ? n[j + 2] : 0;
      data[o + 10] = n ? n[j + 3] : 0;
      data[o + 11] = x ? x[v * 2] : tint;
      const ji = jn ? jn[v] - 1 : -1;
      const jt = ji >= 0 ? joints[ji] : undefined;
      if (jt) writeJoint(data, o + 12, jt, jt.parent >= 0 ? joints[jt.parent] : undefined, joints);
      if (x) data[o + SKIN_AT] = x[v * 2 + 1];
      if (vpart && jointPart && ji >= 0) vpart[o / MESH_STRIDE] = jointPart[ji];
      if (gunPart && ji >= 0 && gunPart[ji] > 0) data[o + GUN_AT] = -1 - keys![gunPart[ji] - 1];
      o += MESH_STRIDE;
    }
  }
  // A held item (`holdItem.ts`): the fixed part's last vertices, marked for the rig (cut or not, a triangle keeps its marks).
  if (t.rig && t.held) for (let v = Math.max(0, t.fixed.length / 7 - t.held); v < t.fixed.length / 7; v++) data[v * MESH_STRIDE + GUN_AT] = HELD_MARK;
  let laid: Uint32Array | undefined;
  if (vpart) {
    const x = byPart(data, count, vpart, turretParts(joints).length + 1);
    data = x.data;
    laid = x.parts;
  }
  // One made in a firing stance stands up first: the walk is for straight legs.
  const rig = t.rig && !vpart ? standUp(data, count, t.rig) : t.rig;
  // A plain person's long faces are cut where the body bends.
  if (rig && !vpart && !t.skin && count < 6000) {
    let low = Infinity;
    for (let v = 0; v < count; v++) low = Math.min(low, data[v * MESH_STRIDE + 1]);
    data = cutAcross(data, count, bends(rig, low));
    count = data.length / MESH_STRIDE;
  }
  // Not on a person or a hero in their game's textures: seams, straps and folds got a dark line all along, like cracks.
  if (!(t.skin && (rig || t.bound))) markEdges(data, count);
  // A person: every vertex moves with its limb (`personRig.ts`).
  const person = !!rig && rigMesh(data, count, rig);
  m = { id: nextId++, data, count, ...(t.skin ? { skin: t.skin } : {}), ...(laid ? { parts: laid } : {}), ...(gunPart ? { guns: true } : {}), ...(person ? { person } : {}) };
  meshes.set(t, m);
  return m;
}

/**
 * A mesh's triangles laid out part by part (`FigureMesh.parts`), in their order within a part; a triangle goes with
 * its first vertex's part. The new data and each part's first vertex and vertex count.
 */
export function byPart(data: Float32Array, count: number, vpart: ArrayLike<number>, n: number): { data: Float32Array; parts: Uint32Array } {
  const tris = Math.floor(count / 3);
  const per = new Uint32Array(n);
  for (let t = 0; t < tris; t++) per[Math.min(n - 1, vpart[t * 3])] += 3;
  const parts = new Uint32Array(n * 2);
  const at = new Uint32Array(n);
  for (let k = 0, f = 0; k < n; k++) {
    parts[k * 2] = f;
    parts[k * 2 + 1] = per[k];
    at[k] = f;
    f += per[k];
  }
  const out = new Float32Array(data.length);
  for (let t = 0; t < tris; t++) {
    const k = Math.min(n - 1, vpart[t * 3]);
    out.set(data.subarray(t * 3 * MESH_STRIDE, (t + 1) * 3 * MESH_STRIDE), at[k] * MESH_STRIDE);
    at[k] += 3;
  }
  return { data: out, parts };
}

/**
 * A template's mesh built elsewhere (a worker's `meshOf`, `packWorker.ts`), with its parts where it has them: what
 * `meshOf` gives for it from now on.
 */
export function adoptMesh(t: Template, data: Float32Array, count: number, parts?: Uint32Array, again?: () => void): FigureMesh {
  const person = count > 0 && data[12] === PERSON_KIND;
  const guns = !person && !!t.joints?.length && mountKeys(t).some((k) => k >= 0);
  const m = { id: nextId++, data, count, ...(t.skin ? { skin: t.skin } : {}), ...(parts && parts.length ? { parts } : {}), ...(guns ? { guns } : {}), ...(person ? { person } : {}), ...(again ? { again } : {}) };
  meshes.set(t, m);
  return m;
}

/** A mesh made elsewhere and drawn as it is (a race car's level of detail, `race/carDraws.ts`), with its atlas if any. */
export function newMesh(data: Float32Array, count: number, skin?: SkinRef, whole = false): FigureMesh {
  return { id: nextId++, data, count, ...(skin ? { skin } : {}), ...(whole ? { whole } : {}) };
}

/** Where a mesh vertex keeps its edge code (`markEdges`), the third of the three spare floats. */
export const EDGE_AT = 22;

/**
 * Marks each triangle's feature edges - where the shading breaks: a crease
 * (the two triangles' normals at the edge's ends differ), or an edge no
 * other triangle shares (a part's open rim, a plate's border) - so the
 * fragment shader can draw them as a thin dark line, the way a recognition
 * drawing outlines each plate, box and brick. A quad's diagonal and the seams
 * of a smooth loft are not features. Per vertex one float: 0 none, else 1 +
 * its corner (0-2) + 3 times a mask whose bit k says the side facing corner
 * k is no feature (`figureShaders.ts` turns it back into a barycentric).
 */
export function markEdges(data: Float32Array, count: number): void {
  const nt = Math.floor(count / 3);
  if (!nt) return;
  // Weld corners by position: a grid fine enough for the figure's size, 17 bits an axis.
  let ext = 1e-6;
  for (let v = 0; v < count; v++) for (let a = 0; a < 3; a++) ext = Math.max(ext, Math.abs(data[v * MESH_STRIDE + a]));
  const q = 65535 / ext;
  const ids = new Int32Array(count);
  const weld = new Map<number, number>();
  for (let v = 0; v < count; v++) {
    const p = v * MESH_STRIDE;
    const key = (Math.round(data[p] * q) + 65536) * 17179869184 + (Math.round(data[p + 1] * q) + 65536) * 131072 + (Math.round(data[p + 2] * q) + 65536);
    let id = weld.get(key);
    if (id === undefined) weld.set(key, (id = weld.size));
    ids[v] = id;
  }
  const nid = weld.size;
  // Side j of a triangle: from corner j+1 to corner j+2, facing corner j. 1: a feature until a smooth neighbour says not.
  const feature = new Uint8Array(nt * 3).fill(1);
  const unlit = (v: number) => data[v * MESH_STRIDE + 7] === 0 && data[v * MESH_STRIDE + 8] === 0 && data[v * MESH_STRIDE + 9] === 0;
  const same = (a: number, b: number) => {
    const pa = a * MESH_STRIDE + 7;
    const pb = b * MESH_STRIDE + 7;
    return data[pa] * data[pb] + data[pa + 1] * data[pb + 1] + data[pa + 2] * data[pb + 2] > 0.985;
  };
  const first = new Map<number, number>();
  for (let t = 0; t < nt; t++) {
    const v0 = t * 3;
    if (unlit(v0) || ids[v0] === ids[v0 + 1] || ids[v0 + 1] === ids[v0 + 2] || ids[v0] === ids[v0 + 2]) {
      feature[v0] = feature[v0 + 1] = feature[v0 + 2] = 0;
      continue;
    }
    for (let j = 0; j < 3; j++) {
      const a = v0 + ((j + 1) % 3);
      const b = v0 + ((j + 2) % 3);
      const ia = ids[a];
      const ib = ids[b];
      const key = ia < ib ? ia * nid + ib : ib * nid + ia;
      const s = first.get(key);
      if (s === undefined) {
        first.set(key, v0 + j);
        continue;
      }
      // The other triangle's corners on this edge, matched by position.
      const u0 = s - (s % 3);
      const sj = s % 3;
      const c = u0 + ((sj + 1) % 3);
      const d = u0 + ((sj + 2) % 3);
      const [ca, cb] = ids[c] === ia ? [c, d] : [d, c];
      if (same(a, ca) && same(b, cb)) feature[v0 + j] = feature[s] = 0;
    }
  }
  for (let t = 0; t < nt; t++) {
    const v0 = t * 3;
    const mask = (feature[v0] ? 0 : 1) | (feature[v0 + 1] ? 0 : 2) | (feature[v0 + 2] ? 0 : 4);
    for (let k = 0; k < 3; k++) data[(v0 + k) * MESH_STRIDE + EDGE_AT] = mask === 7 ? 0 : 1 + k + 3 * mask;
  }
}

/** Whether a template has parts that turn (a turret, a gun). */
export function hasJoints(t: Template): boolean {
  return !!t.joints?.length;
}

/**
 * The yaw joint that carries a yaw joint round: itself, or for one on another turret (a cupola, a sub-turret on the
 * turret roof: `parent` a yaw joint) the outermost turret it rides on. A figure has one yaw, so a turret on a turret
 * turns with the one under it, about that one's pivot, rather than about its own.
 */
export function carrierOf(joints: Joint[], j: Joint): Joint {
  let c = j;
  for (let n = 0; n < joints.length && c.parent >= 0 && joints[c.parent]?.kind === 'yaw'; n++) c = joints[c.parent];
  return c;
}

/**
 * A spinning part's power in an instance's gun elevation slot, where the data says (throttle): `spinPitch(f)` for f
 * in 0..1, below every real elevation and every dart's word. A plain `NO_PITCH` spins at full power (`SPIN`).
 */
export function spinPitch(f: number): number {
  return -101 - Math.max(0, Math.min(1, f)) * 98;
}

/** A vertex's movement (the 12 floats after its tint) for the joint it moves with. */
function writeJoint(out: Float32Array, o: number, j: Joint, parent: Joint | undefined, joints: Joint[]): void {
  if (j.kind === 'gear') {
    // Kind 5: the pivot the gear folds into while it is up (`GEAR_UP`).
    out[o] = 5;
    out[o + 1] = j.pivot[0];
    out[o + 2] = j.pivot[1];
    out[o + 3] = j.pivot[2];
    return;
  }
  if (j.kind === 'spin') {
    // Kind 4: the pivot, the shaft and the turns a second; the GPU turns it by the scene's clock (`figureShaders.ts`).
    const a = j.axis ?? [1, 0, 0];
    out[o] = 4;
    out[o + 1] = j.pivot[0];
    out[o + 2] = j.pivot[1];
    out[o + 3] = j.pivot[2];
    out[o + 4] = a[0];
    out[o + 5] = a[1];
    out[o + 6] = a[2];
    out[o + 7] = j.rate ?? 0;
    return;
  }
  if (j.kind === 'yaw') {
    const c = carrierOf(joints, j);
    out[o] = 1;
    out[o + 1] = c.pivot[0];
    out[o + 2] = c.pivot[2];
    out[o + 3] = c.rest;
    return;
  }
  const turret = parent && parent.kind === 'yaw' ? carrierOf(joints, parent) : undefined;
  out[o] = turret ? 2 : 3;
  if (turret) {
    out[o + 1] = turret.pivot[0];
    out[o + 2] = turret.pivot[2];
    out[o + 3] = turret.rest;
  }
  out[o + 4] = j.pivot[0];
  out[o + 5] = j.pivot[1];
  out[o + 6] = j.pivot[2];
  out[o + 7] = j.rest;
  out[o + 8] = j.pitch ?? 0;
}

/**
 * Where a vertex (or, with `point` false, a normal) of a moving part goes for
 * a turret yaw and a gun elevation - what the shaders do, in JavaScript: a
 * gun is first raised about its trunnion, across the way it was built
 * pointing, then carried round with its turret about the turret's vertical.
 * `m` is the mesh data, `p` the vertex's offset; the result goes in `out`. `stance`: a person's stance word.
 */
export function articulate(m: Float32Array, p: number, x: number, y: number, z: number, yaw: number, pitch: number, point: boolean, out: number[], time = 0, stance = 0): void {
  const kind = m[p + 12];
  // A person's limb: the gait word in the yaw slot, the pose word in the elevation slot, the stance word (`personRig.ts`).
  if (kind > 5.5) {
    personArticulate(m, p, x, y, z, yaw, pitch, stance, point, time, out);
    return;
  }
  const up = pitch < GEAR_UP_BELOW && pitch > -999;
  if (up) pitch += GEAR_UP;
  if (kind > 4.5) {
    out[0] = up && point ? m[p + 13] : x;
    out[1] = up && point ? m[p + 14] : y;
    out[2] = up && point ? m[p + 15] : z;
    return;
  }
  if (kind >= 1.5 && kind < 3.5 && pitch > NO_PITCH_BELOW) {
    const gr = m[p + 19];
    const dx = Math.cos(gr);
    const dz = Math.sin(gr);
    const tx = point ? m[p + 16] : 0;
    const ty = point ? m[p + 17] : 0;
    const tz = point ? m[p + 18] : 0;
    const wx = x - tx;
    const wy = y - ty;
    const wz = z - tz;
    const along = wx * dx + wz * dz;
    const sx = wx - dx * along;
    const sz = wz - dz * along;
    const a = pitch - m[p + 20];
    const c = Math.cos(a);
    const s = Math.sin(a);
    const al = along * c - wy * s;
    const up = along * s + wy * c;
    x = tx + dx * al + sx;
    y = ty + up;
    z = tz + dz * al + sz;
  }
  if (kind > 0.5 && kind < 2.5) {
    const a = yaw - m[p + 15];
    const c = Math.cos(a);
    const s = Math.sin(a);
    const cx = point ? m[p + 13] : 0;
    const cz = point ? m[p + 14] : 0;
    const rx = x - cx;
    const rz = z - cz;
    x = cx + rx * c - rz * s;
    z = cz + rx * s + rz * c;
  }
  out[0] = x;
  out[1] = y;
  out[2] = z;
}

/** This frame's instances, by mesh; the arrays are kept frame to frame. */
export class InstanceBatches {
  private readonly byMesh = new Map<FigureMesh, FigureBatch>();
  /** Batches of a mesh drawn in another of its model's looks, by the look's atlas. */
  private readonly byLook = new Map<FigureMesh, Map<SkinRef, FigureBatch>>();
  /** Batches of one part of a mesh (`FigureMesh.parts`), by mesh, look (null: its own) and part. */
  private readonly byPart = new Map<FigureMesh, Map<SkinRef | null, FigureBatch[]>>();
  /** Batches with instances this frame, in the order their meshes first appeared. */
  readonly list: FigureBatch[] = [];
  /** Instances in all. */
  total = 0;

  reset(): void {
    for (const b of this.list) b.count = 0;
    this.list.length = 0;
    this.total = 0;
  }

  /**
   * One instance; `yaw` turns its turrets (radians from the hull's forward, right positive), `pitch` raises its guns
   * (`NO_PITCH`: as built), `skin` draws it with one of its model's looks (`lookSkin`) instead of the mesh's own atlas.
   * `part` (0 or more, a mesh with `parts`): only that part of the mesh, so each turret of a figure can be added with
   * its own yaw and elevation (part 0 the hull, part k + 1 its k-th turret).
   */
  add(mesh: FigureMesh, fr: Frame3, scale: number, team: Rgb, alpha = 1, yaw = 0, pitch = NO_PITCH, skin?: SkinRef, part = -1): void {
    let b: FigureBatch | undefined;
    if (part >= 0 && mesh.parts && part * 2 + 1 < mesh.parts.length) {
      let looks = this.byPart.get(mesh);
      if (!looks) this.byPart.set(mesh, (looks = new Map()));
      const look = skin && skin !== mesh.skin ? skin : null;
      let list = looks.get(look);
      if (!list) looks.set(look, (list = []));
      b = list[part];
      if (!b) list[part] = b = { mesh, data: new Float32Array(16 * INSTANCE_STRIDE), count: 0, first: mesh.parts[part * 2], verts: mesh.parts[part * 2 + 1], ...(look ? { skin: look } : {}) };
    } else if (skin && skin !== mesh.skin) {
      let looks = this.byLook.get(mesh);
      if (!looks) this.byLook.set(mesh, (looks = new Map()));
      b = looks.get(skin);
      if (!b) looks.set(skin, (b = { mesh, data: new Float32Array(16 * INSTANCE_STRIDE), count: 0, skin }));
    } else {
      b = this.byMesh.get(mesh);
      if (!b) {
        b = { mesh, data: new Float32Array(64 * INSTANCE_STRIDE), count: 0 };
        this.byMesh.set(mesh, b);
      }
    }
    if (b.count === 0) this.list.push(b);
    if ((b.count + 1) * INSTANCE_STRIDE > b.data.length) {
      const next = new Float32Array(b.data.length * 2);
      next.set(b.data);
      b.data = next;
    }
    const d = b.data;
    const o = b.count * INSTANCE_STRIDE;
    d[o] = fr.o[0];
    d[o + 1] = fr.o[1];
    d[o + 2] = fr.o[2];
    d[o + 3] = scale;
    d[o + 4] = fr.f[0];
    d[o + 5] = fr.f[1];
    d[o + 6] = fr.f[2];
    d[o + 7] = alpha;
    d[o + 8] = fr.u[0];
    d[o + 9] = fr.u[1];
    d[o + 10] = fr.u[2];
    d[o + 11] = Number.isFinite(yaw) ? yaw : 0;
    d[o + 12] = team[0];
    d[o + 13] = team[1];
    d[o + 14] = team[2];
    d[o + 15] = Number.isFinite(pitch) ? pitch : NO_PITCH;
    b.count++;
    this.total++;
  }

  /** Drops what no frame has used lately: a dataset's figures once another is loaded. */
  prune(): void {
    for (const [m, b] of this.byMesh) if (b.count === 0 && !this.list.includes(b)) this.byMesh.delete(m);
    for (const [m, looks] of this.byLook) {
      for (const [k, b] of looks) if (b.count === 0 && !this.list.includes(b)) looks.delete(k);
      if (!looks.size) this.byLook.delete(m);
    }
    for (const [m, looks] of this.byPart) {
      for (const [k, list] of looks) if (list.every((b) => !b || (b.count === 0 && !this.list.includes(b)))) looks.delete(k);
      if (!looks.size) this.byPart.delete(m);
    }
  }
}

const at = [0, 0, 0];

/**
 * The triangles a batch stands for, as the shaders make them: 7 floats a
 * vertex (x, y, z, r, g, b, a) into `out`.
 */
export function expand(b: FigureBatch, out: VertexBuffer, time = 0): void {
  const m = b.mesh.data;
  const d = b.data;
  for (let i = 0; i < b.count; i++) {
    const o = i * INSTANCE_STRIDE;
    const ox = d[o], oy = d[o + 1], oz = d[o + 2], k = d[o + 3];
    const fx = d[o + 4], fy = d[o + 5], fz = d[o + 6], alpha = d[o + 7];
    // A person's stance word in place of its up axis's x: its up is up.
    const stance = d[o + 8] > STANCE_MARK - 0.5 ? d[o + 8] : 0;
    const ux = stance ? 0 : d[o + 8], uy = d[o + 9], uz = d[o + 10];
    const rx = fy * uz - fz * uy, ry = fz * ux - fx * uz, rz = fx * uy - fy * ux;
    const tr = d[o + 12], tg = d[o + 13], tb = d[o + 14];
    const yaw = d[o + 11], pitch = d[o + 15];
    const v0 = b.first ?? 0;
    const v1 = b.verts !== undefined ? v0 + b.verts : b.mesh.count;
    for (let v = v0; v < v1; v++) {
      const p = v * MESH_STRIDE;
      articulate(m, p, m[p], m[p + 1], m[p + 2], yaw, pitch, true, at, time, stance);
      const a = at[0] * k, bb = at[1] * k, c = at[2] * k;
      const tint = tintOf(m[p + 12] > 5.5 ? personTint(m[p + 11] % 8, pitch, m[p + 23] < -0.5) + Math.floor(m[p + 11] / 8) * 8 : m[p + 11]);
      const own: Rgb = tint.wash ? washed([m[p + 3], m[p + 4], m[p + 5]], [tr, tg, tb], tint.amount, tint.person) : [m[p + 3], m[p + 4], m[p + 5]];
      const base: Rgb = tr < 0 ? wreckShade(m[p + 3], m[p + 4], m[p + 5], [-tr, -tg, -tb]) : tint.team ? [tr * own[0], tg * own[1], tb * own[2]] : own;
      articulate(m, p, m[p + 7], m[p + 8], m[p + 9], yaw, pitch, false, at, time, stance);
      const na = at[0], nb = at[1], nc = at[2];
      const lit = shade(base, [fx * na + ux * nb + rx * nc, fy * na + uy * nb + ry * nc, fz * na + uz * nb + rz * nc], m[p + 10]);
      out.vertex(ox + fx * a + ux * bb + rx * c, oy + fy * a + uy * bb + ry * c, oz + fz * a + uz * bb + rz * c, lit[0], lit[1], lit[2], m[p + 6] * alpha);
    }
  }
}
