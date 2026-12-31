/**
 * Surface and volume heat on WebGPU (render/worldHeat.ts says what they are).
 *
 * The rows go into a grid fixed in the world by a compute pass derived from the splat's own vertex shader - the
 * point shader, or the line shader for line heat - so the filters, the groups and their colours, the difference's
 * sides, value weights, lifetime fades, the slice and the volumes are the same code as on screen. Then:
 *
 * - round spots: each row adds to its one cell, and two folds (across, then up) spread it by the sprite's kernel;
 * - wedges and line heat: each row stamps its own shape into the cells it covers, evaluated at their centres, and
 *   the folds pass it through.
 *
 * The folded field is published as an rgba16float 3D texture (the density, and with team colours the three colour
 * sums the composite divides by it). The paint reads it at every visible surface into the heat target, so the
 * composite, the exposure meter and the legend take it as any heat; the cloud ray-marches it into a colour target
 * of its own, drawn over the picture in the composite pass, and keeps the densest value along each ray for the
 * exposure meter.
 */

import { CURVE_U0, CURVE_U1 } from '../../state/curve';
import { cutFrom, hardCut } from '../../cut/draw';
import type { FrameParams } from '../types';
import { cloudDepth, gridCells, type WorldGrid, type WorldHeatDraw, type WorldLook } from '../worldHeat';
import { GpuBars } from './worldBars';
import { GPU_DEPTH_FORMAT, GPU_DEPTH_TEST } from '../depth';
import { COMPOSITE_WGSL, FLAG_GROUND_PROJECTED, FLAG_HAS_DIRS, FLAG_RATE, FLAG_SMOOTH_RAMP, FLAG_USE_CURVE, HEAT_WGSL, LINE_EARLY_CAP, LINE_HEAT_WGSL } from './shaders';

/** Fixed-point scale of the sums. */
export const WORLD_SCALE = 4096;
/** Cells a stamped row may cover; past it the row adds to its own cell only. */
export const STAMP_MAX_CELLS = 4096;
/** Kernel taps the fold may read in one frame (cells times taps times channels): a few milliseconds. */
export const FOLD_TAPS_PER_FRAME = 96 * 1024 * 1024;
/** Steps a ray takes through the cloud at most. */
export const MARCH_STEPS = 256;
/** Bytes of sums laid elsewhere (`WorldHeatDraw.upload`) written into the grid a frame. */
export const UPLOAD_BYTES_PER_FRAME = 8 * 1024 * 1024;

/** Bits of `WorldParams.dims.w`. */
export const W_STAMP = 1;
export const W_TEAM = 2;
export const W_PROJECT = 4;
export const W_LINES = 8;
export const W_RATE = 16;

function swapOnce(src: string, from: string, to: string, what: string): string {
  const at = src.indexOf(from);
  if (at < 0 || src.indexOf(from, at + 1) >= 0) throw new Error(`world heat shader: ${what} not found once`);
  return src.slice(0, at) + to + src.slice(at + from.length);
}

const WORLD_PARAMS = /* wgsl */ `
struct WorldParams {
  // grid corner x, bottom y, corner z, the sprite radius
  origin : vec4<f32>,
  // cell width, 1 / cell, layers, fixed-point scale
  cell   : vec4<f32>,
  // cells across x, layers, cells across z, flags (1 stamp, 2 team, 4 project down, 8 lines, 16 rate map)
  dims   : vec4<u32>,
  // the kernel: centre intensity, edge intensity, falloff, ramp flags
  kern   : vec4<f32>,
};
@group(0) @binding(17) var<uniform> wp : WorldParams;
@group(0) @binding(18) var<storage, read_write> grid : array<atomic<u32>>;
// The layers' edges, ny + 1 of them.
@group(0) @binding(19) var<storage, read> edges : array<f32>;

fn wHash(x0 : u32) -> u32 {
  var x = x0;
  x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u;
  return x;
}
fn wRound(x : f32, h : u32) -> i32 {
  return i32(clamp(floor(x + f32(h & 0xffffffu) / 16777216.0), -2.0e9, 2.0e9));
}
// A 64-bit add from two 32-bit atomics, as the screen bins do (heatBin.ts).
fn wAdd(i : u32, q : i32) {
  if (q == 0) { return; }
  let uq = bitcast<u32>(q);
  let old = atomicAdd(&grid[i], uq);
  var hi = select(0u, 0xffffffffu, q < 0);
  if (old + uq < old) { hi = hi + 1u; }
  if (hi != 0u) { atomicAdd(&grid[i + 1u], hi); }
}
fn wLayer(y : f32) -> u32 {
  let ny = wp.dims.y;
  if ((wp.dims.w & ${W_PROJECT}u) != 0u || ny <= 1u) { return 0u; }
  var lo = 0u;
  var hi = ny;
  while (hi - lo > 1u) {
    let m = (lo + hi) / 2u;
    if (edges[m] <= y) { lo = m; } else { hi = m; }
  }
  return lo;
}
fn wCells() -> u32 { return wp.dims.x * wp.dims.y * wp.dims.z; }
fn wPut(cell : u32, v : f32, team : vec3<f32>, h : u32) {
  let s = wp.cell.w;
  if ((wp.dims.w & ${W_RATE}u) != 0u) {
    // The rate map's sums, as the splat writes them (shaders.ts fsHeat): the heat, the + side's heat, and the
    // square over the pass weight (team.x the side, team.y the pass weight).
    let a = abs(v);
    let plane = wCells() * 2u;
    wAdd(cell * 2u, wRound(a * s, h));
    wAdd(plane + cell * 2u, wRound(a * team.x * s, wHash(h + 1u)));
    wAdd(plane * 2u + cell * 2u, wRound(a * a / max(team.y, 1e-20) * s, wHash(h + 2u)));
    return;
  }
  wAdd(cell * 2u, wRound(v * s, h));
  if ((wp.dims.w & ${W_TEAM}u) != 0u) {
    let plane = wCells() * 2u;
    wAdd(plane + cell * 2u, wRound(v * team.x * s, wHash(h + 1u)));
    wAdd(plane * 2u + cell * 2u, wRound(v * team.y * s, wHash(h + 2u)));
    wAdd(plane * 3u + cell * 2u, wRound(v * team.z * s, wHash(h + 3u)));
  }
}
// What rides with a row's heat: its group colour, or for the rate map its side and the pass weight.
fn worldTeam(teamAB : vec3<f32>, sgn : f32, flags : u32) -> vec3<f32> {
  if ((flags & ${FLAG_RATE}u) != 0u) { return vec3<f32>(select(0.0, 1.0, sgn > 0.0), u.shape2.y, 0.0); }
  return teamAB;
}
fn wRamp(d : f32) -> f32 {
  let flags = u32(wp.kern.w);
  var t : f32;
  if ((flags & ${FLAG_USE_CURVE}u) != 0u) {
    t = textureSampleLevel(curveTex, curveSamp, vec2<f32>(mix(${CURVE_U0}, ${CURVE_U1}, d), 0.5), 0.0).r;
  } else {
    t = pow(max(0.0, 1.0 - d), wp.kern.z);
    if ((flags & ${FLAG_SMOOTH_RAMP}u) != 0u) { t = smoothstep(0.0, 1.0, t); }
  }
  return mix(wp.kern.y, wp.kern.x, t);
}

// One row into the grid: the segment a..b (a point when they agree), its weight at each end, the route's caps
// (2 start, 4 end), its heading byte (255 none), its group colour.
fn worldAdd(a : vec3<f32>, b : vec3<f32>, wa : f32, wb : f32, caps : u32, dirQ : u32, team : vec3<f32>, row : u32) {
  let nx = i32(wp.dims.x);
  let ny = i32(wp.dims.y);
  let nz = i32(wp.dims.z);
  let inv = wp.cell.y;
  let h0 = wHash(row * 2654435761u + 977u);
  let isLine = (wp.dims.w & ${W_LINES}u) != 0u;
  if ((wp.dims.w & ${W_STAMP}u) == 0u) {
    // One cell: the folds spread it.
    let g = vec2<i32>(floor((b.xz - wp.origin.xz) * inv));
    if (g.x < 0 || g.y < 0 || g.x >= nx || g.y >= nz) { return; }
    let j = i32(wLayer(b.y));
    wPut((u32(j) * u32(nz) + u32(g.y)) * u32(nx) + u32(g.x), wb, team, h0);
    return;
  }
  let r = wp.origin.w;
  let lo = min(a, b) - vec3<f32>(r);
  let hi = max(a, b) + vec3<f32>(r);
  let c0 = max(vec2<i32>(floor((lo.xz - wp.origin.xz) * inv)), vec2<i32>(0));
  let c1 = min(vec2<i32>(floor((hi.xz - wp.origin.xz) * inv)), vec2<i32>(nx - 1, nz - 1));
  let j0 = i32(wLayer(lo.y));
  let j1 = i32(wLayer(hi.y));
  if (c1.x < c0.x || c1.y < c0.y) { return; }
  let count = (c1.x - c0.x + 1) * (c1.y - c0.y + 1) * (j1 - j0 + 1);
  if (count > ${STAMP_MAX_CELLS}) {
    let g = clamp(vec2<i32>(floor((b.xz - wp.origin.xz) * inv)), vec2<i32>(0), vec2<i32>(nx - 1, nz - 1));
    wPut((wLayer(b.y) * u32(nz) + u32(g.y)) * u32(nx) + u32(g.x), wb * wp.kern.x, team, h0);
    return;
  }
  let ab = b - a;
  let len2 = dot(ab, ab);
  var heading = vec2<f32>(0.0);
  let wedge = dirQ != 255u && u.dirCfg.x < 3.14159;
  if (wedge) {
    let br = f32(dirQ) * (6.28318530718 / 255.0);
    heading = vec2<f32>(sin(br), -cos(br));
  }
  let flatY = (wp.dims.w & ${W_PROJECT}u) != 0u;
  var k = 0u;
  for (var j = j0; j <= j1; j++) {
    let e0 = edges[j];
    let e1 = edges[j + 1];
    for (var z = c0.y; z <= c1.y; z++) {
      for (var x = c0.x; x <= c1.x; x++) {
        k++;
        let cxz = wp.origin.xz + (vec2<f32>(f32(x), f32(z)) + vec2<f32>(0.5)) * wp.cell.x;
        var d : f32;
        var t = 1.0;
        if (isLine && len2 > 1e-12) {
          // Height: the segment's middle within this layer, so a thick layer counts as near as its nearest part.
          let cy = select(clamp(mix(a.y, b.y, 0.5), e0, e1), mix(a.y, b.y, 0.5), flatY);
          let c = vec3<f32>(cxz.x, cy, cxz.y);
          t = dot(c - a, ab) / len2;
          if (t < 0.0) {
            if ((caps & 2u) == 0u) { continue; }
            d = distance(c, a);
          } else if (t > 1.0) {
            if ((caps & 4u) == 0u) { continue; }
            d = distance(c, b);
          } else {
            d = distance(c, a + ab * t);
          }
        } else {
          var dy = b.y - clamp(b.y, e0, e1);
          if (flatY) { dy = 0.0; }
          d = length(vec3<f32>(cxz.x - b.x, dy, cxz.y - b.z));
        }
        let du = d / r;
        if (du > 1.0) { continue; }
        var v = wRamp(du) * mix(wa, wb, clamp(t, 0.0, 1.0));
        if (wedge) {
          let o = cxz - b.xz;
          let dl = length(o);
          if (dl > r * 1e-4) {
            let off = acos(clamp(dot(o / dl, heading), -1.0, 1.0));
            let sw = max(u.dirCfg.y, 0.02);
            let e = clamp((off - (u.dirCfg.x - sw)) / (2.0 * sw), 0.0, 1.0);
            v = v * (1.0 - e * e * (3.0 - 2.0 * e)) * u.dirCfg.z;
          }
        }
        wPut((u32(j) * u32(nz) + u32(z)) * u32(nx) + u32(x), v, team, wHash(h0 + k * 7u));
      }
    }
  }
}
`;

