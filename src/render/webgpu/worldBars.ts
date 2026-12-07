/**
 * Bars on WebGPU (render/worldBars.ts says what they are).
 *
 * Once a field is shown, `csBars` folds each column of it into a bar record and lists the bars with heat (an atomic
 * count that is also the indirect draw's instance count, so the CPU never reads it back). Each frame the bars are
 * drawn from that list into a colour target of the scene's size, depth-tested against a copy of the scene's depth,
 * and laid over the picture where the cloud is (`GpuWorldHeat.drawCloud`). The native viewport runs this WGSL too
 * (render/native/shaderExport.ts).
 */

import { COMPOSITE_WGSL } from './shaders';
import { barLayout, barLogRange, barTallest, barVerts, BARS_MAX, COLUMN_GAP, HALO_SCALE, type BarLayout } from '../worldBars';
import { GPU_DEPTH_CLEAR } from '../depth';
import type { FrameParams } from '../types';
import type { WorldGrid, WorldHeatDraw } from '../worldHeat';

const BAR_STRUCT = /* wgsl */ `
// A bar: the field's channels over its footprint, the height it stands at (relative to the grid's bottom), its cell
// (bars across x times z, plus x).
struct Bar {
  v : vec4<f32>,
  base : f32,
  cell : u32,
  pad0 : u32,
  pad1 : u32,
};
`;

/** The fold of the field shown into bars: one invocation a bar. */
export const BARS_FOLD_WGSL =
  BAR_STRUCT +
  /* wgsl */ `
struct BarsFold {
  // field cells across x, layers, cells across z, field cells a bar's side covers
  dims : vec4<u32>,
  // bars across x, bars across z, 1 when every bar stands on the ground height, 1 for hexagons
  bars : vec4<u32>,
  // the ground's height (relative to the grid's bottom), the most a bar sinks to its floor, 0, 0
  ys : vec4<f32>,
};
@group(0) @binding(0) var<uniform> bp : BarsFold;
@group(0) @binding(1) var field : texture_3d<f32>;
// The layers' edges relative to the bottom, ny + 1 of them.
@group(0) @binding(2) var<storage, read> edges : array<f32>;
@group(0) @binding(3) var<storage, read_write> bars : array<Bar>;
// The indirect draw's arguments: vertices a bar, bars listed, 0, 0.
@group(0) @binding(4) var<storage, read_write> args : array<atomic<u32>, 4>;
// Every bar's mean density, for the exposure meter.
@group(0) @binding(5) var meter : texture_storage_2d<r32float, write>;

// The hexagon a point lies in (pointy-topped, k field cells across the flats, odd rows half a hexagon right; field
// cell units), held to the grid: render/worldBars.ts hexOf.
fn hexOf(px : f32, pz : f32, k : f32) -> vec2<i32> {
  let R = k / 1.7320508;
  let q = (0.57735027 * px - pz / 3.0) / R;
  let r = (0.66666667 * pz) / R;
  let s = -q - r;
  var rq = round(q);
  var rr = round(r);
  let rs = round(s);
  let dq = abs(rq - q);
  let dr = abs(rr - r);
  let ds = abs(rs - s);
  if (dq > dr && dq > ds) { rq = -rr - rs; } else if (dr > ds) { rr = -rq - rs; }
  let ir = i32(rr);
  let col = i32(rq) + (ir - (ir & 1)) / 2;
  return vec2<i32>(clamp(col, 0, i32(bp.bars.x) - 1), clamp(ir, 0, i32(bp.bars.y) - 1));
}

@compute @workgroup_size(8, 8, 1)
fn csBars(@builtin(global_invocation_id) g : vec3<u32>) {
  if (g.x >= bp.bars.x || g.y >= bp.bars.y) { return; }
  let k = bp.dims.w;
  let hex = bp.bars.w == 1u;
  var x0 = g.x * k;
  var z0 = g.y * k;
  var x1 = min(x0 + k, bp.dims.x);
  var z1 = min(z0 + k, bp.dims.z);
  let kf = f32(k);
  if (hex) {
    // The field cells whose middles lie in this hexagon, from the box round it.
    let cx = kf * (f32(g.x) + 0.5 * f32(g.y & 1u));
    let cz = 1.5 * kf / 1.7320508 * f32(g.y);
    let rz = kf / 1.7320508;
    x0 = u32(max(0.0, floor(cx - kf * 0.5 - 1.0)));
    x1 = u32(clamp(ceil(cx + kf * 0.5 + 1.0), 0.0, f32(bp.dims.x)));
    z0 = u32(max(0.0, floor(cz - rz - 1.0)));
    z1 = u32(clamp(ceil(cz + rz + 1.0), 0.0, f32(bp.dims.z)));
  }
  var sum = vec4<f32>(0.0);
  var n = 0.0;
  var best = -1.0;
  var bx = x0;
  var bz = z0;
  var bj = 0u;
  // Every cell under the bar, the hottest layer of each: a row counts once, not once a layer the fold spread it to.
  for (var z = z0; z < z1; z++) {
    for (var x = x0; x < x1; x++) {
      if (hex && any(hexOf(f32(x) + 0.5, f32(z) + 0.5, kf) != vec2<i32>(g.xy))) { continue; }
      var m = 0.0;
      var mj = 0u;
      var mv = vec4<f32>(0.0);
      for (var j = 0u; j < bp.dims.y; j++) {
        let f = textureLoad(field, vec3<i32>(i32(x), i32(j), i32(z)), 0);
        if (abs(f.r) > m) { m = abs(f.r); mj = j; mv = f; }
      }
      sum += mv;
      n += 1.0;
      if (m > best) { best = m; bx = x; bz = z; bj = mj; }
    }
  }
  let v = sum / max(n, 1.0);
  textureStore(meter, vec2<i32>(i32(g.x), i32(g.y)), vec4<f32>(v.r, 0.0, 0.0, 0.0));
  if (!(abs(v.r) > 0.0)) { return; }
  var base = bp.ys.x;
  if (bp.bars.z == 0u) {
    // Where its hottest cell has its heat: that layer's centre, pulled towards the neighbour holding more of it.
    var ws = 0.0;
    var ys = 0.0;
    let ja = select(0u, bj - 1u, bj > 0u);
    let jb = min(bp.dims.y - 1u, bj + 1u);
    for (var j = ja; j <= jb; j++) {
      let a = abs(textureLoad(field, vec3<i32>(i32(bx), i32(j), i32(bz)), 0).r);
      ws += a;
      ys += a * 0.5 * (edges[j] + edges[j + 1u]);
    }
    base = ys / max(ws, 1e-20) - min(0.5 * (edges[bj + 1u] - edges[bj]), bp.ys.y);
  }
  let i = atomicAdd(&args[1], 1u);
  bars[i] = Bar(v, base, g.x + g.y * bp.bars.x, 0u, 0u);
}
`;

