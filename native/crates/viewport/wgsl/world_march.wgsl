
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
fn oklabToSrgb(L : f32, a : f32, b : f32) -> vec3<f32> {
  let l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  let m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  let s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  let l = l_ * l_ * l_;
  let m = m_ * m_ * m_;
  let s = s_ * s_ * s_;
  let lin = clamp(vec3<f32>(
     4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ), vec3<f32>(0.0), vec3<f32>(1.0));
  // Per-channel clamp rather than a gamut-preserving projection. It shifts the
  // hue of a boosted mixture that leaves sRGB, which is a real inaccuracy, but the
  // alternative costs a search per pixel and the boost is a legibility control
  // being dragged by hand — it is looked at, not measured.
  return select(
    1.055 * pow(lin, vec3<f32>(1.0 / 2.4)) - 0.055,
    lin * 12.92,
    lin <= vec3<f32>(0.0031308),
  );
}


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
