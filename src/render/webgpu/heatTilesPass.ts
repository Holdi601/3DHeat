/**
 * Heat tiles into the heat target (Stage 6, `render/heatTiles/`): each visible
 * tile one quad on the ground, its counts as density, added like the splat
 * (blend one/one) so exposure, curve and colour map apply as to rows. Tiles
 * live in a texture array (one layer each), reused least recently drawn;
 * at most UPLOADS_PER_FRAME new layers a frame, so a burst of arriving tiles
 * never stalls a frame - the rest come on the next ones (`uploadsPending`).
 *
 * With the draw's `kernel` each cell is drawn as the rows' sprite would draw
 * its rows (all at the cell's centre): the quad grows by the sprite's reach,
 * and a pixel adds up the cells of this tile within the sprite's radius, each
 * by the sprite's ramp - a convolution, seamless across tiles because the
 * blend adds each tile's part. The radius is the rows' (the pixel clamp at the
 * pixel's depth) but never under `KERNEL_MIN_CELLS` cells, its heat kept. The
 * sprites face the camera as the rows' do: a cell's distance is measured
 * across the view (the ground seen at a slant brings cells along the view
 * closer), so the quad reaches further along the view and the pixel reads
 * more cells that way (`stretch`, at most `KERNEL_STRETCH` times).
 *
 * Team colours (`components` 4) come from a second array of half-float RGBA
 * layers: per cell the heat and the group colour sums the splat writes
 * (heat, a, b, L), scaled to 1 per tile (`amp`). Heat alone into a team
 * colour target is drawn neutral (L at `TEAM_LIGHTNESS`).
 *
 * Tiles that carry their cells' height (`HEIGHT` x `HEIGHT` mean heights,
 * tileFormat.ts) are drawn as a grid of `HEIGHT` x `HEIGHT` quads lifted to
 * that height (times the vertical axis's scale `sv`), so the heat lies on the
 * data's ground as its rows do; the heights live in a third array beside each
 * bank's (one small layer per tile layer). A tile without lies flat at `ground`.
 */

import { CUT_LANES, cutWgsl, NO_CUT } from '../../cut/draw';
import { TEAM_LIGHTNESS } from '../colors';
import { holeTexels, KERNEL_MIN_CELLS, type HeatTileDraw } from '../heatTiles/source';
import { HEIGHT, TILE } from '../heatTiles/tileFormat';
import { CURVE_LUT_SIZE } from '../../state/curve';

export const TILE_LAYERS = 192;
/** Half-float RGBA layers (512 KB each), made the first time team colours draw. */
export const TILE_LAYERS_RGBA = 160;
export const TILE_UPLOADS_PER_FRAME = 6;
export const TILE_INST_FLOATS = 20;
/** The view, the kernel's numbers and the cut's lanes (`U` of the shader). */
export const TILE_UNIFORM_BYTES = 128 + CUT_LANES * 4 + 16;
/** Quads each way a tile with heights is drawn with: one per height cell. */
export const TILE_GRID = HEIGHT;
/** Cells each way a pixel reads at most (the LOD keeps the sprite within `KERNEL_CELLS`; a slanted view reads more along it). */
export const KERNEL_TAPS = 12;
/** How much further than its radius a sprite reaches along the ground seen at a slant, at most (a view 14 degrees over the ground). */
export const KERNEL_STRETCH = 4;

