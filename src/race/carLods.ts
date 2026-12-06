/**
 * A version 2 car file's car as the GPU draws it (`carPack.ts` reads the file,
 * `carDraws.ts` places the cars): one level of detail turned into figure meshes
 * (`figures/instances.ts`, 24 floats a vertex, a triangle list), each the
 * figure frame (x forward, y up from the road, z right), in pieces of at most
 * `CHUNK_TRIANGLES` so that no single upload holds up a frame:
 *
 * - `body`: everything that does not turn with a wheel. Paint takes the lap's
 *   colour (tinted), the rest keeps its material's colour; glass is
 *   see-through.
 * - `lamps`: the tail lamps, tinted, so they glow in the brake's colour.
 * - `wheels`: each wheel about its own hub, its tyre tinted (the tyre's
 *   temperature colour, or rubber), its rim and disc in their colours.
 *
 * Pure arithmetic on the car's data after its gzip, so it runs in a worker
 * (`carLodWorker.ts`) as well as here.
 */

import type { MaterialKind, PackCar, PackPiece } from './carPack';

/** Floats a mesh vertex: `MESH_STRIDE` in `figures/instances.ts` (not imported, so the worker stays small). */
export const STRIDE = 24;
/** Most triangles in one mesh piece: a few megabytes, uploaded within a frame. */
export const CHUNK_TRIANGLES = 16_384;

/** The shine of each kind of material (the figure shader's gloss). */
const GLOSS: Record<MaterialKind, number> = {
  paint: 0.55,
  glass: 0.85,
  light: 0.6,
  taillight: 0.4,
  tyre: 0.04,
  rim: 0.6,
  chrome: 0.85,
  trim: 0.15,
  interior: 0.1,
  other: 0.3,
};
/** The share of the lap's colour a painted face shows, as a built figure's hull (`HULL_TONE`). */
const PAINT_TONE = 0.9;
/** Glass with no alpha of its own. */
const GLASS_ALPHA = 0.5;

/** One level of a car as meshes, each a `STRIDE`-float triangle list. */
export interface LodMeshes {
  body: Float32Array[];
  lamps: Float32Array[];
  /** FL, FR, RL, RR, each about its hub; empty when the level has no such wheel. */
  wheels: Float32Array[][];
  /** Each wheel's hub in the figure frame (forward, up, right), and its radius. */
  hubs: { at: [number, number, number]; radius: number }[];
  triangles: number;
}

/** The parts of a car's header this needs. */
export type LodCar = Pick<PackCar, 'key' | 'wheels' | 'materials' | 'lods' | 'rawBytes'>;

/**
 * Level `lod` of a car from its data. `mirror`: the car's right side drawn on the
 * left (a lap whose game is mirrored, `LapMotion.wheelSide` -1).
 */
export function buildLod(raw: ArrayBuffer, car: LodCar, lod: number, mirror: boolean): LodMeshes {
  const level = car.lods?.[lod];
  const materials = car.materials ?? [];
  if (!level) throw new Error(`car file: ${car.key}: no level ${lod}`);
  const ground = car.wheels.reduce((sum, w) => sum + (w[1] - w[3]), 0) / car.wheels.length;
  const side = mirror ? -1 : 1;
  const body = new Builder();
  const lamps = new Builder();
  const wheels = [0, 1, 2, 3].map(() => new Builder());
  const hubs = car.wheels.map((w) => ({ at: [w[2], w[1] - ground, w[0] * side] as [number, number, number], radius: w[3] }));
  let triangles = 0;
  for (const part of level.parts) {
    const wheel = part.role === 'wheel' ? part.wheel! : -1;
    // A wheel's vertices about its hub (the file's pivot), the body's about the car.
    const pivot: [number, number, number] = wheel >= 0 ? [part.pivot[2], part.pivot[1] - ground, part.pivot[0] * side] : [0, 0, 0];
    if (wheel >= 0) hubs[wheel].at = pivot;
    for (const pc of part.pieces) {
      triangles += pc.faces;
      emitPiece(raw, car.key, pc, (mat) => {
        const m = materials[mat];
        if (wheel >= 0) return wheels[wheel];
        return m?.kind === 'taillight' ? lamps : body;
      }, materials, ground, side, pivot);
    }
  }
  return { body: body.done(), lamps: lamps.done(), wheels: wheels.map((w) => w.done()), hubs, triangles };
}

/** Triangles into pieces of at most `CHUNK_TRIANGLES`. */
class Builder {
  private readonly chunks: Float32Array[] = [];
  private cur = new Float32Array(0);
  private at = 0;