/** The Oklab conversion the composite colours team heat with, taken from its source so the two never differ. */
const OKLAB_WGSL = (() => {
  const a = COMPOSITE_WGSL.indexOf('fn oklabToSrgb(');
  const b = COMPOSITE_WGSL.indexOf('@fragment', a);
  if (a < 0 || b < 0) throw new Error('bars shader: oklabToSrgb not found');
  return COMPOSITE_WGSL.slice(a, b);
})();

/** The bars: each listed bar built in the vertex shader, a hexagonal or a square column. */
export function barsDrawWgsl(): string {
  return (
    BAR_STRUCT +
    OKLAB_WGSL +
    /* wgsl */ `
struct BarsView {
  // world to clip, relative to the camera's origin (FrameParams.viewProjRel)
  viewProj : mat4x4<f32>,
  // grid corner x, bottom y, corner z (origin-relative), a bar's width
  origin : vec4<f32>,
  // 1 / frame gain, saturation, signed, response (not the bars': they have their own scale)
  look : vec4<f32>,
  // floor, team colours, team boost, how far the bars have risen (0..1)
  look2 : vec4<f32>,
  // 1 hexagons (0 squares), the tallest bar's height, 0, bars across x
  shape : vec4<f32>,
  // a pixel's size in the world per unit of clip w, the least width of a bar in pixels, 1 when the
  // depth is reversed (nearer larger), 0
  px : vec4<f32>,
  // the colour scale's place the glow starts from, its strength, 1 for a log height, the log's span (barLogRange)
  glow : vec4<f32>,
};
@group(0) @binding(0) var<uniform> bv : BarsView;
@group(0) @binding(1) var<storage, read> bars : array<Bar>;
@group(0) @binding(2) var lutTex : texture_2d<f32>;
@group(0) @binding(3) var lutSamp : sampler;
// The scene's depth: a bar behind the level is cut away a pixel at a time (the bars' own depth is multisampled).
@group(0) @binding(4) var sceneDepth : texture_depth_2d;
// Every bar's mean density, empty ones too (the fold's meter): a far bar takes its neighbours' mean height.
@group(0) @binding(5) var barGrid : texture_2d<f32>;

struct VOut {
  @builtin(position) pos : vec4<f32>,
  // the teams' colour (team heat), and the palette's opacity at the bar's value (the faint end fades out)
  @location(0) team : vec4<f32>,
  // the normal, and the palette's row (the difference's other side 0.75)
  @location(1) normal : vec4<f32>,
  // a column's face (x, y across it: its edge lines), the height up the bar, the bar's place on the ramp at its tip
  @location(2) face : vec4<f32>,
};

struct FOut {
  @location(0) colour : vec4<f32>,
  // What glows, for the halo laid round it (GpuBars.halo).
  @location(1) glow : vec4<f32>,
};

// The colour at a place on the ramp: the palette (its negative row for the difference's other side), or the
// teams' mix.
fn rampColour(hv : vec4<f32>, t : f32) -> vec3<f32> {
  var row = 0.25;
  if (bv.look.z > 0.5 && hv.r < 0.0) { row = 0.75; }
  var rgb = textureSampleLevel(lutTex, lutSamp, vec2<f32>(t, row), 0.0).rgb;
  if (bv.look2.y > 0.5) {
    let w = max(abs(hv.r), 1e-6);
    let ab = vec2<f32>(hv.g, hv.b) / w * max(0.0, bv.look2.z);
    rgb = oklabToSrgb(clamp(abs(hv.a) / w, 0.0, 1.0), ab.x, ab.y);
  }
  return rgb;
}

const GAP = ${COLUMN_GAP};

// A bar's height, 0..1 of the tallest: straight from the heat or on a log scale of it.
fn heightOf(v : f32) -> f32 {
  let k = abs(v * bv.look.x) / max(bv.look.y, 1e-6);
  if (bv.glow.z > 0.5) {
    // From a bar of one row to the tallest (worldBars.ts barHeightOf): ten times the heat, one step taller.
    let r = max(bv.glow.w, 1.0);
    return clamp(log(1.0 + k * r) / log(1.0 + r), 0.0, 1.0);
  }
  return clamp(k, 0.0, 1.0);
}

// A bar's neighbour's height; off the grid counts as empty.
fn heightAt(x : i32, z : i32) -> f32 {
  let d = vec2<i32>(textureDimensions(barGrid));
  if (x < 0 || z < 0 || x >= d.x || z >= d.y) { return 0.0; }
  return heightOf(textureLoad(barGrid, vec2<i32>(x, z), 0).r);
}

// The mean height of a bar and its ring: six round a hexagon (odd rows half a bar right), eight round a square.
fn ringHeight(x : i32, z : i32, own : f32) -> f32 {
  var sum = own + heightAt(x - 1, z) + heightAt(x + 1, z);
  if (bv.shape.x > 0.5) {
    let o = select(-1, 0, (z & 1) == 1);
    sum += heightAt(x + o, z - 1) + heightAt(x + o + 1, z - 1) + heightAt(x + o, z + 1) + heightAt(x + o + 1, z + 1);
    return sum / 7.0;
  }
  sum += heightAt(x - 1, z - 1) + heightAt(x, z - 1) + heightAt(x + 1, z - 1) + heightAt(x - 1, z + 1) + heightAt(x, z + 1) + heightAt(x + 1, z + 1);
  return sum / 9.0;
}

@vertex
fn vsBars(@builtin(vertex_index) vid : u32, @builtin(instance_index) iid : u32) -> VOut {
  var out : VOut;
  let b = bars[iid];
  let cell = b.cell;
  let nx = max(1u, u32(bv.shape.w));
  let w = bv.origin.w;
  let col = f32(cell % nx);
  let rowI = cell / nx;
  var c = bv.origin.xz + (vec2<f32>(col, f32(rowI)) + vec2<f32>(0.5)) * w;
  // Hexagons: odd rows half a hexagon right, rows 1.5 corners apart (worldBars.ts hexCentre).
  if (bv.shape.x > 0.5) { c = bv.origin.xz + vec2<f32>(w * (col + 0.5 * f32(rowI & 1u)), 0.8660254 * w * f32(rowI)); }
  let foot = bv.origin.y + b.base;
  // Height and colour on one scale: straight from the heat (twice the heat, twice as tall) or on a log scale of it,
  // up to the scale's top - the tallest bar once the exposure has metered the bars (render/exposure.ts). Not the
  // composite's response: its saturating curve put the full height at two thirds of the colours, so every bar
  // past it stood equally tall (2026-12-06).
  let k = abs(b.v.r * bv.look.x) / max(bv.look.y, 1e-6);
  var hf = heightOf(b.v.r);
  // A bar only a few pixels across stands on pixels it partly covers, beside neighbours of other heights: as the
  // camera moves, tops and sides trade pixels and a far field of bars shimmers - more so on a log scale, where the
  // sparse edges of the heat stand tall too. So from 6 pixels across down to 2.5 a bar takes on the mean height of
  // its ring of neighbours (an empty one counting 0): the detail filtered to what the pixels can hold, smoothly with
  // the distance, never a jump (2026-12-07).
  let bpx = w / max(max((bv.viewProj * vec4<f32>(c.x, foot, c.y, 1.0)).w, 0.0) * bv.px.x, 1e-9);
  let lod = 1.0 - smoothstep(2.5, 6.0, bpx);
  if (lod > 0.0) { hf = mix(hf, ringHeight(i32(col), i32(rowI), hf), lod); }
  var t = hf;
  if (bv.look2.x > 0.0 && k > 1e-4) { t = mix(bv.look2.x, 1.0, hf); }
  let h = hf * bv.shape.y * bv.look2.w;
  var row = 0.25;
  if (bv.look.z > 0.5 && b.v.r < 0.0) { row = 0.75; }
  let alpha = textureSampleLevel(lutTex, lutSamp, vec2<f32>(t, row), 0.0).a;
  // Nothing to stand (or nothing the palette shows): outside the clip volume, so its triangles are dropped.
  if (!(h > 0.0) || alpha < 0.01) {
    out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
    return out;
  }
  // A pixel at the bar's distance, so a far bar never thins below the least width: a shape
  // thinner than a pixel comes and goes between pixels as the camera moves.
  let cw = (bv.viewProj * vec4<f32>(c.x, foot + 0.5 * h, c.y, 1.0)).w;
  let least = 0.5 * max(cw, 0.0) * bv.px.x * bv.px.y;
  // The gap between bars closes as it gets under two pixels: a gap a pixel wide falls between the samples one frame
  // and on them the next, and over a field of small glowing bars that shimmers as the camera moves (2026-12-06).
  let gap = GAP * smoothstep(0.75, 2.0, w * GAP / max(max(cw, 0.0) * bv.px.x, 1e-9));
  var local = vec3<f32>(0.0);
  var n = vec3<f32>(0.0, 1.0, 0.0);
  var face = vec2<f32>(0.5);
  var s = 1.0;
  if (bv.shape.x < 0.5) {
    // A column: the top, then four sides.
    let f = vid / 6u;
    let q = vid % 6u;
    let a = select(0.0, 1.0, q == 1u || q == 2u || q == 4u);
    let e = select(0.0, 1.0, q == 2u || q == 4u || q == 5u);
    let hw = max(0.5 * w * (1.0 - gap), least);
    let u = (a * 2.0 - 1.0) * hw;
    face = vec2<f32>(a, e);
    if (f == 0u) {
      local = vec3<f32>(u, 1.0, (e * 2.0 - 1.0) * hw);
    } else if (f == 1u) {
      local = vec3<f32>(hw, e, u);
      n = vec3<f32>(1.0, 0.0, 0.0);
    } else if (f == 2u) {
      local = vec3<f32>(-hw, e, u);
      n = vec3<f32>(-1.0, 0.0, 0.0);
    } else if (f == 3u) {
      local = vec3<f32>(u, e, hw);
      n = vec3<f32>(0.0, 0.0, 1.0);
    } else {
      local = vec3<f32>(u, e, -hw);
      n = vec3<f32>(0.0, 0.0, -1.0);
    }
    s = local.y;
  } else {
    // A hexagon: the top as six triangles from its middle, then six sides of two. Pointy-topped, its corners at
    // 30 + 60 i degrees, a corner R from the middle (the flat sides w / 2 away).
    let rc = max(0.5 * w * (1.0 - gap), least) * 1.1547005;
    if (vid < 18u) {
      let tri = vid / 3u;
      let corner = vid % 3u;
      if (corner == 0u) {
        local = vec3<f32>(0.0, 1.0, 0.0);
        face = vec2<f32>(0.5, 0.5);
      } else {
        let a = (f32(tri + corner - 1u) * 60.0 + 30.0) * 0.017453293;
        local = vec3<f32>(cos(a) * rc, 1.0, sin(a) * rc);
        face = vec2<f32>(0.5, 1.0);
      }
    } else {
      let v = vid - 18u;
      let f = v / 6u;
      let q = v % 6u;
      let a = select(0.0, 1.0, q == 1u || q == 2u || q == 4u);
      let e = select(0.0, 1.0, q == 2u || q == 4u || q == 5u);
      let ang = (f32(f) + a) * 60.0 + 30.0;
      let ar = ang * 0.017453293;
      local = vec3<f32>(cos(ar) * rc, e, sin(ar) * rc);
      let mid = (f32(f) * 60.0 + 60.0) * 0.017453293;
      n = vec3<f32>(cos(mid), 0.0, sin(mid));
      face = vec2<f32>(a, e);
    }
    s = local.y;
  }  let p = vec3<f32>(c.x + local.x, foot + local.y * h, c.y + local.z);
  out.pos = bv.viewProj * vec4<f32>(p, 1.0);
  // The colour runs up the scale from its cold end at the foot to the bar's own value at the tip (the fragment
  // shader reads the scale, so a column's side passes through every colour on the way).
  out.team = vec4<f32>(rampColour(b.v, 1.0), alpha);
  out.normal = vec4<f32>(n, row);
  out.face = vec4<f32>(face, s, t);
  return out;
}

@fragment
fn fsBars(in : VOut) -> FOut {
  let sd = textureLoad(sceneDepth, vec2<i32>(in.pos.xy), 0);
  // Nearer larger when the depth is reversed. (Apart, so no comparison reads as a template list.)
  let farther = in.pos.z > sd + 2e-6;
  let nearer = sd * (1.0 - 1e-5) > in.pos.z;
  let behind = select(farther, nearer, bv.px.z > 0.5);
  let n = normalize(in.normal.xyz);
  let l = normalize(vec3<f32>(-0.35, 0.85, 0.4));
  let lit = 0.58 + 0.42 * max(dot(n, l), 0.0);
  let tc = clamp(in.face.w * in.face.z, 0.0, 1.0);
  var base = textureSampleLevel(lutTex, lutSamp, vec2<f32>(tc, in.normal.w), 0.0).rgb;
  if (bv.look2.y > 0.5) { base = in.team.rgb * (0.45 + 0.55 * tc); }
  // The hottest part of the scale glows in its own colour: lit by itself more than by the light.
  let g = bv.glow.y * smoothstep(bv.glow.x, max(bv.glow.x + 1e-3, 1.0), tc);
  var rgb = base * lit;
  {
    // A thin darker line round each face, a pixel wide, so neighbouring columns read apart.
    let fw = fwidth(in.face.xy);
    let d = min(in.face.xy, vec2<f32>(1.0) - in.face.xy) / max(fw, vec2<f32>(1e-6));
    let line = 1.0 - smoothstep(0.5, 1.5, min(d.x, d.y));
    // Faded out from faces of 12 pixels down to 5, never cut at once: a cut flickers on faces the camera brings to it.
    let far = 1.0 - smoothstep(0.08, 0.2, max(fw.x, fw.y));
    rgb = rgb * (1.0 - 0.3 * line * far);
  }
  // The glow after the lines: what lights itself has no dark rim, so a glowing top reads as one even light.
  rgb = rgb + base * 0.6 * g;
  // Behind the level: cut away (after the derivatives above, which want every pixel of the quad).
  if (behind) { discard; }
  var o : FOut;
  // Premultiplied, as the cloud's target is laid over the picture.
  o.colour = vec4<f32>(rgb * in.team.a, in.team.a);
  o.glow = vec4<f32>(base * g * in.team.a, 0.0);
  return o;
}
`
  );
}

