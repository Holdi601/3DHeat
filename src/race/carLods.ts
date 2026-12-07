/**
 * A version 2 car file's car as the GPU draws it (`carPack.ts` reads the file,
 * `carDraws.ts` places the cars): one level of detail turned into figure meshes
 * (`figures/instances.ts`, 24 floats a vertex, a triangle list), each the
 * figure frame (x forward, y up from the road, z right), in pieces of at most
 * `CHUNK_TRIANGLES` so that no single upload holds up a frame:
 *
 * - `body`: everything that does not turn with a wheel. As the game draws it
 *   (`look` "game"): every part in its own image (version 3) or colour, the
 *   paint the game's livery, decals over it, glass see-through. In the laps'
 *   colours (`look` "laps"): the paint plain in the lap's colour (tinted), no
 *   decals; the rest as in the game.
 * - `lamps`: the tail lamps, tinted, so they glow in the brake's colour.
 * - `wheels`: each wheel about its own hub, its tyre tinted (white: as it is;
 *   the tyre's temperature colour), its rim and disc as they are.
 *
 * A textured part's vertices carry their place in the car's atlas
 * (`carSkin.ts`, `SKIN_AT`); its colour stays the material's, what is drawn
 * until the atlas is on the GPU and in levels drawn without it.
 *
 * Pure arithmetic on the car's data after its gzip, so it runs in a worker
 * (`carLodWorker.ts`) as well as here.
 */

import type { MaterialKind, PackCar, PackMaterial, PackPiece } from './carPack';
import type { CarSkinPlan } from './carSkin';
import { packSkinUv } from '../figures/skinLayout';
import { tintWord } from '../figures/tint';

/** Floats a mesh vertex: `MESH_STRIDE` in `figures/instances.ts` (not imported, so the worker stays small). */
export const STRIDE = 24;
/** Most triangles in one mesh piece: a few megabytes, uploaded within a frame. */
export const CHUNK_TRIANGLES = 16_384;

/** The shine of each kind of material (the figure shader's gloss). */
const GLOSS: Record<MaterialKind, number> = {
  paint: 0.55,
  decal: 0.45,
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
/** A see-through part whose image's alpha says how see-through it is: just under solid, the texel's alpha the rest. */
const TEXEL_ALPHA = 0.99;
/** Decals are lifted off the paint they lie on by this much along their normal, metres, so the two never fight. */
const DECAL_LIFT = 0.002;
/** Where a mesh vertex keeps its atlas place (`SKIN_AT` in `figures/instances.ts`). */
const SKIN_AT = 23;

/** How the cars look: as the game draws them, or plain in each lap's colour so the laps are told apart. */
export type CarLook = 'game' | 'laps';

/** How a level is built: the look, and the car's atlas for a level drawn big enough to show its images. */
export interface LodOptions {
  look?: CarLook;
  skin?: CarSkinPlan | null;
}

/** One level of a car as meshes, each a `STRIDE`-float triangle list. */
export interface LodMeshes {
  body: Float32Array[];
  lamps: Float32Array[];
  /**
   * The body's decals, drawn only once the car's atlas is on the GPU (`carDraws.ts`): without their images they would
   * be patches of their average colour. Empty in a level without the atlas, and in the laps' colours.
   */
  decals: Float32Array[];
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
export function buildLod(raw: ArrayBuffer, car: LodCar, lod: number, mirror: boolean, opts: LodOptions = {}): LodMeshes {
  const look = opts.look ?? 'game';
  const skin = opts.skin ?? null;
  const level = car.lods?.[lod];
  const materials = car.materials ?? [];
  if (!level) throw new Error(`car file: ${car.key}: no level ${lod}`);
  const ground = car.wheels.reduce((sum, w) => sum + (w[1] - w[3]), 0) / car.wheels.length;
  const side = mirror ? -1 : 1;
  const body = new Builder();
  const lamps = new Builder();
  const decals = new Builder();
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
        return m?.kind === 'taillight' ? lamps : m?.kind === 'decal' ? decals : body;
      }, materials, ground, side, pivot, look, skin);
    }
  }
  return { body: body.done(), lamps: lamps.done(), decals: decals.done(), wheels: wheels.map((w) => w.done()), hubs, triangles };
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
  look: CarLook,
  skin: CarSkinPlan | null,
): void {
  if (pc.vertexAt + pc.vertices * 6 > raw.byteLength || pc.faceAt + pc.faces * 6 > raw.byteLength) throw new Error(`car file: ${key}: a piece past its data`);
  const pos = new Int16Array(raw, pc.vertexAt, pc.vertices * 3);
  const nrm = pc.normalAt >= 0 ? new Int8Array(raw, pc.normalAt, pc.vertices * 3) : null;
  const faces = new Uint16Array(raw, pc.faceAt, pc.faces * 3);
  const uvs = (at: number | undefined) => {
    if (at === undefined || at < 0) return null;
    if (at % 4 !== 0 || at + pc.vertices * 8 > raw.byteLength) throw new Error(`car file: ${key}: texture coordinates past its data`);
    return new Float32Array(raw, at, pc.vertices * 2);
  };
  const uv1 = skin ? uvs(pc.uvAt) : null;
  const uv2 = skin ? uvs(pc.uv2At) : null;
  // The figure frame: forward (the file's z), up from the road, right (the file's x; mirrored, the left).
  const px = (v: number) => pos[v * 3 + 2] / 1000 - pivot[0];
  const py = (v: number) => pos[v * 3 + 1] / 1000 - ground - pivot[1];
  const pz = (v: number) => (side * pos[v * 3]) / 1000 - pivot[2];
  let face = 0;
  for (const [mat, count] of pc.groups) {
    const m = materials[mat];
    const kind: MaterialKind = m?.kind ?? 'other';
    // In the laps' colours a livery's decals are left out (the paint under them is the lap's); so are they in a level
    // drawn without the car's images, where they would be patches of their average colour.
    if (kind === 'decal' && (look === 'laps' || !skin)) {
      face += count;
      continue;
    }
    const s = surface(m, kind, look);
    const cellAt = skin && s.textured ? (skin.cellOf[mat] ?? -1) : -1;
    const uv = cellAt >= 0 ? ((m?.uvSet ?? 0) === 1 ? uv2 : uv1) : null;
    const cell = uv ? skin!.cells[cellAt] : null;
    const alpha = cell?.png && s.texelAlpha ? TEXEL_ALPHA : s.alpha;
    const tint = tintWord(s.team, false, cell ? s.cut : 0);
    const [r, g, b] = s.colour;
    const gloss = s.gloss;
    const lift = kind === 'decal' ? DECAL_LIFT : 0;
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
      // A triangle's texture coordinates moved by whole images to start within the first: the atlas does not repeat.
      let du = 0;
      let dv = 0;
      if (uv && cell) {
        du = Math.floor(Math.min(uv[v0 * 2], uv[v1 * 2], uv[v2 * 2]));
        dv = Math.floor(Math.min(uv[v0 * 2 + 1], uv[v1 * 2 + 1], uv[v2 * 2 + 1]));
        if (!Number.isFinite(du) || !Number.isFinite(dv)) du = dv = 0;
      }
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
        if (lift) {
          const l = Math.hypot(d[p + 7], d[p + 8], d[p + 9]) || 1;
          d[p] += (d[p + 7] / l) * lift;
          d[p + 1] += (d[p + 8] / l) * lift;
          d[p + 2] += (d[p + 9] / l) * lift;
        }
        d[p + 10] = gloss;
        d[p + 11] = tint;
        // 12-22: no joint (kind 0), no edge code: zero as made. 23: the place in the atlas (0: none).
        if (uv && cell) d[p + SKIN_AT] = packSkinUv(cell, uv[v * 2] - du, uv[v * 2 + 1] - dv, skin!.w, skin!.h);
      }
    }
    face += count;
  }
}

