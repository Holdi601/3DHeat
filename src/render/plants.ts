/**
 * A level's plants: trees and bushes placed by the hundred thousand, drawn
 * instanced and never melted into the level's triangle soup.
 *
 * A level file carries them as glTF `EXT_mesh_gpu_instancing` nodes named
 * `plants:<map> <kind>` (docs/model-levels.md, "Plants"): one small shape per
 * kind (`near`), a coarser one for far off (`extras.lods[0]`, `far`), and every
 * tree's place, turn and size. `modelParse.ts` reads them into `LevelPlants`
 * (`buildPlants`), sorted kind by kind into square patches of the map in
 * Z-order, so the trees of one patch are one run of the instance buffer and
 * neighbouring patches lie side by side.
 *
 * Each frame only the patches are looked at, never the trees (`planPlants`):
 * a patch out of view is left out, one whose tallest tree would be under
 * `PLANT_SKIP_PX` pixels too (the ground's own tint stands in for a forest that
 * far off), one under `PLANT_NEAR_PX` takes the far shape, the rest the near
 * one. Patches next to each other with the same answer become one draw. The
 * instance buffer is written once, when the level arrives, a slice a frame
 * (`PLANT_UPLOAD_BYTES`); nothing is written per frame.
 *
 * The shapes are lit by the level's own mesh shader (WebGL2 `MESH_FS`, WebGPU
 * `fsMesh`), so they follow the level's light, brightness, slice and distance
 * cut like any other solid part of it.
 */

/** Floats per tree in the instance buffer: x, y, z (the trunk's foot), size, turn about +y (radians). */
export const PLANT_FLOATS = 5;
/** A patch whose tallest tree would be smaller than this many pixels is not drawn. */
export const PLANT_SKIP_PX = 2;
/** Below this many pixels a patch's trees take the far shape. */
export const PLANT_NEAR_PX = 28;
/** Instance bytes written to the GPU a frame at most while a level's plants arrive. */
export const PLANT_UPLOAD_BYTES = 4 * 1024 * 1024;
/** Patches per side at most (a power of two): 4,096 patches to look at a frame. */
export const PLANT_MAX_GRID = 64;
/** Trees a patch should hold on average, which sets the grid on a smaller level. */
const TREES_PER_PATCH = 256;

/** One shape of a kind: interleaved position + normal (6 floats a vertex), colour (3), triangles. */
export interface PlantShape {
  vertices: Float32Array;
  colours: Float32Array;
  indices: Uint32Array;
}

export interface PlantKind {
  /** The kind as the file names it (`extras.kind`, else the node's name). */
  name: string;
  /** The near shape's height at size 1 (its top, from the trunk's foot). */
  height: number;
  near: PlantShape;
  /** The far shape; the near one where the file has none. */
  far: PlantShape;
}

export interface LevelPlants {
  kinds: PlantKind[];
  /** `PLANT_FLOATS` per tree, kind by kind, each kind's in patch order. */
  instances: Float32Array;
  count: number;
  /** Patches per side (a power of two), the grid's corner and a patch's side, in level units. */
  grid: number;
  minX: number;
  minZ: number;
  cell: number;
  /** Per kind, `grid * grid + 1` tree indices: where each patch's trees start, and the kind's end. */
  starts: Uint32Array;
  /** Per patch: lowest foot, highest top, tallest tree (level units); a patch without trees has min > max. */
  patchY: Float32Array;
}

/** Interleaves the low bits of x and z: the Z-order of a cell of the grid. */
export function morton(x: number, z: number): number {
  const spread = (v: number) => {
    v &= 0xffff;
    v = (v | (v << 8)) & 0x00ff00ff;
    v = (v | (v << 4)) & 0x0f0f0f0f;
    v = (v | (v << 2)) & 0x33333333;
    v = (v | (v << 1)) & 0x55555555;
    return v;
  };
  return (spread(x) | (spread(z) << 1)) >>> 0;
}