/** `BarsView`: the view, then six vec4s. */
export const BARS_VIEW_BYTES = 16 * 4 + 6 * 16;

/** What glows, at a quarter of the picture's size: each texel a tent over the 8 x 8 pixels round it (sixteen bilinear reads; see BARS_HALO_FS). */
export const BARS_HALO_WGSL = /* wgsl */ `@group(0) @binding(0) var glowTex : texture_2d<f32>;
@group(0) @binding(1) var samp : sampler;
struct FsOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv : vec2<f32>,
};
@vertex
fn vsFull(@builtin(vertex_index) vid : u32) -> FsOut {
  var out : FsOut;
  let p = vec2<f32>(f32((vid & 1u) << 1u), f32(vid & 2u));
  out.uv = vec2<f32>(p.x, 1.0 - p.y);
  out.pos = vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
  return out;
}
@fragment
fn fsHalo(in : FsOut) -> @location(0) vec4<f32> {
  let t = 1.0 / vec2<f32>(textureDimensions(glowTex));
  let o = vec4<f32>(-2.75, -0.9166667, 0.9166667, 2.75);
  let w = vec4<f32>(0.125, 0.375, 0.375, 0.125);
  var s = vec4<f32>(0.0);
  for (var j = 0; j < 4; j++) {
    for (var i = 0; i < 4; i++) {
      s += w[i] * w[j] * textureSampleLevel(glowTex, samp, in.uv + vec2<f32>(o[i], o[j]) * t, 0.0);
    }
  }
  return s;
}
`;
/** The bars' samples a pixel: their edges smooth, so a moving camera does not make them crawl. */
export const BARS_SAMPLES = 4;
/** The least width of a bar, in pixels. */
export const BAR_LEAST_PX = 1.25;
/** `BarsFold`: three vec4s. */
export const BARS_FOLD_BYTES = 3 * 16;
/** A bar record's bytes. */
export const BAR_BYTES = 32;
export const BARS_COLOUR_FORMAT: GPUTextureFormat = 'rgba16float';