/** How a material is drawn: its colour (and whether the instance's colour tints it), alpha, cut-out, shine, image. */
interface Surface {
  colour: [number, number, number];
  team: boolean;
  alpha: number;
  blend: boolean;
  /** Its image's own alpha says how see-through it is (a PNG); else `alpha` does. */
  texelAlpha: boolean;
  cut: number;
  gloss: number;
  textured: boolean;
}

function surface(m: PackMaterial | undefined, kind: MaterialKind, look: CarLook): Surface {
  const own: [number, number, number] = [m?.colour[0] ?? 0.5, m?.colour[1] ?? 0.5, m?.colour[2] ?? 0.5];
  const blend = m?.alphaMode === 'BLEND' || (m?.alphaMode === undefined && kind === 'glass');
  // See-through: its own alpha, else glass's. Opaque or cut out when the file says so; else (version 2) its alpha.
  const alpha = blend ? (m?.alpha ?? (kind === 'glass' ? GLASS_ALPHA : 1)) : m?.alphaMode === undefined ? (m?.alpha ?? 1) : 1;
  const gloss = m?.roughness !== undefined ? Math.max(0.02, Math.min(0.9, 1 - m.roughness)) : GLOSS[kind];
  const textured = m?.texture !== undefined;
  const base: Surface = {
    colour: own,
    team: false,
    alpha,
    blend,
    // A PNG's own alpha says how see-through it is, where the material gives none.
    texelAlpha: blend && m?.alpha === undefined,
    cut: m?.alphaMode === 'MASK' ? (m.alphaCutoff ?? 0.5) : 0,
    gloss,
    textured,
  };
  // The paint in the lap's colour, a shade under it as a built figure's hull; never its image.
  if (kind === 'paint' && look === 'laps') return { ...base, colour: [PAINT_TONE, PAINT_TONE, PAINT_TONE], team: true, textured: false, cut: 0 };
  // The tail lamps in the brake's colour.
  if (kind === 'taillight') return { ...base, colour: [1, 1, 1], team: true, textured: false, cut: 0 };
  // A tyre tinted by its instance's colour: white as it is, else its temperature's (`carDraws.ts` evens out its shade).
  if (kind === 'tyre') return { ...base, team: true };
  return base;
}

/** How much brighter a car's tyre temperature colour is given than meant, so a dark tyre shows it: 1 / the tyres' shade. */
export function tyreGain(car: Pick<PackCar, 'materials'>): number {
  const tyres = (car.materials ?? []).filter((m) => m.kind === 'tyre');
  if (!tyres.length) return 1;
  const lum = tyres.reduce((s, m) => s + 0.299 * m.colour[0] + 0.587 * m.colour[1] + 0.114 * m.colour[2], 0) / tyres.length;
  return Math.max(1, Math.min(TYRE_GAIN_MAX, TYRE_SHOWN / Math.max(lum, 1e-3)));
}
/** A temperature colour on a tyre: the tyre's shade times the gain lands about here. */
const TYRE_SHOWN = 0.85;
const TYRE_GAIN_MAX = 10;

/** The sizes of a car's levels, finest first: triangles each. */
export function lodTriangles(car: Pick<PackCar, 'lods'>): number[] {
  return (car.lods ?? []).map((l) => l.parts.reduce((n, p) => n + p.pieces.reduce((m, pc) => m + pc.faces, 0), 0));
}