  /** Room for one more triangle; returns the offset to write it at. */
  next(): number {
    if (this.at >= this.cur.length) {
      if (this.cur.length) this.chunks.push(this.cur);
      this.cur = new Float32Array(CHUNK_TRIANGLES * 3 * STRIDE);
      this.at = 0;
    }
    const o = this.at;
    this.at += 3 * STRIDE;
    return o;
  }

  get data(): Float32Array {
    return this.cur;
  }

  done(): Float32Array[] {
    const out = this.chunks.slice();
    if (this.at) out.push(this.at === this.cur.length ? this.cur : this.cur.slice(0, this.at));
    return out;
  }
}

function emitPiece(
  raw: ArrayBuffer,
  key: string,
  pc: PackPiece,
  target: (material: number) => Builder,
  materials: NonNullable<PackCar['materials']>,
  ground: number,
  side: number,
  pivot: [number, number, number],
): void {
  if (pc.vertexAt + pc.vertices * 6 > raw.byteLength || pc.faceAt + pc.faces * 6 > raw.byteLength) throw new Error(`car file: ${key}: a piece past its data`);
  const pos = new Int16Array(raw, pc.vertexAt, pc.vertices * 3);
  const nrm = pc.normalAt >= 0 ? new Int8Array(raw, pc.normalAt, pc.vertices * 3) : null;
  const faces = new Uint16Array(raw, pc.faceAt, pc.faces * 3);
  // The figure frame: forward (the file's z), up from the road, right (the file's x; mirrored, the left).
  const px = (v: number) => pos[v * 3 + 2] / 1000 - pivot[0];
  const py = (v: number) => pos[v * 3 + 1] / 1000 - ground - pivot[1];
  const pz = (v: number) => (side * pos[v * 3]) / 1000 - pivot[2];
  let face = 0;
  for (const [mat, count] of pc.groups) {
    const m = materials[mat];
    const kind: MaterialKind = m?.kind ?? 'other';
    const tint = kind === 'paint' || kind === 'taillight' || kind === 'tyre' ? 1 : 0;
    const tone = kind === 'paint' ? PAINT_TONE : 1;
    const r = tint ? tone : (m?.colour[0] ?? 0.5);
    const g = tint ? tone : (m?.colour[1] ?? 0.5);
    const b = tint ? tone : (m?.colour[2] ?? 0.5);
    const alpha = kind === 'glass' ? (m?.alpha ?? GLASS_ALPHA) : (m?.alpha ?? 1);
    const gloss = GLOSS[kind];
    const out = target(mat);
    for (let k = face; k < face + count; k++) {
      const v0 = faces[k * 3];
      // Mirrored, the corners go the other way round so the faces keep their outside.
      const v1 = faces[k * 3 + (side > 0 ? 1 : 2)];
      const v2 = faces[k * 3 + (side > 0 ? 2 : 1)];
      if (v0 >= pc.vertices || v1 >= pc.vertices || v2 >= pc.vertices) throw new Error(`car file: ${key}: a face past its vertices`);
      // The face's own normal, where the file has none for its corners.
      let fx = 0;
      let fy = 0;
      let fz = 0;
      if (!nrm) {
        const ax = px(v1) - px(v0), ay = py(v1) - py(v0), az = pz(v1) - pz(v0);
        const bx = px(v2) - px(v0), by = py(v2) - py(v0), bz = pz(v2) - pz(v0);
        fx = ay * bz - az * by;
        fy = az * bx - ax * bz;
        fz = ax * by - ay * bx;
        const l = Math.hypot(fx, fy, fz) || 1;
        fx /= l;
        fy /= l;
        fz /= l;
      }
      const o = out.next();
      const d = out.data;
      for (const [c, v] of [[0, v0], [1, v1], [2, v2]] as const) {
        const p = o + c * STRIDE;
        d[p] = px(v);
        d[p + 1] = py(v);
        d[p + 2] = pz(v);
        d[p + 3] = r;
        d[p + 4] = g;
        d[p + 5] = b;
        d[p + 6] = alpha;
        if (nrm) {
          d[p + 7] = nrm[v * 3 + 2] / 127;
          d[p + 8] = nrm[v * 3 + 1] / 127;
          d[p + 9] = (side * nrm[v * 3]) / 127;
        } else {
          d[p + 7] = fx;
          d[p + 8] = fy;
          d[p + 9] = fz;
        }
        d[p + 10] = gloss;
        d[p + 11] = tint;
        // 12-23: no joint (kind 0), no edge code: zero as made.
      }
    }
    face += count;
  }
}

/** The sizes of a car's levels, finest first: triangles each. */
export function lodTriangles(car: Pick<PackCar, 'lods'>): number[] {
  return (car.lods ?? []).map((l) => l.parts.reduce((n, p) => n + p.pieces.reduce((m, pc) => m + pc.faces, 0), 0));
}