/** The view uniforms of a frame's bars (`BarsView`), for the field shown on grid `g`, into a target `height` pixels high. */
export function barsView(params: FrameParams, g: WorldGrid, lay: BarLayout, d: WorldHeatDraw, height: number, out: Float32Array): Float32Array {
  const o = params.origin;
  out.set(params.viewProjRel.subarray(0, 16), 0);
  out[16] = g.minX - o[0];
  out[17] = g.yEdges[0] - o[1];
  out[18] = g.minZ - o[2];
  out[19] = lay.width;
  const h = params.heat;
  out[20] = 1 / Math.max(1e-9, params.heatGain);
  out[21] = h.saturation;
  out[22] = params.mode === 'heat-difference' || h.signed ? 1 : 0;
  out[23] = h.response;
  out[24] = h.floor;
  out[25] = h.teamColors ? 1 : 0;
  out[26] = h.teamBoost;
  out[27] = d.sprites ? Math.max(0, Math.min(1, d.fade ?? 1)) : 1;
  const b = d.bars;
  out[28] = (b?.style ?? 'hexagons') === 'hexagons' ? 1 : 0;
  out[29] = barTallest(g, b?.height ?? 1, b?.span ?? 0);
  out[30] = 0;
  out[31] = lay.nx;
  // A pixel's size in the world at clip w 1: 2 / (the target's height times the projection's y scale).
  out[32] = 2 / Math.max(1e-9, Math.max(1, height) * Math.abs(params.proj[5] || 1));
  out[33] = BAR_LEAST_PX;
  out[34] = 1;
  out[35] = 0;
  out[36] = Math.max(0, Math.min(1, b?.glowFrom ?? 0.9));
  out[37] = Math.max(0, b?.glow ?? 1);
  out[38] = b?.log ? 1 : 0;
  out[39] = b?.log ? barLogRange(h.saturation, b.oneRow ?? 0) : 0;
  return out;
}