/** Patches per side for this many trees: enough that a patch holds a few hundred, at most `PLANT_MAX_GRID`. */
export function plantGrid(count: number): number {
  let n = 1;
  while (n < PLANT_MAX_GRID && n * n * TREES_PER_PATCH < count) n *= 2;
  return n;
}

/**
 * The plants as the renderers take them: `trees` is `PLANT_FLOATS` per tree in any order, `kindOf` each tree's
 * kind. A counting sort by (kind, patch): linear in the trees, done once in the model worker.
 */
export function buildPlants(kinds: PlantKind[], trees: Float32Array, kindOf: Uint16Array): LevelPlants {
  const count = kindOf.length;
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    const x = trees[i * PLANT_FLOATS];
    const z = trees[i * PLANT_FLOATS + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!count) minX = minZ = maxX = maxZ = 0;
  const grid = plantGrid(count);
  const patches = grid * grid;
  // A hair over the extent, so the furthest tree still falls in the last patch.
  const cell = Math.max(maxX - minX, maxZ - minZ, 1e-3) / grid * (1 + 1e-6);
  const key = new Uint32Array(count);
  const slots = kinds.length * patches;
  const counts = new Uint32Array(slots + 1);
  const patchY = new Float32Array(patches * 3);
  for (let p = 0; p < patches; p++) {
    patchY[p * 3] = Infinity;
    patchY[p * 3 + 1] = -Infinity;
  }
  for (let i = 0; i < count; i++) {
    const o = i * PLANT_FLOATS;
    const ix = Math.min(grid - 1, Math.max(0, Math.floor((trees[o] - minX) / cell)));
    const iz = Math.min(grid - 1, Math.max(0, Math.floor((trees[o + 2] - minZ) / cell)));
    const p = morton(ix, iz);
    const k = Math.min(kinds.length - 1, kindOf[i]);
    key[i] = k * patches + p;
    counts[key[i]]++;
    const y = trees[o + 1];
    const tall = Math.abs(trees[o + 3]) * kinds[k].height;
    if (y < patchY[p * 3]) patchY[p * 3] = y;
    if (y + tall > patchY[p * 3 + 1]) patchY[p * 3 + 1] = y + tall;
    if (tall > patchY[p * 3 + 2]) patchY[p * 3 + 2] = tall;
  }
  // Exclusive prefix sums: where each (kind, patch) begins.
  const starts = new Uint32Array(kinds.length * (patches + 1));
  const at = new Uint32Array(slots);
  let run = 0;
  for (let k = 0; k < kinds.length; k++) {
    for (let p = 0; p < patches; p++) {
      const s = k * patches + p;
      starts[k * (patches + 1) + p] = run;
      at[s] = run;
      run += counts[s];
    }
    starts[k * (patches + 1) + patches] = run;
  }
  const instances = new Float32Array(count * PLANT_FLOATS);
  for (let i = 0; i < count; i++) {
    const d = at[key[i]]++ * PLANT_FLOATS;
    const o = i * PLANT_FLOATS;
    for (let f = 0; f < PLANT_FLOATS; f++) instances[d + f] = trees[o + f];
  }
  return { kinds, instances, count, grid, minX, minZ, cell, starts, patchY };
}

/** The GPU bytes of a level's plants: the instances and every shape. */
export function plantBytes(p: LevelPlants): number {
  let b = p.instances.byteLength;
  for (const k of p.kinds) {
    for (const s of k.far === k.near ? [k.near] : [k.near, k.far]) b += s.vertices.byteLength + s.colours.byteLength + s.indices.byteLength;
  }
  return b;
}

/** How a frame sees the world, for the pixel size of a tree: one of the two is non-zero. */
export interface PlantView {
  /** Camera position. */
  camera: ArrayLike<number>;
  /** Focal length in pixels (perspective), else 0. */
  focalPx: number;
  /** World size of a pixel (orthographic), else 0. */
  orthoPx: number;
}

