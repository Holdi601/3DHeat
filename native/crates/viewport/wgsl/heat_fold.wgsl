

struct BinParams {
  // grid width, height, apron, flags (1 radius channel, 2 |w| channel, 4 team)
  grid  : vec4<u32>,
  // words a channel plane, channel of the radius, of |w|, first team channel
  // (the offset sums, x and y, are always channels 1 and 2)
  chan  : vec4<u32>,
  // weight scale, radius scale, the radius when it is uniform, the pass weight
  scale : vec4<f32>,
  // tiles across, tiles down, target width, target height
  tiles : vec4<u32>,
  // word of the count plane, word of the first slot, slots a cell, words a slot
  sparse : vec4<u32>,
  // the kernel: centre intensity, edge intensity, falloff, ramp flags
  kern  : vec4<f32>,
  // rows across a depth edge (the edge class): word of their first channel plane, word of
  // their depth plane, 1 when binned so; spare
  edge  : vec4<u32>,
  // the occlusion, as the splat's uniforms have it: depthCfg.x, occlusionCfg.x, .y, .z
  occ   : vec4<f32>,
  // occlusionCfg.w (cut behind the ground), depthCfg.w (scene texels a heat texel), spare
  occ2  : vec4<f32>,
};

@group(0) @binding(0) var<uniform> bp : BinParams;
@group(0) @binding(1) var sums : texture_2d<f32>;
@group(0) @binding(2) var radii : texture_2d<f32>;
@group(0) @binding(3) var<storage, read> reach : array<u32>;
@group(0) @binding(4) var<storage, read> lut : array<f32>;
@group(0) @binding(7) var<storage, read> bins : array<u32>;
@group(0) @binding(8) var curveTex : texture_2d<f32>;
@group(0) @binding(9) var curveSamp : sampler;
@group(0) @binding(10) var edgeSums : texture_2d<f32>;
@group(0) @binding(11) var edgeRadii : texture_2d<f32>;
@group(0) @binding(12) var sceneDepth : texture_depth_2d;
@group(0) @binding(13) var structDepth : texture_depth_2d;
@group(0) @binding(14) var depthLayer0 : texture_depth_2d;
@group(0) @binding(15) var depthLayer1 : texture_depth_2d;
@group(0) @binding(16) var depthLayer2 : texture_depth_2d;

// This texel's depths, for the rows across a depth edge (binVisible at one texel).
var<private> dScene : f32;
var<private> dStruct : f32;
var<private> dLayer : vec3<f32>;

// What survives at this texel of a row at depth z: 0 cut, else the dimming (the splat's fsHeat).
fn texelVisible(z : f32) -> f32 {
  if (bp.occ2.x > 0.5 && z < dScene && !(z < dStruct)) { return 0.0; }
  if (bp.occ.x > 0.0 && z < dScene) {
    var walls = 1.0;
    let layers = bp.occ.w;
    if (layers > 0.5 && z < dLayer.x) { walls += 1.0; }
    if (layers > 1.5 && z < dLayer.y) { walls += 1.0; }
    if (layers > 2.5 && z < dLayer.z) { walls += 1.0; }
    var gain = 1.0 - bp.occ.x;
    if (walls > 1.5) { gain = gain * pow(bp.occ.y, walls - 1.0); }
    return max(gain, bp.occ.z);
  }
  return 1.0;
}

// The splat's ramp (fsHeat), for the rows a sparse cell keeps.
fn kernel(d : f32) -> f32 {
  if (d > 1.0) { return 0.0; }
  let flags = u32(bp.kern.w);
  var t : f32;
  if ((flags & 64u) != 0u) {
    t = textureSampleLevel(curveTex, curveSamp, vec2<f32>(mix(0.001953125, 0.998046875, d), 0.5), 0.0).r;
  } else {
    t = pow(1.0 - d, bp.kern.z);
    if ((flags & 32u) != 0u) { t = smoothstep(0.0, 1.0, t); }
  }
  return mix(bp.kern.y, bp.kern.x, t);
}