/** The fold's uniforms (`BarsFold`). */
export function barsFold(g: WorldGrid, lay: BarLayout, d: WorldHeatDraw): ArrayBuffer {
  const buf = new ArrayBuffer(BARS_FOLD_BYTES);
  const u = new Uint32Array(buf);
  const f = new Float32Array(buf);
  u[0] = g.nx;
  u[1] = g.ny;
  u[2] = g.nz;
  u[3] = lay.k;
  u[4] = lay.nx;
  u[5] = lay.nz;
  const ground = d.bars?.ground ?? null;
  u[6] = ground !== null ? 1 : 0;
  u[7] = lay.hex ? 1 : 0;
  f[8] = ground !== null ? ground - g.yEdges[0] : 0;
  f[9] = d.radius * 0.5;
  return buf;
}

export class GpuBars {
  private fold: GPUComputePipeline | null = null;
  private draw: GPURenderPipeline | null = null;
  private haloPipe: GPURenderPipeline | null = null;
  private making = false;
  failed = false;
  private readonly foldParams: GPUBuffer;
  private readonly viewParams: GPUBuffer;
  private readonly args: GPUBuffer;
  private list: GPUBuffer | null = null;
  meter: GPUTexture | null = null;
  /** The resolved colour (laid over the picture), and the multisampled colour and depth drawn into. */
  private colour: GPUTexture | null = null;
  colourView: GPUTextureView | null = null;
  private colourMs: GPUTexture | null = null;
  private colourMsView: GPUTextureView | null = null;
  private depth: GPUTexture | null = null;
  private depthView: GPUTextureView | null = null;
  /** What glows (multisampled, then resolved), and its quarter-size copy the blit blurs into a halo. */
  private glowMs: GPUTexture | null = null;
  private glowMsView: GPUTextureView | null = null;
  private glow: GPUTexture | null = null;
  private glowView: GPUTextureView | null = null;
  private haloTex: GPUTexture | null = null;
  /** The halo for the blit: its view, size and strength (0: no glow asked). */
  halo: { view: GPUTextureView; w: number; h: number; strength: number } | null = null;
  private w = 0;
  private h = 0;
  /** What the listed bars were folded from: a new field, layout or ground folds them again. */
  private key = '';
  private verts = 0;
  private readonly view = new Float32Array(BARS_VIEW_BYTES / 4);
  /** Bars the grid holds (`barLayout`), for the panel. */
  layout: BarLayout | null = null;

