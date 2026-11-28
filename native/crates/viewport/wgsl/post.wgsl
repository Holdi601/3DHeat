
struct FsOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv : vec2<f32>,
};
@vertex
fn vsPost(@builtin(vertex_index) vid : u32) -> FsOut {
  var out : FsOut;
  let p = vec2<f32>(f32((vid & 1u) << 1u), f32(vid & 2u));
  out.uv = vec2<f32>(p.x, 1.0 - p.y);
  out.pos = vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
  return out;
}
struct PostUniforms { p : array<vec4<f32>, 11>, };
@group(0) @binding(0) var<uniform> u : PostUniforms;
@group(0) @binding(1) var srcTex : texture_2d<f32>;
@group(0) @binding(2) var depthTex : texture_depth_2d;
@group(0) @binding(3) var glowTex : texture_2d<f32>;
@group(0) @binding(4) var samp : sampler;

fn depthBehind(a : f32, b : f32) -> bool { return a < b; }
fn depthSky(d : f32) -> bool { return d <= 0.0; }
fn depthToDistance(d : f32, n : f32, f : f32, persp : bool) -> f32 {
  if (persp) { return (n * f) / max(1e-30, n + d * (f - n)); }
  return f - d * (f - n);
}
fn towardCamera(d : f32, bias : f32) -> f32 { return d + max(bias, d * 5e-7); }
fn depthError(z : f32, n : f32) -> f32 { return abs(z) * 1e-6; }

fn viewDistance(d : f32) -> f32 {
  return depthToDistance(d, u.p[4].z, u.p[4].w, u.p[3].w > 0.5);
}
fn depthAt(uv : vec2<f32>) -> f32 {
  let size = vec2<i32>(textureDimensions(depthTex));
  let px = clamp(vec2<i32>(uv * vec2<f32>(size)), vec2<i32>(0), size - vec2<i32>(1));
  return textureLoad(depthTex, px, 0);
}
fn invDist(uv : vec2<f32>) -> f32 {
  let d = depthAt(uv);
  if (depthSky(d)) { return 0.0; }
  return 1.0 / max(1e-6, viewDistance(d));
}
fn edgeAt(uv : vec2<f32>, t : vec2<f32>) -> f32 {
  let w0 = invDist(uv);
  let wl = invDist(uv - vec2<f32>(t.x, 0.0));
  let wr = invDist(uv + vec2<f32>(t.x, 0.0));
  let wd = invDist(uv - vec2<f32>(0.0, t.y));
  let wu = invDist(uv + vec2<f32>(0.0, t.y));
  let m = max(max(max(w0, wl), max(wr, wd)), wu);
  let e = (abs(wl + wr - 2.0 * w0) + abs(wd + wu - 2.0 * w0)) / max(m, 1e-9);
  return smoothstep(0.08, 0.35, e);
}

@fragment
fn fsDown(in : FsOut) -> @location(0) vec4<f32> {
  let t = u.p[4].xy;
  let s = t * u.p[10].x * 0.5;
  let c = 0.25 * (textureSample(srcTex, samp, in.uv + vec2<f32>(-s.x, -s.y)).rgb + textureSample(srcTex, samp, in.uv + vec2<f32>(s.x, -s.y)).rgb
    + textureSample(srcTex, samp, in.uv + vec2<f32>(-s.x, s.y)).rgb + textureSample(srcTex, samp, in.uv + vec2<f32>(s.x, s.y)).rgb);
  let l = max(c.r, max(c.g, c.b));
  var g = c * smoothstep(0.42, 0.95, l);
  g += u.p[7].rgb * edgeAt(in.uv, t * 1.5) * u.p[5].y * 0.7;
  return vec4<f32>(g, 1.0);
}

@fragment
fn fsBlur(in : FsOut) -> @location(0) vec4<f32> {
  let d = u.p[10].xy;
  var c = textureSample(srcTex, samp, in.uv).rgb * 0.227027;
  c += (textureSample(srcTex, samp, in.uv + d * 1.384615).rgb + textureSample(srcTex, samp, in.uv - d * 1.384615).rgb) * 0.316216;
  c += (textureSample(srcTex, samp, in.uv + d * 3.230769).rgb + textureSample(srcTex, samp, in.uv - d * 3.230769).rgb) * 0.070270;
  return vec4<f32>(c, 1.0);
}

fn background(r : vec3<f32>) -> vec3<f32> {
  let y = abs(r.y);
  let c = mix(vec3<f32>(0.020, 0.050, 0.066), vec3<f32>(0.006, 0.011, 0.020), smoothstep(0.0, 0.55, y));
  return c + u.p[7].rgb * exp(-y * 70.0) * 0.12;
}
fn hash(p : vec2<f32>) -> f32 {
  return fract(sin(dot(p, vec2<f32>(12.9898, 78.233))) * 43758.5453);
}
// fwidthFine, not fwidth: fwidth may be the 2x2 quad's coarse derivative on one backend and the
// pixel's own on another (Dawn's D3D12 vs the native viewport's Vulkan), and the lines then differ.
fn gridLine(g : vec2<f32>) -> f32 {
  let fw = max(fwidthFine(g), vec2<f32>(1e-6));
  let d = abs(fract(g - 0.5) - 0.5) / fw;
  let l = 1.0 - min(min(d.x, d.y), 1.0);
  return l * (1.0 - smoothstep(0.12, 0.45, max(fw.x, fw.y)));
}
fn levelLine(h : f32, width : f32) -> f32 {
  let fw = max(fwidthFine(h), 1e-6);
  let l = 1.0 - smoothstep(0.0, width, abs(fract(h - 0.5) - 0.5) / fw);
  return l * (1.0 - smoothstep(0.15, 0.45, fw));
}

