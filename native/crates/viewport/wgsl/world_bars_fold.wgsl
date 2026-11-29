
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
  // bars across x, bars across z, 1 when every bar stands on the ground height, 0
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

@compute @workgroup_size(8, 8, 1)
fn csBars(@builtin(global_invocation_id) g : vec3<u32>) {
  if (g.x >= bp.bars.x || g.y >= bp.bars.y) { return; }
  let k = bp.dims.w;
  let x0 = g.x * k;
  let z0 = g.y * k;
  let x1 = min(x0 + k, bp.dims.x);
  let z1 = min(z0 + k, bp.dims.z);
  var sum = vec4<f32>(0.0);
  var n = 0.0;
  var best = -1.0;
  var bx = x0;
  var bz = z0;
  var bj = 0u;
  // Every cell under the bar, the hottest layer of each: a row counts once, not once a layer the fold spread it to.
  for (var z = z0; z < z1; z++) {
    for (var x = x0; x < x1; x++) {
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