  constructor(private readonly device: GPUDevice) {
    this.foldParams = device.createBuffer({ label: 'bars fold', size: BARS_FOLD_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.viewParams = device.createBuffer({ label: 'bars view', size: BARS_VIEW_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.args = device.createBuffer({ label: 'bars draw', size: 16, usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  }

  /** Start compiling (off the frame); true once both pipelines are there. */
  prepare(depthFormat: GPUTextureFormat, depthCompare: GPUCompareFunction): boolean {
    if (this.fold && this.draw && this.haloPipe) return true;
    if (this.making || this.failed) return false;
    this.making = true;
    const d = this.device;
    const fm = d.createShaderModule({ label: 'bars fold', code: BARS_FOLD_WGSL });
    const dm = d.createShaderModule({ label: 'bars', code: barsDrawWgsl() });
    const hm = d.createShaderModule({ label: 'bars halo', code: BARS_HALO_WGSL });
    Promise.all([
      d.createComputePipelineAsync({ label: 'bars fold', layout: 'auto', compute: { module: fm, entryPoint: 'csBars' } }),
      d.createRenderPipelineAsync({
        label: 'bars',
        layout: 'auto',
        vertex: { module: dm, entryPoint: 'vsBars' },
        fragment: { module: dm, entryPoint: 'fsBars', targets: [{ format: BARS_COLOUR_FORMAT }, { format: BARS_COLOUR_FORMAT }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare },
        multisample: { count: BARS_SAMPLES },
      }),
      d.createRenderPipelineAsync({
        label: 'bars halo',
        layout: 'auto',
        vertex: { module: hm, entryPoint: 'vsFull' },
        fragment: { module: hm, entryPoint: 'fsHalo', targets: [{ format: BARS_COLOUR_FORMAT }] },
        primitive: { topology: 'triangle-list' },
      }),
    ]).then(
      ([f, r, hp]) => {
        this.fold = f;
        this.draw = r;
        this.haloPipe = hp;
        this.making = false;
      },
      (err: unknown) => {
        this.making = false;
        this.failed = true;
        console.warn('bars: failed to compile', err);
      },
    );
    return false;
  }

  /**
   * This frame's bars into their colour target: folded again from the field shown when it is new, then drawn from
   * the list, four samples a pixel, cut where the scene's depth is nearer.
   */
  render(
    encoder: GPUCommandEncoder,
    params: FrameParams,
    d: WorldHeatDraw,
    field: { view: GPUTextureView; grid: WorldGrid; edges: GPUBuffer; id: number },
    sceneDepth: GPUTextureView,
    depthFormat: GPUTextureFormat,
    lut: GPUTextureView,
    lutSampler: GPUSampler,
    width: number,
    height: number,
  ): void {
    if (!this.fold || !this.draw || !this.haloPipe) return;
    const dev = this.device;
    const g = field.grid;
    const lay = barLayout(g, d.radius, BARS_MAX, (d.bars?.style ?? 'hexagons') === 'hexagons');
    this.layout = lay;
    const count = lay.nx * lay.nz;
    if (!this.list || this.list.size < count * BAR_BYTES) {
      this.list?.destroy();
      this.list = dev.createBuffer({ label: 'bars', size: Math.max(64, count * BAR_BYTES), usage: GPUBufferUsage.STORAGE });
      this.key = '';
    }
    if (!this.meter || this.meter.width !== lay.nx || this.meter.height !== lay.nz) {
      this.meter?.destroy();
      this.meter = dev.createTexture({
        label: 'bars meter',
        size: [lay.nx, lay.nz],
        format: 'r32float',
        // Read back for the exposure, and by the draw: a far bar takes its neighbours' mean height.
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.key = '';
    }
    if (!this.colour || this.w !== width || this.h !== height) {
      this.colour?.destroy();
      this.colourMs?.destroy();
      this.depth?.destroy();
      this.glow?.destroy();
      this.glowMs?.destroy();
      this.haloTex?.destroy();
      const hw = Math.max(1, Math.ceil(width / HALO_SCALE));
      const hh = Math.max(1, Math.ceil(height / HALO_SCALE));
      this.glow = dev.createTexture({
        label: 'bars glow',
        size: [width, height],
        format: BARS_COLOUR_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.glowMs = dev.createTexture({
        label: 'bars glow (samples)',
        size: [width, height],
        format: BARS_COLOUR_FORMAT,
        sampleCount: BARS_SAMPLES,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.haloTex = dev.createTexture({
        label: 'bars halo',
        size: [hw, hh],
        format: BARS_COLOUR_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.glowView = this.glow.createView();
      this.glowMsView = this.glowMs.createView();
      this.colour = dev.createTexture({
        label: 'bars',
        size: [width, height],
        format: BARS_COLOUR_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.colourMs = dev.createTexture({
        label: 'bars (samples)',
        size: [width, height],
        format: BARS_COLOUR_FORMAT,
        sampleCount: BARS_SAMPLES,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.depth = dev.createTexture({
        label: 'bars depth',
        size: [width, height],
        format: depthFormat,
        sampleCount: BARS_SAMPLES,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.colourView = this.colour.createView();
      this.colourMsView = this.colourMs.createView();
      this.depthView = this.depth.createView();
      this.w = width;
      this.h = height;
    }
    const verts = barVerts(d.bars?.style ?? 'hexagons');
    const ground = d.bars?.ground ?? null;
    const key = [field.id, lay.k, lay.nx, lay.nz, lay.hex ? 'h' : 's', ground ?? '', d.radius].join('|');
    if (key !== this.key) {
      this.key = key;
      this.verts = verts;
      dev.queue.writeBuffer(this.args, 0, Uint32Array.of(verts, 0, 0, 0) as unknown as BufferSource);
      dev.queue.writeBuffer(this.foldParams, 0, barsFold(g, lay, d));
      const pass = encoder.beginComputePass({ label: 'bars fold' });
      pass.setPipeline(this.fold);
      pass.setBindGroup(
        0,
        dev.createBindGroup({
          layout: this.fold.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: this.foldParams } },
            { binding: 1, resource: field.view },
            { binding: 2, resource: { buffer: field.edges } },
            { binding: 3, resource: { buffer: this.list } },
            { binding: 4, resource: { buffer: this.args } },
            { binding: 5, resource: this.meter.createView() },
          ],
        }),
      );
      pass.dispatchWorkgroups(Math.ceil(lay.nx / 8), Math.ceil(lay.nz / 8));
      pass.end();
    } else if (verts !== this.verts) {
      // Another shape: the vertices a bar, the count kept.
      this.verts = verts;
      dev.queue.writeBuffer(this.args, 0, Uint32Array.of(verts) as unknown as BufferSource);
    }
    dev.queue.writeBuffer(this.viewParams, 0, barsView(params, g, lay, d, height, this.view) as unknown as BufferSource);
    const pass = encoder.beginRenderPass({
      label: 'bars',
      colorAttachments: [
        { view: this.colourMsView!, resolveTarget: this.colourView!, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'discard' },
        { view: this.glowMsView!, resolveTarget: this.glowView!, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'discard' },
      ],
      depthStencilAttachment: { view: this.depthView!, depthClearValue: GPU_DEPTH_CLEAR, depthLoadOp: 'clear', depthStoreOp: 'discard' },
    });
    pass.setPipeline(this.draw);
    pass.setBindGroup(
      0,
      dev.createBindGroup({
        layout: this.draw.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.viewParams } },
          { binding: 1, resource: { buffer: this.list } },
          { binding: 2, resource: lut },
          { binding: 3, resource: lutSampler },
          { binding: 4, resource: sceneDepth },
          { binding: 5, resource: this.meter!.createView() },
        ],
      }),
    );
    pass.drawIndirect(this.args, 0);
    pass.end();
    // What glows, a quarter the size: the blit blurs it into the halo.
    const strength = Math.max(0, d.bars?.glow ?? 1);
    const ht = this.haloTex!;
    const hp = encoder.beginRenderPass({
      label: 'bars halo',
      colorAttachments: [{ view: ht.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }],
    });
    hp.setPipeline(this.haloPipe);
    hp.setBindGroup(
      0,
      dev.createBindGroup({
        layout: this.haloPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.glowView! },
          { binding: 1, resource: lutSampler },
        ],
      }),
    );
    hp.draw(3);
    hp.end();
    this.halo = strength > 0 ? { view: ht.createView(), w: ht.width, h: ht.height, strength } : null;
  }

  /** GPU memory held. */
  get bytes(): number {
    return (this.list?.size ?? 0) + (this.meter ? this.meter.width * this.meter.height * 4 : 0) + this.w * this.h * (8 + (8 + 4) * BARS_SAMPLES);
  }

  destroy(): void {
    this.list?.destroy();
    this.meter?.destroy();
    this.colour?.destroy();
    this.colourMs?.destroy();
    this.depth?.destroy();
    this.glow?.destroy();
    this.glowMs?.destroy();
    this.haloTex?.destroy();
    this.foldParams.destroy();
    this.viewParams.destroy();
    this.args.destroy();
  }
}