export const HEAT_TILES_WGSL = /* wgsl */ `
override FOUR: bool = false;
struct U {
  viewProj: mat4x4<f32>,
  ground: f32, scale: f32, kernelOn: f32, perspective: f32,
  radius: f32, minPx: f32, maxPx: f32, pxPerUnit: f32,
  centre: f32, edge: f32, falloff: f32, smoothRamp: f32,
  keepMass: f32, neutralL: f32, useCurve: f32, holeW: f32,
  // The data's cut (cut/draw.ts), by the cells' mean height.
  cutLo: vec4<f32>, cutHi: vec4<f32>, cutSlab: vec4<f32>,
  // The camera: what viewProj is relative to.
  origin: vec4<f32>,
};
// neutralL < 0: the tiles carry the rate map's sums (R, P, R) and the pass writes (R, P, S, 0).
// hole: the cells (texel units, min / max) where rows draw instead, weighing u.holeW.
// lift: (has heights, the vertical scale, quads each way, 0): heights times the scale, else flat at u.ground.
struct Inst { rect: vec4<f32>, uv: vec4<f32>, k: f32, layer: f32, cell: f32, reach: f32, hole: vec4<f32>, lift: vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
${cutWgsl('u.cutLo', 'u.cutHi', 'u.cutSlab')}
// What is left of the heat at a place of a tile. Tiles without heights lie flat, wherever their rows were: never cut by height.
fn cutLeft(world: vec3<f32>, lifted: bool) -> f32 {
  let y = select(clamp(0.0, u.cutLo.y, u.cutHi.y), world.y, lifted);
  return select(1.0, u.cutLo.w, cutAway(vec3<f32>(world.x, y, world.z)));
}
@group(0) @binding(1) var<storage, read> inst: array<Inst>;
@group(0) @binding(2) var tiles: texture_2d_array<f32>;
// The ramp's curve as the rows' splat reads it (centre at 0, rim at the end), linear between entries.
@group(0) @binding(3) var<storage, read> curve: array<f32, ${CURVE_LUT_SIZE}>;
// Each tile layer's cell heights (${HEIGHT} x ${HEIGHT} means, the data's vertical units).
@group(0) @binding(4) var heights: texture_2d_array<f32>;
fn heightAt(uv: vec2<f32>, layer: i32) -> f32 {
  let p = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)) * ${HEIGHT}.0 - 0.5;
  let b = floor(p);
  let f = p - b;
  let q = vec2<i32>(b);
  let h = vec2<i32>(${HEIGHT - 1});
  let a00 = textureLoad(heights, clamp(q, vec2<i32>(0), h), layer, 0).r;
  let a10 = textureLoad(heights, clamp(q + vec2<i32>(1, 0), vec2<i32>(0), h), layer, 0).r;
  let a01 = textureLoad(heights, clamp(q + vec2<i32>(0, 1), vec2<i32>(0), h), layer, 0).r;
  let a11 = textureLoad(heights, clamp(q + vec2<i32>(1, 1), vec2<i32>(0), h), layer, 0).r;
  return mix(mix(a00, a10, f.x), mix(a01, a11, f.x), f.y);
}
struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat) layer: i32,
  @location(2) @interpolate(flat) k: f32,
  @location(3) depth: f32,
  @location(4) @interpolate(flat) span: vec4<i32>,
  @location(5) @interpolate(flat) cell: f32,
  @location(6) @interpolate(flat) hole: vec4<f32>,
  @location(7) world: vec3<f32>,
  // World units per texel along u and v (signed: a flipped axis runs the other way).
  @location(8) @interpolate(flat) wpt: vec2<f32>,
  // The instance's lift: (has heights, the vertical scale).
  @location(9) @interpolate(flat) lift: vec2<f32>,
  // The place seen from the camera: its derivatives keep their digits far from the middle of a map.
  @location(10) near: vec3<f32>,
};
// The heights' slope at a tile's texture coordinates: their change per texel along u and v (heights' units).
fn slopeAt(uv: vec2<f32>, layer: i32) -> vec2<f32> {
  let p = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)) * ${HEIGHT}.0 - 0.5;
  let b = floor(p);
  let f = p - b;
  let q = vec2<i32>(b);
  let h = vec2<i32>(${HEIGHT - 1});
  let a00 = textureLoad(heights, clamp(q, vec2<i32>(0), h), layer, 0).r;
  let a10 = textureLoad(heights, clamp(q + vec2<i32>(1, 0), vec2<i32>(0), h), layer, 0).r;
  let a01 = textureLoad(heights, clamp(q + vec2<i32>(0, 1), vec2<i32>(0), h), layer, 0).r;
  let a11 = textureLoad(heights, clamp(q + vec2<i32>(1, 1), vec2<i32>(0), h), layer, 0).r;
  // Per height cell, then per texel (${TILE / HEIGHT} texels a height cell).
  return vec2<f32>(mix(a10 - a00, a11 - a01, f.y), mix(a01 - a00, a11 - a10, f.x)) / ${TILE / HEIGHT}.0;
}
// The camera's forward, either projection: clip z grows along it.
fn forward() -> vec3<f32> {
  return normalize(vec3<f32>(u.viewProj[0][2], u.viewProj[1][2], u.viewProj[2][2]));
}
// How far a camera-facing sprite reaches along the ground over its radius, per world axis (x, z): 1 seen from
// straight above, further along the view the flatter the ground is seen (at most ${KERNEL_STRETCH}).
fn stretch() -> vec2<f32> {
  let d = forward();
  let dy2 = max(d.y * d.y, ${1 / (KERNEL_STRETCH * KERNEL_STRETCH)});
  return min(sqrt(vec2<f32>(1.0 + d.x * d.x / dy2, 1.0 + d.z * d.z / dy2)), vec2<f32>(${KERNEL_STRETCH}.0));
}
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
  var corners = array<vec2<f32>, 6>(vec2(0.0, 0.0), vec2(1.0, 0.0), vec2(0.0, 1.0), vec2(0.0, 1.0), vec2(1.0, 0.0), vec2(1.0, 1.0));
  let t = inst[ii];
  // One quad, or a grid of them over the tile's heights.
  let g = max(u32(t.lift.z), 1u);
  let quad = vi / 6u;
  let c = (vec2<f32>(f32(quad % g), f32(quad / g)) + corners[vi % 6u]) / f32(g);
  // The quad grown by the sprite's reach (further along the view); the texture coordinates run on past the tile's edge.
  let reach = vec2<f32>(t.reach) * stretch();
  let lo = t.rect.xy - reach;
  let hi = t.rect.zw + reach;
  let w = mix(lo, hi, c);
  // From the camera, so that a tile near it stands still far from the middle of a map.
  let n = mix((t.rect.xy - u.origin.xz) - reach, (t.rect.zw - u.origin.xz) + reach, c);
  let f = (w - t.rect.xy) / max(t.rect.zw - t.rect.xy, vec2<f32>(1e-20));
  var o: VOut;
  o.uv = mix(t.uv.xy, t.uv.zw, f);
  let y = select(u.ground, heightAt(o.uv, i32(t.layer)) * t.lift.y, t.lift.x > 0.5);
  o.near = vec3<f32>(n.x, y - u.origin.y, n.y);
  o.pos = u.viewProj * vec4<f32>(o.near, 1.0);
  o.layer = i32(t.layer);
  o.k = t.k * u.scale;
  o.depth = o.pos.w;
  // The cells this draw owns: [span.xy, span.zw).
  let a = min(t.uv.xy, t.uv.zw) * ${TILE}.0;
  let b = max(t.uv.xy, t.uv.zw) * ${TILE}.0;
  o.span = vec4<i32>(vec2<i32>(round(a)), vec2<i32>(round(b)));
  o.cell = t.cell;
  o.hole = t.hole;
  o.world = vec3<f32>(w.x, y, w.y);
  o.wpt = (t.rect.zw - t.rect.xy) / ((t.uv.zw - t.uv.xy) * ${TILE}.0);
  o.lift = vec2<f32>(t.lift.x, t.lift.y);
  return o;
}
fn cell(p: vec2<i32>, layer: i32, hole: vec4<f32>) -> vec4<f32> {
  let v = textureLoad(tiles, clamp(p, vec2<i32>(0), vec2<i32>(${TILE - 1})), layer, 0);
  let c = vec2<f32>(p) + 0.5;
  let w = select(1.0, u.holeW, all(c >= hole.xy) && all(c < hole.zw));
  if (FOUR) { return v * w; }
  return vec4<f32>(v.r * w, 0.0, 0.0, 0.0);
}
fn ramp(d: f32) -> f32 {
  var t: f32;
  if (u.useCurve > 0.5) {
    let f = clamp(d, 0.0, 1.0) * ${CURVE_LUT_SIZE - 1}.0;
    let i = u32(floor(f));
    t = mix(curve[i], curve[min(i + 1u, ${CURVE_LUT_SIZE - 1}u)], f - floor(f));
  } else {
    t = pow(1.0 - d, u.falloff);
    if (u.smoothRamp > 0.5) { t = smoothstep(0.0, 1.0, t); }
  }
  return mix(u.edge, u.centre, t);
}
fn shade(v: vec4<f32>) -> vec4<f32> {
  if (FOUR) { return v; }
  // Heat alone: neutral in a team colour target (u.neutralL is 0 for a one-channel one).
  return vec4<f32>(v.r, 0.0, 0.0, v.r * u.neutralL);
}
// Drawn as density (no kernel): the rows' sprites face the camera, the cells lie on the ground; where the
// ground is seen at a slant a pixel covers more of it - the density times the ground a pixel covers over
// the camera-facing area it covers (1 seen from straight above).
fn slant(near: vec3<f32>) -> f32 {
  let dx = dpdx(near);
  let dy = dpdy(near);
  let d = normalize(vec3<f32>(u.viewProj[0][2], u.viewProj[1][2], u.viewProj[2][2]));
  let sx = dx - dot(dx, d) * d;
  let sy = dy - dot(dy, d) * d;
  let facing = length(cross(sx, sy));
  let ground = abs(dx.x * dy.z - dx.z * dy.x);
  return select(1.0, clamp(ground / facing, 0.1, 10.0), facing > 0.0);
}
@fragment fn fs(i: VOut) -> @location(0) vec4<f32> {
  let p = i.uv * ${TILE}.0;
  let tilt = slant(i.near);
  let left = cutLeft(i.world, i.lift.x > 0.5);
  if (left <= 0.0) { discard; }
  if (u.kernelOn < 0.5) {
    // Bilinear by hand: r32float is not filterable everywhere.
    let pb = p - 0.5;
    let b = floor(pb);
    let f = pb - b;
    let q = vec2<i32>(b);
    let v = mix(mix(cell(q, i.layer, i.hole), cell(q + vec2<i32>(1, 0), i.layer, i.hole), f.x),
                mix(cell(q + vec2<i32>(0, 1), i.layer, i.hole), cell(q + vec2<i32>(1, 1), i.layer, i.hole), f.x), f.y);
    return shade(v * i.k * tilt * left);
  }
  // The rows' sprite radius at this depth (their pixel clamp), never under KERNEL_MIN_CELLS cells.
  let w = select(1.0, max(i.depth, 1e-6), u.perspective > 0.5);
  var px = u.radius * u.pxPerUnit / w;
  px = max(u.minPx, select(px, min(px, u.maxPx), u.maxPx > 0.0));
  let rW = px * w / max(u.pxPerUnit, 1e-20);
  let rEff = max(rW, ${KERNEL_MIN_CELLS} * i.cell);
  let kept = select(rW, u.radius, u.keepMass > 0.5) / rEff;
  // A cell's distance across the view: its offset (on the ground, and up the heights' slope where the tiles
  // lie on them) less the part along the view (seen from above, none).
  let fw = forward();
  var rise = vec2<f32>(0.0);
  if (i.lift.x > 0.5) { rise = slopeAt(i.uv, i.layer) * i.lift.y / i.wpt; }
  let n = min(vec2<i32>(ceil(rEff * stretch() / max(abs(i.wpt), vec2<f32>(1e-20)))), vec2<i32>(${KERNEL_TAPS}));
  let base = vec2<i32>(floor(p));
  var acc = vec4<f32>(0.0);
  for (var dy = -n.y; dy <= n.y; dy++) {
    for (var dx = -n.x; dx <= n.x; dx++) {
      let q = base + vec2<i32>(dx, dy);
      if (any(q < i.span.xy) || any(q >= i.span.zw)) { continue; }
      let g = (vec2<f32>(q) + 0.5 - p) * i.wpt;
      let o3 = vec3<f32>(g.x, dot(rise, g), g.y);
      let ga = dot(o3, fw);
      let d = sqrt(max(dot(o3, o3) - ga * ga, 0.0)) / rEff;
      if (d >= 1.0) { continue; }
      let r = ramp(d);
      let v = cell(q, i.layer, i.hole);
      // The rate map's sums (u.neutralL < 0): R and P by the kernel, S by its square (render/rateMap.ts).
      acc += select(v * r, vec4<f32>(v.r * r, v.g * r, v.b * r * r, 0.0), u.neutralL < 0.0);
    }
  }
  let kk = i.k * kept * kept * left;
  if (FOUR && u.neutralL < 0.0) {
    // S = sum of v^2 / w per row: v = ramp * scale * kept^2, w = scale (i.k = amp * scale).
    return vec4<f32>(acc.r * kk, acc.g * kk, acc.b * kk * kept * kept, 0.0);
  }
  return shade(acc * kk);
}
`;

