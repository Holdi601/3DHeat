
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

fn cutAway(p : vec3<f32>) -> bool {
  if (any(p < u.cutLo.xyz) || any(p > u.cutHi.xyz)) { return true; }
  if (u.cutHi.w < 0.5) { return false; }
  let s = dot(p.xz, u.cutSlab.xy);
  return s < u.cutSlab.z || s > u.cutSlab.w;
}

// What is left of the heat at a place of a tile. Tiles without heights lie flat, wherever their rows were: never cut by height.
fn cutLeft(world: vec3<f32>, lifted: bool) -> f32 {
  let y = select(clamp(0.0, u.cutLo.y, u.cutHi.y), world.y, lifted);
  return select(1.0, u.cutLo.w, cutAway(vec3<f32>(world.x, y, world.z)));
}
@group(0) @binding(1) var<storage, read> inst: array<Inst>;
@group(0) @binding(2) var tiles: texture_2d_array<f32>;
// The ramp's curve as the rows' splat reads it (centre at 0, rim at the end), linear between entries.
@group(0) @binding(3) var<storage, read> curve: array<f32, 256>;
// Each tile layer's cell heights (64 x 64 means, the data's vertical units).
@group(0) @binding(4) var heights: texture_2d_array<f32>;
fn heightAt(uv: vec2<f32>, layer: i32) -> f32 {
  let p = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)) * 64.0 - 0.5;
  let b = floor(p);
  let f = p - b;
  let q = vec2<i32>(b);
  let h = vec2<i32>(63);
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
  let p = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)) * 64.0 - 0.5;
  let b = floor(p);
  let f = p - b;
  let q = vec2<i32>(b);
  let h = vec2<i32>(63);
  let a00 = textureLoad(heights, clamp(q, vec2<i32>(0), h), layer, 0).r;
  let a10 = textureLoad(heights, clamp(q + vec2<i32>(1, 0), vec2<i32>(0), h), layer, 0).r;
  let a01 = textureLoad(heights, clamp(q + vec2<i32>(0, 1), vec2<i32>(0), h), layer, 0).r;
  let a11 = textureLoad(heights, clamp(q + vec2<i32>(1, 1), vec2<i32>(0), h), layer, 0).r;
  // Per height cell, then per texel (4 texels a height cell).
  return vec2<f32>(mix(a10 - a00, a11 - a01, f.y), mix(a01 - a00, a11 - a10, f.x)) / 4.0;
}
// The camera's forward, either projection: clip z grows along it.
fn forward() -> vec3<f32> {
  return normalize(vec3<f32>(u.viewProj[0][2], u.viewProj[1][2], u.viewProj[2][2]));
}
// How far a camera-facing sprite reaches along the ground over its radius, per world axis (x, z): 1 seen from
// straight above, further along the view the flatter the ground is seen (at most 4).
fn stretch() -> vec2<f32> {
  let d = forward();
  let dy2 = max(d.y * d.y, 0.0625);
  return min(sqrt(vec2<f32>(1.0 + d.x * d.x / dy2, 1.0 + d.z * d.z / dy2)), vec2<f32>(4.0));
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
  let a = min(t.uv.xy, t.uv.zw) * 256.0;
  let b = max(t.uv.xy, t.uv.zw) * 256.0;
  o.span = vec4<i32>(vec2<i32>(round(a)), vec2<i32>(round(b)));
  o.cell = t.cell;
  o.hole = t.hole;
  o.world = vec3<f32>(w.x, y, w.y);
  o.wpt = (t.rect.zw - t.rect.xy) / ((t.uv.zw - t.uv.xy) * 256.0);
  o.lift = vec2<f32>(t.lift.x, t.lift.y);
  return o;
}
fn cell(p: vec2<i32>, layer: i32, hole: vec4<f32>) -> vec4<f32> {
  let v = textureLoad(tiles, clamp(p, vec2<i32>(0), vec2<i32>(255)), layer, 0);
  let c = vec2<f32>(p) + 0.5;
  let w = select(1.0, u.holeW, all(c >= hole.xy) && all(c < hole.zw));
  if (FOUR) { return v * w; }
  return vec4<f32>(v.r * w, 0.0, 0.0, 0.0);
}
fn ramp(d: f32) -> f32 {
  var t: f32;
  if (u.useCurve > 0.5) {
    let f = clamp(d, 0.0, 1.0) * 255.0;
    let i = u32(floor(f));
    t = mix(curve[i], curve[min(i + 1u, 255u)], f - floor(f));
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
  let p = i.uv * 256.0;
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
  let rEff = max(rW, 1.25 * i.cell);
  let kept = select(rW, u.radius, u.keepMass > 0.5) / rEff;
  // A cell's distance across the view: its offset (on the ground, and up the heights' slope where the tiles
  // lie on them) less the part along the view (seen from above, none).
  let fw = forward();
  var rise = vec2<f32>(0.0);
  if (i.lift.x > 0.5) { rise = slopeAt(i.uv, i.layer) * i.lift.y / i.wpt; }
  let n = min(vec2<i32>(ceil(rEff * stretch() / max(abs(i.wpt), vec2<f32>(1e-20)))), vec2<i32>(12));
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