/** The pixel scale of a projection (`FrameParams.proj`, column-major) at a viewport `height` pixels high. */
export function plantPixels(proj: ArrayLike<number>, height: number, perspective: boolean): { focalPx: number; orthoPx: number } {
  const sy = Math.abs(proj[5]) || 1;
  return perspective ? { focalPx: (sy * height) / 2, orthoPx: 0 } : { focalPx: 0, orthoPx: 2 / (sy * Math.max(1, height)) };
}

/**
 * This frame's draws, rebuilt in place: `list` holds (kind, shape 0 near / 1 far, first tree, trees) four ints a
 * draw, `draws` of them; `trees` how many trees they draw.
 */
export class PlantPlan {
  list = new Int32Array(256 * 4);
  draws = 0;
  trees = 0;
  private lod = new Int8Array(0);

  private push(kind: number, shape: number, first: number, n: number): void {
    if (n <= 0) return;
    if ((this.draws + 1) * 4 > this.list.length) {
      const grown = new Int32Array(this.list.length * 2);
      grown.set(this.list);
      this.list = grown;
    }
    const o = this.draws * 4;
    this.list[o] = kind;
    this.list[o + 1] = shape;
    this.list[o + 2] = first;
    this.list[o + 3] = n;
    this.draws++;
    this.trees += n;
  }

  /**
   * Patch by patch: out of view (`planes`, six of `frustumPlanes`), or its tallest tree under `PLANT_SKIP_PX`, left
   * out; under `PLANT_NEAR_PX` far; else near. Then kind by kind, the patches in order with one answer run together.
   */
  plan(p: LevelPlants, planes: Float32Array | null, view: PlantView): void {
    this.draws = 0;
    this.trees = 0;
    const patches = p.grid * p.grid;
    if (this.lod.length !== patches) this.lod = new Int8Array(patches);
    const cx = view.camera[0];
    const cy = view.camera[1];
    const cz = view.camera[2];
    const half = p.grid;
    for (let code = 0; code < patches; code++) {
      const lo = p.patchY[code * 3];
      const hi = p.patchY[code * 3 + 1];
      if (!(lo <= hi)) {
        this.lod[code] = -1;
        continue;
      }
      // The patch's cell from its Z-order code.
      let ix = 0;
      let iz = 0;
      for (let b = 0; (1 << b) < half; b++) {
        ix |= ((code >>> (2 * b)) & 1) << b;
        iz |= ((code >>> (2 * b + 1)) & 1) << b;
      }
      const x0 = p.minX + ix * p.cell;
      const z0 = p.minZ + iz * p.cell;
      const x1 = x0 + p.cell;
      const z1 = z0 + p.cell;
      if (planes && outside(planes, x0, lo, z0, x1, hi, z1)) {
        this.lod[code] = -1;
        continue;
      }
      const tall = p.patchY[code * 3 + 2];
      let px: number;
      if (view.focalPx > 0) {
        const dx = Math.max(x0 - cx, 0, cx - x1);
        const dy = Math.max(lo - cy, 0, cy - hi);
        const dz = Math.max(z0 - cz, 0, cz - z1);
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        px = d < 1e-6 ? Infinity : (tall * view.focalPx) / d;
      } else {
        px = view.orthoPx > 0 ? tall / view.orthoPx : Infinity;
      }
      this.lod[code] = px < PLANT_SKIP_PX ? -1 : px < PLANT_NEAR_PX ? 1 : 0;
    }
    const stride = patches + 1;
    for (let k = 0; k < p.kinds.length; k++) {
      const base = k * stride;
      // Open run: its shape and its first tree; -1 none.
      let shape = -1;
      let first = 0;
      for (let code = 0; code < patches; code++) {
        const s = p.starts[base + code];
        const e = p.starts[base + code + 1];
        if (e === s) continue; // none of this kind here: it neither breaks nor extends a run
        const l = this.lod[code];
        if (l !== shape) {
          if (shape >= 0) this.push(k, shape, first, s - first);
          shape = l;
          first = s;
        }
      }
      if (shape >= 0) this.push(k, shape, first, p.starts[base + patches] - first);
    }
  }
}

