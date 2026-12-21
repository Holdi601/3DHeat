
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