const ENTRY = /* wgsl */ `
@compute @workgroup_size(256)
fn csWorld(@builtin(global_invocation_id) gid : vec3<u32>, @builtin(num_workgroups) nwg : vec3<u32>) {
  var out : VsOut;
  let sprite = gid.x + gid.y * nwg.x * 256u;
  if (sprite >= bitcast<u32>(u.filterRangeA.x)) { return; }
  let corner = 0u;`;

/** The shared edits: the compute head in place of the vertex head, and no distance cull (it moves with the camera). */
function deriveHead(src: string, perRow: number): string {
  let s = swapOnce(
    src,
    `@vertex\nfn vsHeat(@builtin(vertex_index) vid : u32) -> VsOut {\n  var out : VsOut;\n  let sprite = vid / ${perRow}u;\n  let corner = vid % ${perRow}u;`,
    WORLD_PARAMS + ENTRY,
    'vertex head',
  );
  s = swapOnce(s, 'if (cullNear > 0.0 || cullFar > 0.0) {', 'if (false && (cullNear > 0.0 || cullFar > 0.0)) {', 'distance cull');
  return s;
}

/** Rows into the grid, as points: one cell each (bin) or each its spot or wedge (stamp). */
export function worldPointWgsl(stamp: boolean): string {
  let s = deriveHead(HEAT_WGSL, 3);
  if (!stamp) {
    // No wedge without the stamp, and so no direction read.
    s = swapOnce(s, `if ((flags & ${FLAG_HAS_DIRS}u) != 0u) { dirQ = (dirs[row >> 2u] >> ((row & 3u) * 8u)) & 0xffu; }`, '', 'direction read');
  }
  const tailFrom = s.indexOf('  var clip = u.viewProj * vec4<f32>(p - u.camCull.xyz, 1.0);');
  if (tailFrom < 0) throw new Error('world heat shader: splat tail not found');
  return (
    s.slice(0, tailFrom) + /* wgsl */ `  if (reject || fade <= 0.0 || visible <= 0.0) { return; }
  let w = sgn * fade * visible * u.shape2.y;
  worldAdd(p, p, w, w, 0u, dirQ, worldTeam(out.teamAB, sgn, flags), row);
}
`
  );
}

/** Line heat into the grid: each row's segment from the route's previous sample, stamped. */
export function worldLineWgsl(): string {
  let s = deriveHead(LINE_HEAT_WGSL, 18);
  if (!s.includes(LINE_EARLY_CAP)) throw new Error('world heat shader: early cap not found');
  s = s.replace(LINE_EARLY_CAP, '');
  const tailFrom = s.indexOf('  var clipA = u.viewProj * vec4<f32>(a - u.camCull.xyz, 1.0);');
  if (tailFrom < 0) throw new Error('world heat shader: line tail not found');
  return (
    s.slice(0, tailFrom) + /* wgsl */ `  if (reject || fade <= 0.0 || visible <= 0.0) { return; }
  let w = sgn * fade * visible * u.shape2.y;
  worldAdd(a, p, w * fadeA, w * fadeB, lineFlags, 255u, worldTeam(out.teamAB, sgn, flags), row);
}
`
  );
}