function outside(planes: Float32Array, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): boolean {
  for (let i = 0; i + 3 < planes.length; i += 4) {
    const a = planes[i];
    const b = planes[i + 1];
    const c = planes[i + 2];
    const d = planes[i + 3];
    if (a * (a >= 0 ? x1 : x0) + b * (b >= 0 ? y1 : y0) + c * (c >= 0 ? z1 : z0) + d < 0) return true;
  }
  return false;
}

/**
 * Where each shape lies in the one vertex, colour and index buffer a backend makes of them: per kind
 * [near first index, near index count, far first index, far index count] (indices already offset to the shared
 * vertex buffer), and the three arrays.
 */
export function plantShapes(p: LevelPlants): { vertices: Float32Array; colours: Float32Array; indices: Uint32Array; spans: Uint32Array } {
  let nv = 0;
  let ni = 0;
  const shapes: PlantShape[] = [];
  for (const k of p.kinds) {
    for (const s of [k.near, k.far]) {
      if (shapes.includes(s)) continue;
      shapes.push(s);
      nv += s.vertices.length / 6;
      ni += s.indices.length;
    }
  }
  const vertices = new Float32Array(nv * 6);
  const colours = new Float32Array(nv * 3);
  const indices = new Uint32Array(ni);
  const placed = new Map<PlantShape, [number, number]>();
  let v = 0;
  let i = 0;
  for (const s of shapes) {
    vertices.set(s.vertices, v * 6);
    colours.set(s.colours.subarray(0, (s.vertices.length / 6) * 3), v * 3);
    for (let j = 0; j < s.indices.length; j++) indices[i + j] = s.indices[j] + v;
    placed.set(s, [i, s.indices.length]);
    v += s.vertices.length / 6;
    i += s.indices.length;
  }
  const spans = new Uint32Array(p.kinds.length * 4);
  p.kinds.forEach((k, n) => {
    spans.set(placed.get(k.near)!, n * 4);
    spans.set(placed.get(k.far)!, n * 4 + 2);
  });
  return { vertices, colours, indices, spans };
}

/** WebGL2's vertex stage: the shape's corner turned, sized and moved to its tree; `MESH_FS` lights it. */
export const PLANT_GLSL_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aColour;
layout(location = 5) in vec4 aPlant;
layout(location = 6) in float aTurn;
uniform mat4 uViewProj;
out vec3 vNormal;
out vec3 vWorld;
out vec3 vColour;
out vec2 vUv;
out vec4 vTile;
void main() {
  float c = cos(aTurn);
  float s = sin(aTurn);
  // A turn about +y as glTF's quaternion (0, sin a/2, 0, cos a/2) makes it: x' = c x + s z, z' = -s x + c z.
  vec3 p = aPos * aPlant.w;
  vec3 world = aPlant.xyz + vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
  vNormal = vec3(c * aNormal.x + s * aNormal.z, aNormal.y, -s * aNormal.x + c * aNormal.z);
  vWorld = world;
  vColour = aColour;
  vUv = vec2(-1.0);
  vTile = vec4(0.0);
  gl_Position = uViewProj * vec4(world, 1.0);
}
`;

/** WebGPU's vertex stage, for a module that has the level's mesh shader (`MESH_NATIVE_WGSL`) before it. */
export const PLANT_WGSL_VS = /* wgsl */ `
@vertex
fn vsPlant(
  @location(0) position : vec3<f32>,
  @location(1) normal : vec3<f32>,
  @location(2) colour : vec3<f32>,
  @location(5) plant : vec4<f32>,
  @location(6) turn : f32,
) -> MeshOut {
  var out : MeshOut;
  let c = cos(turn);
  let s = sin(turn);
  let p = position * plant.w;
  let world = plant.xyz + vec3<f32>(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
  out.normal = vec3<f32>(c * normal.x + s * normal.z, normal.y, -s * normal.x + c * normal.z);
  out.world = world;
  out.colour = colour;
  out.uv = vec2<f32>(-1.0);
  out.tile = vec4<f32>(0.0);
  out.pos = u.viewProj * vec4<f32>(world, 1.0);
  return out;
}
`;