/** An instance's `lift`: (has heights, the vertical scale, quads each way, 0); flat without heights or scale. */
export function tileLift(t: { height: Float32Array | null }, sv: number, grid: number): [number, number, number, number] {
  return [t.height && sv !== 0 ? 1 : 0, sv, grid, 0];
}

/** One texture array of tile layers: heat (r32float) or team colours (rgba16float), and each layer's heights. */
class Bank {
  readonly tex: GPUTexture;
  readonly view: GPUTextureView;
  readonly heights: GPUTexture;
  readonly heightsView: GPUTextureView;
  readonly layerOf = new Map<string, { layer: number; used: number; data: ArrayBufferView }>();
  readonly free: number[] = [];
  bind: GPUBindGroup | null = null;
  bindInst: GPUBuffer | null = null;
  bindFormat: GPUTextureFormat | null = null;

  constructor(
    private readonly device: GPUDevice,
    readonly four: boolean,
    layers: number,
  ) {
    this.tex = device.createTexture({
      label: four ? 'heat tiles rgba' : 'heat tiles',
      size: { width: TILE, height: TILE, depthOrArrayLayers: layers },
      format: four ? 'rgba16float' : 'r32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.view = this.tex.createView({ dimension: '2d-array' });
    this.heights = device.createTexture({
      label: 'heat tile heights',
      size: { width: HEIGHT, height: HEIGHT, depthOrArrayLayers: layers },
      format: 'r32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.heightsView = this.heights.createView({ dimension: '2d-array' });
    for (let i = layers - 1; i >= 0; i--) this.free.push(i);
  }

  /** A layer for `key`, uploading `data` (and `height`, its cells' heights) when new; null while over this frame's uploads. */
  layerFor(key: string, data: ArrayBufferView, frame: number, budget: { left: number; stale?: boolean }, height: Float32Array | null = null): number | null {
    const hit = this.layerOf.get(key);
    if (hit && hit.data === data) {
      hit.used = frame;
      return hit.layer;
    }
    if (budget.left <= 0) {
      // Over this frame's uploads: a tile drawn before (another pyramid's, other weights) keeps its old texels a frame more, never a hole.
      if (!hit) return null;
      hit.used = frame;
      budget.stale = true;
      return hit.layer;
    }
    let layer: number;
    if (hit) layer = hit.layer;
    else if (this.free.length > 0) layer = this.free.pop()!;
    else {
      // The least recently drawn, not drawn this frame.
      let oldK = '';
      let old = Infinity;
      for (const [k, v] of this.layerOf) if (v.used < old && v.used < frame) [oldK, old] = [k, v.used];
      if (!oldK) return null;
      layer = this.layerOf.get(oldK)!.layer;
      this.layerOf.delete(oldK);
    }
    budget.left--;
    this.device.queue.writeTexture(
      { texture: this.tex, origin: { x: 0, y: 0, z: layer } },
      data as unknown as BufferSource,
      { bytesPerRow: TILE * (this.four ? 8 : 4), rowsPerImage: TILE },
      { width: TILE, height: TILE, depthOrArrayLayers: 1 },
    );
    if (height)
      this.device.queue.writeTexture(
        { texture: this.heights, origin: { x: 0, y: 0, z: layer } },
        height as unknown as BufferSource,
        { bytesPerRow: HEIGHT * 4, rowsPerImage: HEIGHT },
        { width: HEIGHT, height: HEIGHT, depthOrArrayLayers: 1 },
      );
    this.layerOf.set(key, { layer, used: frame, data });
    return layer;
  }

  destroy(): void {
    this.tex.destroy();
    this.heights.destroy();
  }
}

export class GpuHeatTiles {
  private readonly uniform: GPUBuffer;
  private inst: GPUBuffer;
  private instCap = 256;
  private readonly module: GPUShaderModule;
  private readonly pipelines = new Map<string, GPURenderPipeline>();
  private readonly heat: Bank;
  private rgba: Bank | null = null;
  private frame = 0;
  private readonly curve: GPUBuffer;
  private curveKey = '';

  constructor(private readonly device: GPUDevice) {
    this.heat = new Bank(device, false, TILE_LAYERS);
    this.curve = device.createBuffer({
      label: 'heat tiles curve',
      size: CURVE_LUT_SIZE * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.uniform = device.createBuffer({
      label: 'heat tiles uniform',
      size: TILE_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.inst = this.makeInst(this.instCap);
    this.module = device.createShaderModule({
      label: 'heat tiles',
      code: HEAT_TILES_WGSL,
    });
  }

  private makeInst(n: number): GPUBuffer {
    return this.device.createBuffer({
      label: 'heat tile instances',
      size: n * TILE_INST_FLOATS * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
  }

  private pipeline(format: GPUTextureFormat, four: boolean): GPURenderPipeline {
    const key = `${format}|${four}`;
    let p = this.pipelines.get(key);
    if (!p) {
      p = this.device.createRenderPipeline({
        label: `heat tiles ${key}`,
        layout: 'auto',
        vertex: { module: this.module, entryPoint: 'vs' },
        fragment: {
          module: this.module,
          entryPoint: 'fs',
          constants: { FOUR: four ? 1 : 0 },
          targets: [
            {
              format,
              blend: {
                color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
                alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-list' },
      });
      this.pipelines.set(key, p);
    }
    return p;
  }

  /** Draws `d` into `target`; sets `d.uploadsPending` when tiles waited for their upload. */
  draw(
    encoder: GPUCommandEncoder,
    target: GPUTextureView,
    format: GPUTextureFormat,
    d: HeatTileDraw & { uploadsPending?: boolean },
    viewProjRel: Float32Array,
    origin: ArrayLike<number>,
    cut: Float32Array | null = null,
  ): void {
    this.frame++;
    d.uploadsPending = false;
    if (d.tiles.length === 0 || d.scale === 0) return;
    const four = d.components === 4;
    const bank = four ? (this.rgba ??= new Bank(this.device, true, TILE_LAYERS_RGBA)) : this.heat;
    const budget: { left: number; stale?: boolean } = { left: TILE_UPLOADS_PER_FRAME };
    const data = new Float32Array(d.tiles.length * TILE_INST_FLOATS);
    // Lifted to the cells' heights: a grid of quads per tile when any drawn has them.
    const grid = d.sv !== 0 && d.tiles.some((t) => t.height) ? TILE_GRID : 1;
    let n = 0;
    for (const t of d.tiles) {
      const texels = four ? t.rgba : t.counts;
      if (!texels) continue;
      const layer = bank.layerFor(t.key, texels, this.frame, budget, t.height);
      if (layer === null) {
        d.uploadsPending = true;
        continue;
      }
      const o = n * TILE_INST_FLOATS;
      data.set(t.rect, o);
      data.set(t.uv, o + 4);
      // With the kernel a cell's count is its rows' heat; without, density. Team colour layers are scaled to 1.
      data[o + 8] = (d.kernel ? 1 : t.perCount) * (four ? t.amp : 1);
      data[o + 9] = layer;
      data[o + 10] = t.cell;
      data[o + 11] = d.kernel ? t.reach : 0;
      data.set(holeTexels(t, d.hole), o + 12);
      data.set(tileLift(t, d.sv, grid), o + 16);
      n++;
    }
    if (budget.stale) d.uploadsPending = true;
    if (n === 0) return;
    if (n > this.instCap) {
      this.inst.destroy();
      while (this.instCap < n) this.instCap *= 2;
      this.inst = this.makeInst(this.instCap);
    }
    this.device.queue.writeBuffer(this.inst, 0, data as unknown as BufferSource, 0, n * TILE_INST_FLOATS);
    const u = new Float32Array(TILE_UNIFORM_BYTES / 4);
    u.set(viewProjRel.subarray(0, 16), 0);
    u[16] = d.ground;
    u[17] = d.scale;
    const k = d.kernel;
    if (k) {
      u.set([1, k.perspective ? 1 : 0, k.radius, k.minPx, k.maxPx, k.pxPerUnit, k.centre, k.edge, Math.max(0.01, k.falloff), k.smoothRamp ? 1 : 0, k.keepMass ? 1 : 0], 18);
      if (k.curve && k.curve.length === CURVE_LUT_SIZE) {
        u[30] = 1;
        if (k.curveKey !== this.curveKey) {
          this.curveKey = k.curveKey ?? '';
          this.device.queue.writeBuffer(this.curve, 0, k.curve as unknown as BufferSource);
        }
      }
    }
    // Negative: the rate map's sums (see the shader).
    u[29] = d.rate ? -1 : format.startsWith('rgba') ? TEAM_LIGHTNESS : 0;
    u[31] = d.hole ? d.holeWeight : 1;
    u.set(cut ?? NO_CUT, 32);
    for (let i = 0; i < 3; i++) u[32 + CUT_LANES + i] = origin[i];
    this.device.queue.writeBuffer(this.uniform, 0, u as unknown as BufferSource);
    const pipeline = this.pipeline(format, four);
    if (!bank.bind || bank.bindFormat !== format || bank.bindInst !== this.inst) {
      bank.bind = this.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.uniform } },
          { binding: 1, resource: { buffer: this.inst } },
          { binding: 2, resource: bank.view },
          { binding: 3, resource: { buffer: this.curve } },
          { binding: 4, resource: bank.heightsView },
        ],
      });
      bank.bindFormat = format;
      bank.bindInst = this.inst;
    }
    const pass = encoder.beginRenderPass({
      label: 'heat tiles',
      colorAttachments: [{ view: target, loadOp: 'load', storeOp: 'store' }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bank.bind);
    pass.draw(6 * grid * grid, n);
    pass.end();
  }

  destroy(): void {
    this.heat.destroy();
    this.rgba?.destroy();
    this.uniform.destroy();
    this.inst.destroy();
    this.curve.destroy();
  }
}
