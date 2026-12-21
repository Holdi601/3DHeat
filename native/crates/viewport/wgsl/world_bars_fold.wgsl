
// A bar: the field's channels over its footprint, the height it stands at (relative to the grid's bottom), its cell
// (bars across x times z, plus x).
struct Bar {
  v : vec4<f32>,
  base : f32,
  cell : u32,
  pad0 : u32,
  pad1 : u32,
};

struct BarsFold {
  // field cells across x, layers, cells across z, field cells a bar's side covers
  dims : vec4<u32>,
  // bars across x, bars across z, 1 when every bar stands on the ground height, 1 for hexagons
  bars : vec4<u32>,
  // the ground's height (relative to the grid's bottom), the most a bar sinks to its floor, 1 when a cell's layers
  // are added (rows counted in their own cell) rather than its hottest taken (stamped shapes reach several), 0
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
      var all = vec4<f32>(0.0);
      for (var j = 0u; j < bp.dims.y; j++) {
        let f = textureLoad(field, vec3<i32>(i32(x), i32(j), i32(z)), 0);
        all += f;
        if (abs(f.r) > m) { m = abs(f.r); mj = j; mv = f; }
      }
      sum += select(mv, all, bp.ys.z > 0.5);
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
  // Past the list's room (BARS_LISTED) a bar is not kept; the draw skips instances past it.
  if (i < arrayLength(&bars)) { bars[i] = Bar(v, base, g.x + g.y * bp.bars.x, 0u, 0u); }
}
