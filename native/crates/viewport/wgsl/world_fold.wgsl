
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