@vertex
fn vsFold(@builtin(vertex_index) vid : u32) -> @builtin(position) vec4<f32> {
  let p = vec2<f32>(f32((vid & 1u) << 1u), f32(vid & 2u));
  return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fsFold(@builtin(position) pos : vec4<f32>) -> @location(0) vec4<f32> {
  let apron = i32(bp.grid.z);
  let g = vec2<i32>(pos.xy) + vec2<i32>(apron);
  let reachHere = i32(reach[u32(g.y / 16) * bp.tiles.x + u32(g.x / 16)]);
  if (reachHere == 0) { discard; }
  if (bp.edge.z != 0u) {
    let dsz = vec2<i32>(textureDimensions(sceneDepth));
    let dc = clamp(vec2<i32>(pos.xy * bp.occ2.y), vec2<i32>(0), dsz - vec2<i32>(1));
    dScene = textureLoad(sceneDepth, dc, 0);
    dStruct = textureLoad(structDepth, dc, 0);
    dLayer = vec3<f32>(textureLoad(depthLayer0, dc, 0), textureLoad(depthLayer1, dc, 0), textureLoad(depthLayer2, dc, 0));
  }
  var acc = vec4<f32>(0.0);
  // By blocks of 4 x 4 cells: a block whose cells reach no farther than it lies
  // from this texel is skipped unread, and in the others only the cells within their reach
  // are read. A row near the camera makes the tile's reach wide; the cells round it mostly
  // reach a few texels, and gathering all of them cost the fold the square of that reach.
  let nt = bp.tiles.x * bp.tiles.y;
  let bw = i32(bp.tiles.x * 4u);
  let lo = (g - vec2<i32>(reachHere)) / 4;
  let hi = (g + vec2<i32>(reachHere)) / 4;
  for (var by = lo.y; by <= hi.y; by++) {
    let y0 = by * 4;
    let ry = max(0, max(y0 - g.y, g.y - (y0 + 3)));
    for (var bx = lo.x; bx <= hi.x; bx++) {
      let x0 = bx * 4;
      let rx = max(0, max(x0 - g.x, g.x - (x0 + 3)));
      let lim = min(i32(reach[nt + u32(by * bw + bx)]), reachHere);
      if (lim < max(rx, ry)) { continue; }
      let cLo = max(vec2<i32>(x0, y0), g - vec2<i32>(lim));
      let cHi = min(vec2<i32>(x0, y0) + vec2<i32>(3), g + vec2<i32>(lim));
      for (var cy = cLo.y; cy <= cHi.y; cy++) {
        for (var cx = cLo.x; cx <= cHi.x; cx++) {
          let dx = cx - g.x;
          let dy = cy - g.y;
          let c = vec2<i32>(cx, cy);
          let rad = textureLoad(radii, c, 0);
          let r = rad.r;
          if (r == 0.0 && rad.w == 0.0) { continue; }
          if (r < 0.0) {
            let n = u32(-r);
            for (var k = 0u; k < n; k++) {
              let at = bp.sparse.y + ((u32(c.y) * bp.grid.x + u32(c.x)) * bp.sparse.z + k) * bp.sparse.w;
              let pq = bins[at];
              let f = (vec2<f32>(f32(pq & 0xffu), f32((pq >> 8u) & 0xffu)) + vec2<f32>(0.5)) / 256.0;
              let wr = unpack2x16float(bins[at + 1u]);
              // The texel is -(dx, dy) from the cell: the cell is what is gathered.
              let d = length(vec2<f32>(f32(-dx), f32(-dy)) + vec2<f32>(0.5) - f) / max(wr.y, 1e-6);
              if (d > 1.0) { continue; }
              let v = kernel(d) * wr.x;
              var ab = vec2<f32>(0.0);
              if ((bp.grid.w & 4u) != 0u) { ab = unpack2x16float(bins[at + 2u]); }
              var seen = 1.0;
              if (bp.edge.z != 0u) {
                let z = bins[at + bp.sparse.w - 1u];
                if (z != 0u) { seen = texelVisible(bitcast<f32>(z)); }
              }
              acc += v * seen * vec4<f32>(1.0, ab.x, ab.y, f32(pq >> 16u) / 65535.0);
            }
            continue;
          }
          if (r > 0.0) { acc += cellHeat(dx, dy, r, rad, textureLoad(sums, c, 0)); }
          if (rad.w != 0.0) {
            let er = textureLoad(edgeRadii, c, 0);
            acc += cellHeat(dx, dy, er.x, er, textureLoad(edgeSums, c, 0)) * texelVisible(er.w);
          }
        }
      }
    }
  }
  acc = acc * bp.scale.w;
  if ((bp.grid.w & 4u) != 0u) { return acc; }
  return vec4<f32>(acc.x, 0.0, 0.0, acc.x * 0.7);
}

// A dense cell's heat at the texel -(dx, dy) from it: its rows' sums through the averaged
// kernel of their mean radius r, and their first moment (m.yz).
fn cellHeat(dx : i32, dy : i32, r : f32, m : vec4<f32>, sum : vec4<f32>) -> vec4<f32> {
      let ax = abs(dx);
      let ay = abs(dy);
      let s = i32(floor(r + 0.5));
      if (ax > s || ay > s) { return vec4<f32>(0.0); }
      let f = min(r / 0.125, 256.999);
      let l0 = u32(f);
      let at = u32(ay * 33 + ax);
      let ta = u32(ax * 33 + ay);
      let L0 = l0 * 1089u;
      let L1 = L0 + 1089u;
      let J = 280962u;
      let k = mix(lut[L0 + at], lut[L1 + at], fract(f));
      // The first moment: exact where the rows thin out across the cell
      // linearly, which is most of what is left between the cell's mean
      // kernel and the splat of its rows. The texel is at -(dx, dy).
      let jx = mix(lut[J + L0 + at], lut[J + L1 + at], fract(f)) * select(-1.0, 1.0, dx <= 0);
      let jy = mix(lut[J + L0 + ta], lut[J + L1 + ta], fract(f)) * select(-1.0, 1.0, dy <= 0);
      let tilt = 12.0 * (m.y * jx + m.z * jy);
      return k * sum + tilt * select(vec4<f32>(1.0, 0.0, 0.0, 0.0), sum / sum.x, sum.x != 0.0 && (bp.grid.w & 4u) != 0u);
}

// Indirect draws for the listed rows, one a plan entry.
@group(0) @binding(5) var<storage, read> counts : array<u32>;
@group(0) @binding(6) var<storage, read_write> args : array<u32>;

@compute @workgroup_size(256)
fn csArgs(@builtin(local_invocation_index) i : u32) {
  let n = min(counts[i], counts[256u + i]);
  args[i * 4u] = n * 3u;
  args[i * 4u + 1u] = 1u;
  args[i * 4u + 2u] = 0u;
  args[i * 4u + 3u] = 0u;
}