/** The folds: across (64-bit sums to floats), then up (to the published texture). */
export const WORLD_FOLD_WGSL = /* wgsl */ `
struct FoldParams {
  // cells across x, layers, cells across z, channels
  dims : vec4<u32>,
  // reach across T, reach up TY, 1 / fixed-point scale, the first layer of this dispatch
  reach : vec4<f32>,
};
@group(0) @binding(0) var<uniform> fp : FoldParams;
@group(0) @binding(1) var<storage, read> sums : array<u32>;
@group(0) @binding(2) var<storage, read_write> across : array<f32>;
// The across weights, (2T + 1)^2, then the up weights, ny * (2TY + 1).
@group(0) @binding(3) var<storage, read> taps : array<f32>;
@group(0) @binding(4) var field : texture_storage_3d<rgba16float, write>;
@group(0) @binding(5) var<storage, read> acrossIn : array<f32>;

fn wide(i : u32) -> f32 {
  let lo = sums[i];
  let hi = sums[i + 1u];
  if (hi == 0u) { return f32(lo); }
  if (hi == 0xffffffffu) { return -f32(0u - lo); }
  return f32(bitcast<i32>(hi)) * 4294967296.0 + f32(lo);
}

@compute @workgroup_size(8, 8, 1)
fn csAcross(@builtin(global_invocation_id) g : vec3<u32>) {
  let nx = fp.dims.x;
  let nz = fp.dims.z;
  if (g.x >= nx || g.y >= nz) { return; }
  let j = g.z + u32(fp.reach.w);
  if (j >= fp.dims.y) { return; }
  let cells = nx * fp.dims.y * nz;
  let T = i32(fp.reach.x);
  let n = 2 * T + 1;
  for (var ch = 0u; ch < fp.dims.w; ch++) {
    var sum = 0.0;
    for (var dz = -T; dz <= T; dz++) {
      let z = i32(g.y) - dz;
      if (z < 0 || z >= i32(nz)) { continue; }
      for (var dx = -T; dx <= T; dx++) {
        let x = i32(g.x) - dx;
        if (x < 0 || x >= i32(nx)) { continue; }
        let w = taps[(dz + T) * n + (dx + T)];
        if (w == 0.0) { continue; }
        let cell = (j * nz + u32(z)) * nx + u32(x);
        sum += w * wide((ch * cells + cell) * 2u);
      }
    }
    across[ch * cells + (j * nz + g.y) * nx + g.x] = sum * fp.reach.z;
  }
}

@compute @workgroup_size(8, 8, 1)
fn csUp(@builtin(global_invocation_id) g : vec3<u32>) {
  let nx = fp.dims.x;
  let ny = fp.dims.y;
  let nz = fp.dims.z;
  if (g.x >= nx || g.y >= nz) { return; }
  let j = i32(g.z + u32(fp.reach.w));
  if (j >= i32(ny)) { return; }
  let cells = nx * ny * nz;
  let T = i32(fp.reach.x);
  let TY = i32(fp.reach.y);
  let n = 2 * TY + 1;
  let base = u32((2 * T + 1) * (2 * T + 1));
  var v = vec4<f32>(0.0);
  for (var o = -TY; o <= TY; o++) {
    let s = j + o;
    if (s < 0 || s >= i32(ny)) { continue; }
    let w = taps[base + u32(j * n + o + TY)];
    if (w == 0.0) { continue; }
    let cell = (u32(s) * nz + g.y) * nx + g.x;
    v.x += w * acrossIn[cell];
    if (fp.dims.w > 1u) {
      v.y += w * acrossIn[cells + cell];
      v.z += w * acrossIn[cells * 2u + cell];
      v.w += w * acrossIn[cells * 3u + cell];
    }
  }
  textureStore(field, vec3<i32>(i32(g.x), j, i32(g.y)), clamp(v, vec4<f32>(-65000.0), vec4<f32>(65000.0)));
}
`;

const WORLD_VIEW = /* wgsl */ `
struct ViewParams {
  // clip to world, relative to the camera's origin (FrameParams.viewProjRel)
  invViewProj : mat4x4<f32>,
  // grid corner x, bottom y, corner z (origin-relative), 1 when the layers are even
  origin : vec4<f32>,
  // grid size x, height (top - bottom), size z, layers
  size : vec4<f32>,
  // the heat target's size, scene pixels per heat texel, the shortest cell side
  screen : vec4<f32>,
  // the cloud: 1 / frame gain, saturation, signed, response
  look : vec4<f32>,
  // floor, team colours, team boost, opacity
  look2 : vec4<f32>,
  // altitude band low, high (origin-relative; low > high: none), unused, steps at most
  band : vec4<f32>,
  // unused xy, the ground's height (origin-relative), 1 to paint it where nothing is drawn
  slab : vec4<f32>,
  // the cloud: the depth that takes one step's opacity (a third of the kernel radius, world units), unused yzw
  march : vec4<f32>,
  // the data's cut (cut/draw.ts), origin-relative
  cutLo : vec4<f32>,
  cutHi : vec4<f32>,
  cutSlab : vec4<f32>,
};
@group(0) @binding(0) var<uniform> vp : ViewParams;
@group(0) @binding(1) var depthTex : texture_depth_2d;
@group(0) @binding(2) var field : texture_3d<f32>;
@group(0) @binding(3) var fieldSamp : sampler;
@group(0) @binding(4) var<storage, read> edges : array<f32>;

struct FsOut {
  @builtin(position) pos : vec4<f32>,
};

@vertex
fn vsFull(@builtin(vertex_index) vid : u32) -> FsOut {
  var out : FsOut;
  let p = vec2<f32>(f32((vid & 1u) << 1u), f32(vid & 2u));
  out.pos = vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
  return out;
}

// Height to the texture's layer coordinate: layer centres at (j + 0.5) / ny.
fn heightV(y : f32) -> f32 {
  let ny = u32(vp.size.w);
  let y0 = vp.origin.y;
  if (vp.origin.w > 0.5) { return (y - y0) / max(1e-9, vp.size.y); }
  var lo = 0u;
  var hi = ny;
  let ly = y - y0;
  if (ly <= edges[0]) { return 0.0; }
  if (ly >= edges[ny]) { return 1.0; }
  while (hi - lo > 1u) {
    let m = (lo + hi) / 2u;
    if (edges[m] <= ly) { lo = m; } else { hi = m; }
  }
  return (f32(lo) + (ly - edges[lo]) / max(1e-9, edges[lo + 1u] - edges[lo])) / f32(ny);
}

fn unproject(ndc : vec3<f32>) -> vec3<f32> {
  let h = vp.invViewProj * vec4<f32>(ndc, 1.0);
  return h.xyz / h.w;
}

fn fieldAt(p : vec3<f32>) -> vec4<f32> {
  let uvw = vec3<f32>((p.x - vp.origin.x) / vp.size.x, heightV(p.y), (p.z - vp.origin.z) / vp.size.z);
  if (any(uvw < vec3<f32>(0.0)) || any(uvw > vec3<f32>(1.0))) { return vec4<f32>(0.0); }
  return textureSampleLevel(field, fieldSamp, uvw, 0.0);
}

fn ndcOf(px : vec2<f32>) -> vec2<f32> {
  return vec2<f32>(px.x / vp.screen.x * 2.0 - 1.0, 1.0 - px.y / vp.screen.y * 2.0);
}
fn sceneDepth(px : vec2<f32>) -> f32 {
  let dims = vec2<i32>(textureDimensions(depthTex));
  let dc = clamp(vec2<i32>(px * vp.screen.z), vec2<i32>(0), dims - vec2<i32>(1));
  return textureLoad(depthTex, dc, 0);
}
`;

/** The paint: the field at every visible surface, into the heat target. */
export const WORLD_PAINT_WGSL =
  WORLD_VIEW + /* wgsl */ `
@fragment
fn fsPaint(in : FsOut) -> @location(0) vec4<f32> {
  let d = sceneDepth(in.pos.xy);
  let ndc = ndcOf(in.pos.xy);
  // The surface point under this texel. Reverse-Z: 0 is the sky. With no level loaded the ground is a plane at
  // the ground height.
  var p = vec3<f32>(0.0);
  var hit = d > 0.0;
  if (hit) {
    p = unproject(vec3<f32>(ndc, d));
  } else if (vp.slab.w > 0.5) {
    let a = unproject(vec3<f32>(ndc, 1.0));
    let dir = unproject(vec3<f32>(ndc, 0.5)) - a;
    if (abs(dir.y) > 1e-12) {
      let t = (vp.slab.z - a.y) / dir.y;
      hit = t >= 0.0;
      p = a + dir * t;
    }
  }
  // The texel's footprint on the surface, from its neighbours (taken before any branch, as derivatives must be),
  // held to a few cells so a silhouette does not smear. Four reads across it: a line far away, narrower than a
  // texel, then adds its heat to the texel it crosses instead of flickering in and out between texel centres.
  let reach = vp.screen.w * 4.0;
  var fx = dpdx(p) * 0.5;
  var fy = dpdy(p) * 0.5;
  if (length(fx) > reach) { fx = normalize(fx) * reach; }
  if (length(fy) > reach) { fy = normalize(fy) * reach; }
  if (!hit) { return vec4<f32>(0.0); }
  return 0.25 * (fieldAt(p + 0.5 * (fx + fy)) + fieldAt(p + 0.5 * (fx - fy)) + fieldAt(p - 0.5 * (fx + fy)) + fieldAt(p - 0.5 * (fx - fy)));
}
`;