@fragment
fn fsFinal(in : FsOut) -> @location(0) vec4<f32> {
  let uv = in.uv;
  let dc = uv - 0.5;
  let t = u.p[4].xy;
  let ca = u.p[6].y * 0.006;
  let o = dc * ca;
  let base = textureSample(srcTex, samp, uv).rgb;
  var col = base;
  if (ca > 0.0) {
    col = vec3<f32>(textureSample(srcTex, samp, uv + o).r, base.g, textureSample(srcTex, samp, uv - o).b);
  }
  let dep = depthAt(uv);
  let sky = depthSky(dep);
  var z = u.p[4].w;
  if (!sky) { z = viewDistance(dep); }
  // The shader's uv runs top down; the camera basis wants y up.
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  var ray = u.p[3].xyz;
  var world = u.p[0].xyz + ndc.x * u.p[1].xyz + ndc.y * u.p[2].xyz + ray * z;
  if (u.p[3].w > 0.5) {
    ray = normalize(u.p[3].xyz + ndc.x * u.p[1].xyz + ndc.y * u.p[2].xyz);
    world = u.p[0].xyz + ray * (z / max(1e-4, dot(ray, u.p[3].xyz)));
  }
  let err = depthError(z, u.p[4].z);
  let cl = levelLine(world.y / u.p[1].w, 1.0) * (1.0 - smoothstep(0.1, 0.4, err / u.p[1].w));
  let ci = levelLine(world.y / (u.p[1].w * 5.0), 1.6) * (1.0 - smoothstep(0.1, 0.4, err / (u.p[1].w * 5.0)));
  let gl = gridLine(world.xz / u.p[2].w) * (1.0 - smoothstep(0.1, 0.4, err / u.p[2].w));
  let gm = gridLine(world.xz / (u.p[2].w * 10.0)) * (1.0 - smoothstep(0.1, 0.4, err / (u.p[2].w * 10.0)));
  let glow = textureSample(glowTex, samp, uv).rgb;
  let bg = background(ray);
  let tint = u.p[7].rgb;
  let luma = dot(col, vec3<f32>(0.299, 0.587, 0.114));
  var mask = 1.0 - smoothstep(0.30, 0.62, luma);
  var fog = smoothstep(u.p[8].x, u.p[8].y, z);
  if (sky) { mask = 0.0; fog = 0.0; }
  var c = mix(col, (luma * 1.3 + 0.015) * tint, mask * u.p[7].w);
  let nearK = mask * (1.0 - fog);
  c += tint * (cl * 0.35 + ci * 0.7) * u.p[5].z * nearK;
  c += tint * (gl * 0.18 + gm * 0.4) * u.p[5].w * nearK;
  c = mix(c, bg, fog * (0.35 + 0.65 * mask));
  if (sky) { c = max(col - u.p[9].rgb, vec3<f32>(0.0)) + bg; }
  let e = edgeAt(uv, t);
  var ec = tint;
  if (u.p[8].w > 1.5) {
    let a = textureSample(srcTex, samp, uv + vec2<f32>(t.x, 0.0)).rgb;
    let b = textureSample(srcTex, samp, uv - vec2<f32>(t.x, 0.0)).rgb;
    var n = b;
    if (invDist(uv + vec2<f32>(t.x, 0.0)) > invDist(uv - vec2<f32>(t.x, 0.0))) { n = a; }
    let nl = max(n.r, max(n.g, n.b));
    if (nl > 0.35) { ec = mix(tint, n / nl, 0.75); }
  }
  c += ec * e * u.p[5].y * (1.0 - fog * 0.7);
  if (u.p[9].w > 0.5) { c += glow * u.p[5].x; }
  let px = in.pos.xy - u.p[10].xy;
  let sl = 0.5 + 0.5 * sin(px.y * 2.0944);
  c *= 1.0 - u.p[6].x * 0.2 * sl;
  let band = fract((1.0 - uv.y) * 0.6 - u.p[0].w * 0.045) - 0.5;
  c += tint * exp(-band * band * 1600.0) * u.p[6].x * 0.05;
  c *= 1.0 - u.p[6].z * smoothstep(0.38, 0.95, length(dc * vec2<f32>(1.0, 0.8)) * 1.3);
  c += (hash(px + fract(u.p[0].w) * 91.7) - 0.5) * u.p[6].w * 0.035;
  let fl = u.p[8].z;
  let sweep = (1.0 - uv.y) - (1.0 - fl);
  c += tint * (fl * 0.18 + exp(-sweep * sweep * 4000.0) * fl * 0.8);
  return vec4<f32>(c, 1.0);
}