/** The Oklab conversion the composite colours team heat with, taken from its source so the two never differ. */
const OKLAB_WGSL = (() => {
  const a = COMPOSITE_WGSL.indexOf('fn oklabToSrgb(');
  const b = COMPOSITE_WGSL.indexOf('@fragment', a);
  if (a < 0 || b < 0) throw new Error('world heat shader: oklabToSrgb not found');
  return COMPOSITE_WGSL.slice(a, b);
})();

/** The cloud: a ray through the field, coloured as the composite colours heat. */
export const WORLD_MARCH_WGSL =
  WORLD_VIEW +
  OKLAB_WGSL + /* wgsl */ `
@group(0) @binding(5) var lutTex : texture_2d<f32>;
@group(0) @binding(6) var lutSamp : sampler;

struct MarchOut {
  @location(0) colour : vec4<f32>,
  @location(1) meter : vec4<f32>,
};

// The composite's mapping (shaders.ts fsComposite, the plain and team paths): density to ramp, colour and alpha.
fn heatColour(hv : vec4<f32>) -> vec4<f32> {
  let h = hv.r * vp.look.x;
  let k = abs(h) / max(vp.look.y, 1e-6);
  var t = k;
  if (vp.look.w > 1.5) { t = log2(1.0 + k * 7.0) / 3.0; } else if (vp.look.w > 0.5) { t = 1.0 - exp(-k); }
  t = clamp(t, 0.0, 1.0);
  if (vp.look2.x > 0.0 && k > 1e-4) { t = mix(vp.look2.x, 1.0, t); }
  var row = 0.25;
  if (vp.look.z > 0.5 && h < 0.0) { row = 0.75; }
  let c = textureSampleLevel(lutTex, lutSamp, vec2<f32>(t, row), 0.0);
  var rgb = c.rgb;
  if (vp.look2.y > 0.5) {
    let w = max(abs(hv.r), 1e-6);
    let ab = vec2<f32>(hv.g, hv.b) / w * max(0.0, vp.look2.z);
    rgb = oklabToSrgb(clamp(abs(hv.a) / w, 0.0, 1.0), ab.x, ab.y);
  }
  return vec4<f32>(rgb, c.a);
}

// Where a ray enters and leaves a box, or (1, 0) when it misses.
fn slabSpan(o : f32, d : f32, lo : f32, hi : f32, span : vec2<f32>) -> vec2<f32> {
  if (abs(d) < 1e-12) {
    if (o < lo || o > hi) { return vec2<f32>(1.0, 0.0); }
    return span;
  }
  let a = (lo - o) / d;
  let b = (hi - o) / d;
  return vec2<f32>(max(span.x, min(a, b)), min(span.y, max(a, b)));
}

@fragment
fn fsMarch(in : FsOut) -> MarchOut {
  var res : MarchOut;
  res.colour = vec4<f32>(0.0);
  res.meter = vec4<f32>(0.0);
  let ndc = ndcOf(in.pos.xy);
  let p0 = unproject(vec3<f32>(ndc, 1.0));
  let d = sceneDepth(in.pos.xy);
  var p1 : vec3<f32>;
  var tMax = 1.0;
  if (d > 0.0) {
    p1 = unproject(vec3<f32>(ndc, d));
  } else {
    p1 = unproject(vec3<f32>(ndc, 1e-7));
  }
  let dir = p1 - p0;
  var span = vec2<f32>(0.0, tMax);
  if (d <= 0.0) { span.y = 1.0; }
  span = slabSpan(p0.x, dir.x, vp.origin.x, vp.origin.x + vp.size.x, span);
  span = slabSpan(p0.y, dir.y, vp.origin.y, vp.origin.y + vp.size.y, span);
  span = slabSpan(p0.z, dir.z, vp.origin.z, vp.origin.z + vp.size.z, span);
  if (vp.band.x <= vp.band.y) { span = slabSpan(p0.y, dir.y, vp.band.x, vp.band.y, span); }
  for (var k = 0u; k < 3u; k++) { span = slabSpan(p0[k], dir[k], vp.cutLo[k], vp.cutHi[k], span); }
  if (vp.cutHi.w > 0.5) { span = slabSpan(dot(p0.xz, vp.cutSlab.xy), dot(dir.xz, vp.cutSlab.xy), vp.cutSlab.z, vp.cutSlab.w, span); }
  if (span.y <= span.x) { return res; }
  // Samples on planes fixed in the world, across the ray's steepest axis, half the shortest cell apart (doubled
  // until they fit the most steps), counted from the grid's corner: a point of the cloud is read at the same place
  // whatever the camera does, so it does not crawl or shimmer as the view moves (a jitter fixed to the pixel did).
  // Each plane stands for the slice half a spacing either side, cut to the ray's span: a ray that the ground or a
  // band cuts short loses its last slice by degrees, not one step at a time.
  let ad = abs(dir);
  var ax = 0u;
  if (ad.y >= ad.x && ad.y >= ad.z) { ax = 1u; } else if (ad.z >= ad.x) { ax = 2u; }
  let da = dir[ax];
  let base = vp.origin[ax];
  let e0 = p0[ax] + da * span.x - base;
  let e1 = p0[ax] + da * span.y - base;
  let lo = min(e0, e1);
  let hi = max(e0, e1);
  var s = vp.screen.w * 0.5;
  let need = (hi - lo) / s + 1.0;
  if (need > vp.band.w) { s = s * exp2(ceil(log2(need / vp.band.w))); }
  let kLo = floor(lo / s + 0.5);
  let kHi = floor(hi / s + 0.5);
  let n = min(kHi - kLo + 1.0, vp.band.w + 2.0);
  // Opacity per depth unit of the hottest colour (a third of the kernel radius, not the grid's cell: the cloud
  // looks the same on any grid the data and memory give), each slice taking its length's share.
  let slice = s * length(dir) / max(abs(da), 1e-12);
  let per = slice / max(vp.march.x, 1e-9);
  // The cloud's thickness adds up along the ray, its colour is that of the hottest heat on it (each step weighs by its
  // heat to the fourth power, so sides and teams still blend). Colour laid front to back was the mean of the wide
  // faint shell in front of every hot place: the cloud stayed red where spots and paint show yellow and white, and
  // the exposure, metered on the hottest value of each ray, set a scale the cloud never reached (2026-12-21).
  var alpha = 0.0;
  var tint = vec3<f32>(0.0);
  var heavy = 0.0;
  var peak = 0.0;
  var peakSigned = 0.0;
  for (var i = 0.0; i < n; i += 1.0) {
    var k = kLo + i;
    if (da < 0.0) { k = kHi - i; }
    let c0 = k * s;
    let part = clamp((min(c0 + 0.5 * s, hi) - max(c0 - 0.5 * s, lo)) / s, 0.0, 1.0);
    if (part <= 0.0) { continue; }
    let at = clamp(c0, lo, hi) + base;
    let p = p0 + dir * ((at - p0[ax]) / da);
    let hv = fieldAt(p);
    if (abs(hv.r) > peak) { peak = abs(hv.r); peakSigned = hv.r; }
    if (abs(hv.r) * vp.look.x <= 1e-4 * vp.look.y) { continue; }
    let c = heatColour(hv);
    let a = 1.0 - pow(1.0 - clamp(c.a * vp.look2.w, 0.0, 0.995), per * part);
    let q = hv.r * vp.look.x / max(vp.look.y, 1e-6);
    let w = q * q * q * q * part * (1.0 - alpha);
    tint = tint + c.rgb * w;
    heavy = heavy + w;
    alpha = alpha + a * (1.0 - alpha);
    if (alpha > 0.995) { break; }
  }
  if (heavy > 0.0) { res.colour = vec4<f32>(tint / heavy * alpha, alpha); }
  res.meter = vec4<f32>(peakSigned, 0.0, 0.0, 0.0);
  return res;
}
`;

/** The cloud over the picture: premultiplied. */
export const WORLD_BLIT_WGSL = /* wgsl */ `
@group(0) @binding(0) var cloud : texture_2d<f32>;
@group(0) @binding(1) var samp : sampler;
// x: how far the cloud has faded in over the sprites; y: the bars' halo strength (0: none); zw: a halo texel.
@group(0) @binding(2) var<uniform> blit : vec4<f32>;
// The bars' glow at a quarter of the picture's size (worldBars.ts), blurred here into a soft halo added over it.
@group(0) @binding(3) var halo : texture_2d<f32>;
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
fn fsBlit(in : FsOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(cloud, samp, in.uv, 0.0) * blit.x;
  if (blit.y <= 0.0) { return c; }
  // Thirteen taps on two rings and the centre, two and four halo texels out: a soft glow, added (no alpha), so it
  // lightens the level round the hottest bars without hiding it.
  var sum = textureSampleLevel(halo, samp, in.uv, 0.0).rgb * 0.2;
  for (var i = 0; i < 6; i++) {
    let a = f32(i) * 1.0471976 + 0.5;
    let d = vec2<f32>(cos(a), sin(a)) * blit.zw;
    sum += textureSampleLevel(halo, samp, in.uv + d * 1.5, 0.0).rgb * 0.08;
    sum += textureSampleLevel(halo, samp, in.uv + d * 3.5, 0.0).rgb * 0.0533;
  }
  // A third of it: a halo, never a white-out that hides the bars under it.
  return c + vec4<f32>(sum * (0.35 * blit.y * blit.x), 0.0);
}
`;

/** `ViewParams`: the inverse view, then seven vec4s. */
export const VIEW_BYTES = 16 * 4 + 11 * 16;

/** Inverse of a column-major 4x4, in double precision. */
export function invert4(m: ArrayLike<number>, out: Float32Array): boolean {
  const a = Array.from({ length: 16 }, (_, i) => m[i]);
  const inv = new Array<number>(16);
  inv[0] = a[5] * a[10] * a[15] - a[5] * a[11] * a[14] - a[9] * a[6] * a[15] + a[9] * a[7] * a[14] + a[13] * a[6] * a[11] - a[13] * a[7] * a[10];
  inv[4] = -a[4] * a[10] * a[15] + a[4] * a[11] * a[14] + a[8] * a[6] * a[15] - a[8] * a[7] * a[14] - a[12] * a[6] * a[11] + a[12] * a[7] * a[10];
  inv[8] = a[4] * a[9] * a[15] - a[4] * a[11] * a[13] - a[8] * a[5] * a[15] + a[8] * a[7] * a[13] + a[12] * a[5] * a[11] - a[12] * a[7] * a[9];
  inv[12] = -a[4] * a[9] * a[14] + a[4] * a[10] * a[13] + a[8] * a[5] * a[14] - a[8] * a[6] * a[13] - a[12] * a[5] * a[10] + a[12] * a[6] * a[9];
  inv[1] = -a[1] * a[10] * a[15] + a[1] * a[11] * a[14] + a[9] * a[2] * a[15] - a[9] * a[3] * a[14] - a[13] * a[2] * a[11] + a[13] * a[3] * a[10];
  inv[5] = a[0] * a[10] * a[15] - a[0] * a[11] * a[14] - a[8] * a[2] * a[15] + a[8] * a[3] * a[14] + a[12] * a[2] * a[11] - a[12] * a[3] * a[10];
  inv[9] = -a[0] * a[9] * a[15] + a[0] * a[11] * a[13] + a[8] * a[1] * a[15] - a[8] * a[3] * a[13] - a[12] * a[1] * a[11] + a[12] * a[3] * a[9];
  inv[13] = a[0] * a[9] * a[14] - a[0] * a[10] * a[13] - a[8] * a[1] * a[14] + a[8] * a[2] * a[13] + a[12] * a[1] * a[10] - a[12] * a[2] * a[9];
  inv[2] = a[1] * a[6] * a[15] - a[1] * a[7] * a[14] - a[5] * a[2] * a[15] + a[5] * a[3] * a[14] + a[13] * a[2] * a[7] - a[13] * a[3] * a[6];
  inv[6] = -a[0] * a[6] * a[15] + a[0] * a[7] * a[14] + a[4] * a[2] * a[15] - a[4] * a[3] * a[14] - a[12] * a[2] * a[7] + a[12] * a[3] * a[6];
  inv[10] = a[0] * a[5] * a[15] - a[0] * a[7] * a[13] - a[4] * a[1] * a[15] + a[4] * a[3] * a[13] + a[12] * a[1] * a[7] - a[12] * a[3] * a[5];
  inv[14] = -a[0] * a[5] * a[14] + a[0] * a[6] * a[13] + a[4] * a[1] * a[14] - a[4] * a[2] * a[13] - a[12] * a[1] * a[6] + a[12] * a[2] * a[5];
  inv[3] = -a[1] * a[6] * a[11] + a[1] * a[7] * a[10] + a[5] * a[2] * a[11] - a[5] * a[3] * a[10] - a[9] * a[2] * a[7] + a[9] * a[3] * a[6];
  inv[7] = a[0] * a[6] * a[11] - a[0] * a[7] * a[10] - a[4] * a[2] * a[11] + a[4] * a[3] * a[10] + a[8] * a[2] * a[7] - a[8] * a[3] * a[6];
  inv[11] = -a[0] * a[5] * a[11] + a[0] * a[7] * a[9] + a[4] * a[1] * a[11] - a[4] * a[3] * a[9] - a[8] * a[1] * a[7] + a[8] * a[3] * a[5];
  inv[15] = a[0] * a[5] * a[10] - a[0] * a[6] * a[9] - a[4] * a[1] * a[10] + a[4] * a[2] * a[9] + a[8] * a[1] * a[6] - a[8] * a[2] * a[5];
  const det = a[0] * inv[0] + a[1] * inv[4] + a[2] * inv[8] + a[3] * inv[12];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-300) return false;
  for (let i = 0; i < 16; i++) out[i] = inv[i] / det;
  return true;
}

/** Which compute pipeline bins this frame's rows. */
export type WorldBinKind = 'bin' | 'stamp' | 'lines';

/** The bindings each bin pipeline reads of the splat's (`heatEntries`); an 'auto' layout holds only those. */
export const WORLD_BIN_BINDINGS: Record<WorldBinKind, ReadonlySet<number>> = {
  bin: new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 15]),
  stamp: new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 15, 16]),
  lines: new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 14, 15, 16]),
};

export class GpuWorldHeat {
  /**
   * Every pipeline, compiled off the frame (`create*PipelineAsync`): a ray-march compiled on the frame that first
   * drew the cloud held that frame for seconds on a D3D backend. `prepare` starts them; until all a frame needs
   * are there, the engine keeps drawing the sprites.
   */
  private pipes = new Map<string, GPUComputePipeline | GPURenderPipeline>();
  private making = new Set<string>();
  /** A pipeline that failed to compile: world heat stays off on this device. */
  failed = false;
  private fieldSampler: GPUSampler;

  private gridKey = '';
  private channels = 0;
  sums: GPUBuffer | null = null;
  private acrossBuf: GPUBuffer | null = null;
  /** The field shown, and the one a fold is writing: swapped when a fold is done, so a half-folded field is never shown. */
  /**
   * The field shown, with the grid it was folded on: kept while a grid of new settings (a radius dragged, a new
   * level) is built, so the picture never goes blank between the two.
   */
  private front: { tex: GPUTexture; view: GPUTextureView; grid: WorldGrid; edges: GPUBuffer; look: WorldLook } | null = null;
  /** The look the field shown was folded for (`withWorldLook`), null before there is one. */
  get frontLook(): WorldLook | null {
    return this.front?.look ?? null;
  }
  /** The layers' edges (relative to the bottom) of the grid being built. */
  private buildEdges: GPUBuffer | null = null;
  private back: GPUTexture | null = null;
  private backView: GPUTextureView | null = null;
  /** The fold under way: its phase and the next layer, spread over frames by `FOLD_TAPS_PER_FRAME`. */
  private fold: { phase: 'across' | 'up'; next: number; d: WorldHeatDraw; look: WorldLook } | null = null;
  /** Folds finished: a new field is shown each time it goes up. */
  swaps = 0;
  private taps: GPUBuffer | null = null;
  readonly params: GPUBuffer;
  private foldParams: GPUBuffer;
  private viewParams: GPUBuffer;
  /** Bumped each time the buffers are made again: cached bind groups hold the old ones. */
  generation = 0;
  /** A field is shown. */
  get published(): boolean {
    return this.front !== null;
  }

  // The cloud's targets, at the heat target's size.
  private cloud: GPUTexture | null = null;
  private cloudView: GPUTextureView | null = null;
  meter: GPUTexture | null = null;
  private targetW = 0;
  private targetH = 0;
  /** The cloud was drawn this frame or is kept from one: the composite lays it over the picture. */
  cloudShown = false;
  /** How far the cloud has faded in over the sprites, 0..1. */
  cloudFade = 1;
  private blitParams: GPUBuffer;
  /** Bars (worldBars.ts): drawn into a target of their own, laid over the picture as the cloud is. */
  bars: GpuBars | null = null;
  /** The bars were drawn on the last frame that drew: the composite lays their target over the picture. */
  barsShown = false;

  constructor(private readonly device: GPUDevice, private readonly blitSampler: GPUSampler) {
    this.fieldSampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
      addressModeW: 'clamp-to-edge',
    });
    this.params = device.createBuffer({ label: 'world heat params', size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.foldParams = device.createBuffer({ label: 'world heat fold params', size: 512, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.blitParams = device.createBuffer({ label: 'world heat blit', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.viewParams = device.createBuffer({ label: 'world heat view', size: VIEW_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  private make(key: string, build: () => Promise<GPUComputePipeline | GPURenderPipeline>): boolean {
    if (this.pipes.has(key)) return true;
    if (!this.making.has(key) && !this.failed) {
      this.making.add(key);
      build().then(
        (p) => {
          this.making.delete(key);
          this.pipes.set(key, p);
        },
        (err: unknown) => {
          this.making.delete(key);
          this.failed = true;
          console.warn(`world heat: ${key} failed to compile`, err);
        },
      );
    }
    return false;
  }

  private compute(key: string, label: string, code: string, entryPoint: string): boolean {
    return this.make(key, () =>
      this.device.createComputePipelineAsync({ label, layout: 'auto', compute: { module: this.device.createShaderModule({ label, code }), entryPoint } }),
    );
  }

  private render(key: string, label: string, code: string, entryPoint: string, targets: GPUColorTargetState[]): boolean {
    return this.make(key, () => {
      const module = this.device.createShaderModule({ label, code });
      return this.device.createRenderPipelineAsync({
        label,
        layout: 'auto',
        vertex: { module, entryPoint: 'vsFull' },
        fragment: { module, entryPoint, targets },
        primitive: { topology: 'triangle-list' },
      });
    });
  }

  /** Start compiling what a frame of this kind needs; true once all of it is there. */
  prepare(kind: WorldHeatDraw['kind'], bin: WorldBinKind, heatFormat: GPUTextureFormat, canvasFormat: GPUTextureFormat): boolean {
    let ok = this.compute(`bin:${bin}`, `world heat ${bin}`, bin === 'lines' ? worldLineWgsl() : worldPointWgsl(bin === 'stamp'), 'csWorld');
    ok = this.compute('across', 'world heat across', WORLD_FOLD_WGSL, 'csAcross') && ok;
    ok = this.compute('up', 'world heat up', WORLD_FOLD_WGSL, 'csUp') && ok;
    if (kind === 'bars') {
      ok = (this.bars ??= new GpuBars(this.device)).prepare(GPU_DEPTH_FORMAT, GPU_DEPTH_TEST) && ok;
      if (this.bars.failed) this.failed = true;
      ok = this.blitPipe(canvasFormat) && ok;
    } else if (kind === 'surface') {
      ok =
        this.render(`paint:${heatFormat}`, `world heat paint ${heatFormat}`, WORLD_PAINT_WGSL, 'fsPaint', [
          {
            format: heatFormat,
            blend: {
              color: { srcFactor: 'constant', dstFactor: 'one-minus-constant', operation: 'add' },
              alpha: { srcFactor: 'constant', dstFactor: 'one-minus-constant', operation: 'add' },
            },
          },
        ]) && ok;
    } else {
      ok = this.render('march', 'world heat cloud', WORLD_MARCH_WGSL, 'fsMarch', [{ format: 'rgba16float' }, { format: 'r32float' }]) && ok;
      ok = this.blitPipe(canvasFormat) && ok;
    }
    return ok;
  }

  /** The cloud's (or the bars') target over the picture. */
  private blitPipe(canvasFormat: GPUTextureFormat): boolean {
    return this.render(`blit:${canvasFormat}`, `world heat blit ${canvasFormat}`, WORLD_BLIT_WGSL, 'fsBlit', [
      {
        format: canvasFormat,
        blend: {
          color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        },
      },
    ]);
  }

  binPipeline(kind: WorldBinKind): GPUComputePipeline {
    return this.pipes.get(`bin:${kind}`) as GPUComputePipeline;
  }

  /** The grid's buffers for this draw, made again when its size or channels change. False when they cannot be. */
  ensure(d: WorldHeatDraw): boolean {
    if (this.gridKey === d.gridKey && this.channels === d.channels && this.sums) return true;
    this.releaseBuild();
    const g = d.grid;
    const cells = gridCells(g);
    const limits = this.device.limits;
    const sumBytes = cells * d.channels * 8;
    if (sumBytes > limits.maxStorageBufferBindingSize || sumBytes > limits.maxBufferSize) return false;
    const dim = limits.maxTextureDimension3D;
    if (g.nx > dim || g.ny > dim || g.nz > dim) return false;
    this.sums = this.device.createBuffer({ label: 'world heat sums', size: sumBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.acrossBuf = this.device.createBuffer({ label: 'world heat across', size: cells * d.channels * 4, usage: GPUBufferUsage.STORAGE });
    const field = (label: string) =>
      this.device.createTexture({ label, dimension: '3d', size: [g.nx, g.ny, g.nz], format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
    this.makeTexture = () => field('world heat field');
    this.back = this.makeTexture();
    this.backView = this.back.createView();
    this.buildEdges = this.device.createBuffer({ label: 'world heat layers', size: Math.max(16, (g.ny + 1) * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    // Edges relative to the grid's bottom, so the view shaders work in the camera's origin-relative frame.
    const rel = new Float32Array(g.ny + 1);
    for (let i = 0; i <= g.ny; i++) rel[i] = g.yEdges[i] - g.yEdges[0];
    this.device.queue.writeBuffer(this.buildEdges, 0, rel as unknown as BufferSource);
    this.edgesAbs = this.device.createBuffer({ label: 'world heat layers (world)', size: Math.max(16, (g.ny + 1) * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(this.edgesAbs, 0, g.yEdges as unknown as BufferSource);
    this.gridKey = d.gridKey;
    this.channels = d.channels;
    this.uploading = null;
    this.uploadedVersion = 0;
    this.buildBytes = sumBytes + cells * d.channels * 4 + cells * 8;
    this.generation++;
    return true;
  }

  private makeTexture: (() => GPUTexture) | null = null;
  private buildBytes = 0;

  /** Bytes held: the grid being built and the field shown. */
  get bytes(): number {
    const f = this.front ? gridCells(this.front.grid) * 8 : 0;
    return this.buildBytes + f;
  }

  /** The layers' edges in world heights, for the bin pass. */
  edgesAbs: GPUBuffer | null = null;

  /** The bin pass's own bindings, after the splat's. */
  binEntries(): GPUBindGroupEntry[] {
    return [
      { binding: 17, resource: { buffer: this.params } },
      { binding: 18, resource: { buffer: this.sums! } },
      { binding: 19, resource: { buffer: this.edgesAbs! } },
    ];
  }

  /** This frame's grid parameters, and the sums zeroed when asked: before the bin pass. */
  begin(encoder: GPUCommandEncoder, d: WorldHeatDraw, kind: WorldBinKind, rampFlags: number): void {
    const g = d.grid;
    const f = new Float32Array(16);
    const u = new Uint32Array(f.buffer);
    f[0] = g.minX;
    f[1] = g.yEdges[0];
    f[2] = g.minZ;
    f[3] = d.radius;
    f[4] = g.cell;
    f[5] = 1 / g.cell;
    f[6] = g.ny;
    f[7] = WORLD_SCALE;
    u[8] = g.nx;
    u[9] = g.ny;
    u[10] = g.nz;
    u[11] = (kind !== 'bin' ? W_STAMP : 0) | (d.channels > 1 ? W_TEAM : 0) | (g.projectDown ? W_PROJECT : 0) | (kind === 'lines' ? W_LINES : 0) | (d.rate ? W_RATE : 0);
    f[12] = d.kernel.centre;
    f[13] = d.kernel.edge;
    f[14] = Math.max(0.01, d.kernel.falloff);
    f[15] = rampFlags;
    this.device.queue.writeBuffer(this.params, 0, f as unknown as BufferSource);
    if (d.reset) {
      encoder.clearBuffer(this.sums!);
      // A fold of the sums just cleared would publish part of nothing: the next build publishes again.
      this.fold = null;
      this.again = null;
    }
  }

  /** Start folding the sums into a new field: done over the next frames by `step`. */
  publish(d: WorldHeatDraw, look: WorldLook): void {
    // One under way finishes first, then this one starts: restarting it at every publish, a played window that
    // publishes faster than a fold takes would never show a field.
    if (this.fold) {
      this.again = { d, look };
      return;
    }
    const taps = new Float32Array(d.fold.xz.length + d.fold.y.length);
    taps.set(d.fold.xz, 0);
    taps.set(d.fold.y, d.fold.xz.length);
    if (!this.taps || this.taps.size < taps.byteLength) {
      this.taps?.destroy();
      this.taps = this.device.createBuffer({ label: 'world heat taps', size: Math.max(256, taps.byteLength * 2), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.generation++;
    }
    this.device.queue.writeBuffer(this.taps, 0, taps as unknown as BufferSource);
    this.fold = { phase: 'across', next: 0, d, look };
  }

  /** Published while a fold was under way: folded next. */
  private again: { d: WorldHeatDraw; look: WorldLook } | null = null;

  /** Sums laid elsewhere being written (`WorldHeatDraw.upload`), and the version last written whole. */
  private uploading: { sums: Uint32Array; version: number; at: number } | null = null;
  uploadedVersion = 0;

  /**
   * Sums laid elsewhere (the cloud from heat bricks): written into the grid `UPLOAD_BYTES_PER_FRAME` a frame - a
   * few hundred megabytes in one write held a frame - then folded and shown as the rows' are. A new version starts
   * only between folds, so a fold never reads sums half written.
   */
  uploadStep(d: WorldHeatDraw, look: WorldLook): void {
    const u = d.upload;
    if (!u || !this.sums) return;
    if (!this.uploading && u.version !== this.uploadedVersion && !this.fold && u.sums.byteLength === this.sums.size) {
      this.uploading = { sums: u.sums, version: u.version, at: 0 };
    }
    const job = this.uploading;
    if (!job) return;
    const n = Math.min(job.sums.byteLength - job.at, UPLOAD_BYTES_PER_FRAME);
    this.device.queue.writeBuffer(this.sums, job.at, job.sums as unknown as BufferSource, job.at / 4, n / 4);
    job.at += n;
    if (job.at >= job.sums.byteLength) {
      this.uploading = null;
      this.uploadedVersion = job.version;
      this.publish(d, look);
    }
  }

  /** Sums laid elsewhere still being written. */
  get uploadPending(): boolean {
    return this.uploading !== null;
  }

  /** A fold is under way: frames are wanted until it is done. */
  get folding(): boolean {
    return this.fold !== null;
  }

  /**
   * This frame's share of the fold: as many layers as `FOLD_TAPS_PER_FRAME` allows, across then up, the field
   * swapped in when the last layer is up. A grid of tens of millions of cells folded in one frame held that frame
   * for 70 ms; spread out, no frame waits for it.
   */
  step(encoder: GPUCommandEncoder, timestampWrites?: GPUComputePassTimestampWrites): boolean {
    const job = this.fold;
    if (!job || !this.taps) return false;
    const d = job.d;
    const g = d.grid;
    const plane = g.nx * g.nz * d.channels;
    const across = this.pipes.get('across') as GPUComputePipeline;
    const up = this.pipes.get('up') as GPUComputePipeline;
    let budget = FOLD_TAPS_PER_FRAME;
    const pass = encoder.beginComputePass({ label: 'world heat fold', timestampWrites });
    for (let slot = 0; slot < 2 && budget > 0 && this.fold; slot++) {
      const isAcross = job.phase === 'across';
      const perLayer = plane * (isAcross ? (2 * d.fold.T + 1) ** 2 : 2 * d.fold.TY + 1);
      const layers = Math.max(1, Math.min(g.ny - job.next, Math.floor(budget / Math.max(1, perLayer))));
      budget -= layers * perLayer;
      const fp = new Float32Array(8);
      const fu = new Uint32Array(fp.buffer);
      fu[0] = g.nx;
      fu[1] = g.ny;
      fu[2] = g.nz;
      fu[3] = d.channels;
      fp[4] = d.fold.T;
      fp[5] = d.fold.TY;
      fp[6] = 1 / WORLD_SCALE;
      fp[7] = job.next;
      this.device.queue.writeBuffer(this.foldParams, slot * 256, fp as unknown as BufferSource);
      const params = { buffer: this.foldParams, offset: slot * 256, size: 32 };
      const pipeline = isAcross ? across : up;
      pass.setPipeline(pipeline);
      pass.setBindGroup(
        0,
        this.device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: isAcross
            ? [
                { binding: 0, resource: params },
                { binding: 1, resource: { buffer: this.sums! } },
                { binding: 2, resource: { buffer: this.acrossBuf! } },
                { binding: 3, resource: { buffer: this.taps } },
              ]
            : [
                { binding: 0, resource: params },
                { binding: 3, resource: { buffer: this.taps } },
                { binding: 4, resource: this.backView! },
                { binding: 5, resource: { buffer: this.acrossBuf! } },
              ],
        }),
      );
      pass.dispatchWorkgroups(Math.ceil(g.nx / 8), Math.ceil(g.nz / 8), layers);
      job.next += layers;
      if (job.next >= g.ny) {
        if (isAcross) {
          job.phase = 'up';
          job.next = 0;
        } else {
          // Done: the folded field is shown from now on.
          const old = this.front;
          this.front = { tex: this.back!, view: this.backView!, grid: g, edges: this.buildEdges!, look: job.look };
          // The old field becomes the next one folded into, where it is of this grid; else it goes.
          if (old && old.grid === g && old.edges === this.buildEdges) {
            this.back = old.tex;
            this.backView = old.view;
          } else {
            if (old) {
              old.tex.destroy();
              if (old.edges !== this.buildEdges) old.edges.destroy();
            }
            this.back = this.makeTexture!();
            this.backView = this.back.createView();
          }
          this.swaps++;
          this.fold = null;
          const again = this.again;
          this.again = null;
          if (again) this.publish(again.d, again.look);
        }
      }
    }
    pass.end();
    return true;
  }

  private writeView(params: FrameParams, d: WorldHeatDraw, heatW: number, heatH: number, sceneW: number): void {
    // The grid of the field shown, which may not be the one being built.
    const g = this.front!.grid;
    const o = params.origin;
    const v = new Float32Array(VIEW_BYTES / 4);
    if (!invert4(params.viewProjRel, v)) v.fill(0, 0, 16);
    v[16] = g.minX - o[0];
    v[17] = g.yEdges[0] - o[1];
    v[18] = g.minZ - o[2];
    v[19] = g.uniformY ? 1 : 0;
    v[20] = g.nx * g.cell;
    v[21] = g.yEdges[g.ny] - g.yEdges[0];
    v[22] = g.nz * g.cell;
    v[23] = g.ny;
    v[24] = heatW;
    v[25] = heatH;
    v[26] = sceneW / Math.max(1, heatW);
    v[27] = Math.min(g.cell, (g.yEdges[g.ny] - g.yEdges[0]) / g.ny);
    const h = params.heat;
    v[28] = 1 / Math.max(1e-9, params.heatGain);
    v[29] = h.saturation;
    v[30] = params.mode === 'heat-difference' || h.signed ? 1 : 0;
    v[31] = h.response;
    v[32] = h.floor;
    v[33] = h.teamColors ? 1 : 0;
    v[34] = h.teamBoost;
    v[35] = d.volume.opacity;
    const band = d.volume.band;
    v[36] = band ? band[0] - o[1] : 1;
    v[37] = band ? band[1] - o[1] : 0;
    v[39] = MARCH_STEPS;
    v[42] = params.heat.groundY - o[1];
    v[43] = params.level ? 0 : 1;
    v[44] = cloudDepth(d.radius);
    cutFrom(hardCut(params.cut?.data), o, v, 48);
    this.device.queue.writeBuffer(this.viewParams, 0, v as unknown as BufferSource);
  }

  private viewGroup(pipeline: GPURenderPipeline, depthView: GPUTextureView, extra: GPUBindGroupEntry[] = []): GPUBindGroup {
    return this.device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.viewParams } },
        { binding: 1, resource: depthView },
        { binding: 2, resource: this.front!.view },
        { binding: 3, resource: this.fieldSampler },
        { binding: 4, resource: { buffer: this.front!.edges } },
        ...extra,
      ],
    });
  }

  /** The field at every visible surface, into the heat target (cleared first). */
  paint(encoder: GPUCommandEncoder, params: FrameParams, d: WorldHeatDraw, target: GPUTextureView, format: GPUTextureFormat, depthView: GPUTextureView, heatW: number, heatH: number, sceneW: number, timestampWrites?: GPURenderPassTimestampWrites, over = false, fade = 1): void {
    // Over the sprites while it fades in: the target keeps them and the paint is mixed in by the fade.
    const pass = encoder.beginRenderPass({
      label: 'world heat paint',
      timestampWrites,
      colorAttachments: [{ view: target, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: over ? 'load' : 'clear', storeOp: 'store' }],
    });
    pass.setBlendConstant([fade, fade, fade, fade]);
    if (this.front) {
      this.writeView(params, d, heatW, heatH, sceneW);
      const p = this.pipes.get(`paint:${format}`) as GPURenderPipeline;
      pass.setPipeline(p);
      pass.setBindGroup(0, this.viewGroup(p, depthView));
      pass.draw(3);
    }
    pass.end();
  }

  /** The cloud, at the heat target's size, and the densest value on each ray for the exposure meter. */
  march(encoder: GPUCommandEncoder, params: FrameParams, d: WorldHeatDraw, depthView: GPUTextureView, lut: GPUTextureView, lutSampler: GPUSampler, heatW: number, heatH: number, sceneW: number, timestampWrites?: GPURenderPassTimestampWrites): void {
    if (!this.cloud || this.targetW !== heatW || this.targetH !== heatH) {
      this.cloud?.destroy();
      this.meter?.destroy();
      this.cloud = this.device.createTexture({ label: 'world heat cloud', size: [heatW, heatH], format: 'rgba16float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
      this.meter = this.device.createTexture({ label: 'world heat meter', size: [heatW, heatH], format: 'r32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      this.cloudView = this.cloud.createView();
      this.targetW = heatW;
      this.targetH = heatH;
    }
    const pass = encoder.beginRenderPass({
      label: 'world heat cloud',
      timestampWrites,
      colorAttachments: [
        { view: this.cloudView!, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
        { view: this.meter!.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
      ],
    });
    if (this.front) {
      this.writeView(params, d, heatW, heatH, sceneW);
      const p = this.pipes.get('march') as GPURenderPipeline;
      pass.setPipeline(p);
      pass.setBindGroup(
        0,
        this.viewGroup(p, depthView, [
          { binding: 5, resource: lut },
          { binding: 6, resource: lutSampler },
        ]),
      );
      pass.draw(3);
    }
    pass.end();
    this.cloudShown = true;
    this.barsShown = false;
  }

  /**
   * The bars of the field shown (worldBars.ts) into their own target, laid over the picture in the composite as
   * the cloud is.
   */
  drawBars(encoder: GPUCommandEncoder, params: FrameParams, d: WorldHeatDraw, sceneDepth: GPUTextureView, lut: GPUTextureView, lutSampler: GPUSampler, width: number, height: number): void {
    const f = this.front;
    if (!f || !this.bars) {
      this.barsShown = false;
      return;
    }
    this.bars.render(encoder, params, d, { view: f.view, grid: f.grid, edges: f.edges, id: this.swaps }, sceneDepth, GPU_DEPTH_FORMAT, lut, lutSampler, width, height);
    this.barsShown = true;
    this.cloudShown = true;
  }

  /** What the exposure meters in place of the heat target: the cloud's densest value a ray, or every bar's. */
  get meterTexture(): GPUTexture | null {
    if (!this.cloudShown) return null;
    return this.barsShown ? (this.bars?.meter ?? null) : this.meter;
  }

  /** The meter holds the bars, one a texel: their tallest counts (`peaksOf`). */
  get meterIsBars(): boolean {
    return this.cloudShown && this.barsShown;
  }

  private noHalo: GPUTexture | null = null;

  /** The cloud over the picture, in the composite pass. */
  drawCloud(pass: GPURenderPassEncoder, format: GPUTextureFormat): void {
    const view = this.barsShown ? (this.bars?.colourView ?? null) : this.cloudView;
    if (!this.cloudShown || !view) return;
    const p = this.pipes.get(`blit:${format}`) as GPURenderPipeline | undefined;
    if (!p) return;
    // The bars' halo round what glows; the cloud has none (a texel of nothing bound in its place).
    const halo = this.barsShown ? (this.bars?.halo ?? null) : null;
    this.noHalo ??= this.device.createTexture({ label: 'no halo', size: [1, 1], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING });
    this.device.queue.writeBuffer(
      this.blitParams,
      0,
      Float32Array.of(this.cloudFade, halo ? halo.strength : 0, halo ? 1 / halo.w : 0, halo ? 1 / halo.h : 0) as unknown as BufferSource,
    );
    pass.setPipeline(p);
    pass.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: p.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: view },
          { binding: 1, resource: this.blitSampler },
          { binding: 2, resource: { buffer: this.blitParams } },
          { binding: 3, resource: halo ? halo.view : this.noHalo.createView() },
        ],
      }),
    );
    pass.draw(3);
  }

  /** Free what builds a grid; the field shown stays. */
  private releaseBuild(): void {
    this.sums?.destroy();
    this.acrossBuf?.destroy();
    this.back?.destroy();
    this.edgesAbs?.destroy();
    if (this.buildEdges && this.buildEdges !== this.front?.edges) this.buildEdges.destroy();
    this.sums = null;
    this.acrossBuf = null;
    this.back = null;
    this.backView = null;
    this.edgesAbs = null;
    this.buildEdges = null;
    this.fold = null;
    this.again = null;
    this.gridKey = '';
    this.channels = 0;
    this.buildBytes = 0;
    this.generation++;
  }

  /** Free the grid and the field shown (the targets stay until `destroy`). */
  release(): void {
    this.releaseBuild();
    if (this.front) {
      this.front.tex.destroy();
      this.front.edges.destroy();
      this.front = null;
    }
  }

  destroy(): void {
    this.release();
    this.bars?.destroy();
    this.bars = null;
    this.noHalo?.destroy();
    this.taps?.destroy();
    this.cloud?.destroy();
    this.meter?.destroy();
    this.params.destroy();
    this.foldParams.destroy();
    this.viewParams.destroy();
    this.blitParams.destroy();
  }
}

export { FLAG_GROUND_PROJECTED };
