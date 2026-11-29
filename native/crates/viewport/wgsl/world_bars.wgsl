
// A bar: the field's channels over its footprint, the height it stands at (relative to the grid's bottom), its cell
// (bars across x times z, plus x).
struct Bar {
  v : vec4<f32>,
  base : f32,
  cell : u32,
  pad0 : u32,
  pad1 : u32,
};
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


struct BarsView {
  // world to clip, relative to the camera's origin (FrameParams.viewProjRel)
  viewProj : mat4x4<f32>,
  // grid corner x, bottom y, corner z (origin-relative), a bar's width
  origin : vec4<f32>,
  // 1 / frame gain, saturation, signed, response
  look : vec4<f32>,
  // floor, team colours, team boost, how far the bars have risen (0..1)
  look2 : vec4<f32>,
  // 1 peaks (0 columns), the tallest bar's height, the peaks' sharpness, bars across x
  shape : vec4<f32>,
  // a pixel's size in the world per unit of clip w, the least width of a bar or a peak's ring in pixels, 1 when the
  // depth is reversed (nearer larger), 0
  px : vec4<f32>,
  // the colour scale's place the glow starts from, its strength, 1 for a log height, 0
  glow : vec4<f32>,
};
@group(0) @binding(0) var<uniform> bv : BarsView;
@group(0) @binding(1) var<storage, read> bars : array<Bar>;
@group(0) @binding(2) var lutTex : texture_2d<f32>;
@group(0) @binding(3) var lutSamp : sampler;
// The scene's depth: a bar behind the level is cut away a pixel at a time (the bars' own depth is multisampled).
@group(0) @binding(4) var sceneDepth : texture_depth_2d;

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

// The composite's ramp (shaders.ts fsComposite): density to the ramp's place, 0..1.
fn rampT(r : f32) -> f32 {
  let h = r * bv.look.x;
  let k = abs(h) / max(bv.look.y, 1e-6);
  var t = k;
  if (bv.look.w > 1.5) { t = log2(1.0 + k * 7.0) / 3.0; } else if (bv.look.w > 0.5) { t = 1.0 - exp(-k); }
  t = clamp(t, 0.0, 1.0);
  if (bv.look2.x > 0.0 && k > 1e-4) { t = mix(bv.look2.x, 1.0, t); }
  return t;
}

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

const SIDES = 8u;
const RINGS = 4u;
const GAP = 0.14;

// A peak's ring: how far up (0..1) and its radius there, a share of the half width.
fn ringS(b : u32) -> f32 {
  if (b >= RINGS) { return 1.0; }
  return pow(f32(b) / f32(RINGS), 1.6);
}

@vertex
fn vsBars(@builtin(vertex_index) vid : u32, @builtin(instance_index) iid : u32) -> VOut {
  var out : VOut;
  let b = bars[iid];
  let t = rampT(b.v.r);
  // The height: straight from the heat or on a log scale of it, both up to the colour scale's top.
  let k = abs(b.v.r * bv.look.x) / max(bv.look.y, 1e-6);
  var hf = clamp(k, 0.0, 1.0);
  if (bv.glow.z > 0.5) { hf = clamp(log2(1.0 + k * 7.0) / 3.0, 0.0, 1.0); }
  let h = hf * bv.shape.y * bv.look2.w;
  var row = 0.25;
  if (bv.look.z > 0.5 && b.v.r < 0.0) { row = 0.75; }
  let alpha = textureSampleLevel(lutTex, lutSamp, vec2<f32>(t, row), 0.0).a;
  // Nothing to stand (or nothing the palette shows): outside the clip volume, so its triangles are dropped.
  if (!(h > 0.0) || alpha < 0.01) {
    out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
    return out;
  }
  let cell = b.cell;
  let nx = max(1u, u32(bv.shape.w));
  let w = bv.origin.w;
  let c = bv.origin.xz + (vec2<f32>(f32(cell % nx), f32(cell / nx)) + vec2<f32>(0.5)) * w;
  let foot = bv.origin.y + b.base;
  // A pixel at the bar's distance, so a far bar or a peak's needle never thins below the least width: a shape
  // thinner than a pixel comes and goes between pixels as the camera moves.
  let cw = (bv.viewProj * vec4<f32>(c.x, foot + 0.5 * h, c.y, 1.0)).w;
  let least = 0.5 * max(cw, 0.0) * bv.px.x * bv.px.y;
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
    let hw = max(0.5 * w * (1.0 - GAP), least);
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
    // A peak: rings up a profile of (1 - s)^sharpness, its tip a point.
    let per = 2u * (RINGS - 1u) + 1u;
    let tri = vid / 3u;
    let corner = vid % 3u;
    let side = tri / per;
    let r = tri % per;
    var ring = 0u;
    var around = side;
    if (r < 2u * (RINGS - 1u)) {
      let band = r / 2u;
      if (r % 2u == 0u) {
        ring = band + select(0u, 1u, corner == 2u);
        around = side + select(0u, 1u, corner >= 1u);
      } else {
        ring = band + select(0u, 1u, corner >= 1u);
        around = side + select(0u, 1u, corner == 1u);
      }
    } else {
      ring = select(RINGS - 1u, RINGS, corner == 2u);
      around = side + select(0u, 1u, corner == 1u);
    }
    s = ringS(ring);
    let hw = 0.5 * w;
    let sharp = max(0.2, bv.shape.z);
    let theta = f32(around % SIDES) * (6.28318530718 / f32(SIDES));
    let dir = vec2<f32>(cos(theta), sin(theta));
    var rad = hw * pow(max(0.0, 1.0 - s), sharp);
    if (ring < RINGS) { rad = max(rad, least); }
    local = vec3<f32>(dir.x * rad, s, dir.y * rad);
    if (ring < RINGS) {
      let slope = hw * sharp * pow(max(1e-4, 1.0 - s), sharp - 1.0);
      n = normalize(vec3<f32>(dir.x * h, slope, dir.y * h));
    }
  }
  let p = vec3<f32>(c.x + local.x, foot + local.y * h, c.y + local.z);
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
  var rgb = base * (lit + 1.2 * g);
  if (bv.shape.x < 0.5) {
    // A thin darker line round each face, a pixel wide, so neighbouring columns read apart.
    let fw = fwidth(in.face.xy);
    let d = min(in.face.xy, vec2<f32>(1.0) - in.face.xy) / max(fw, vec2<f32>(1e-6));
    let line = 1.0 - smoothstep(0.5, 1.5, min(d.x, d.y));
    let far = select(1.0, 0.0, max(fw.x, fw.y) > 0.2);
    rgb = rgb * (1.0 - 0.3 * line * far);
  }
  // Behind the level: cut away (after the derivatives above, which want every pixel of the quad).
  if (behind) { discard; }
  var o : FOut;
  // Premultiplied, as the cloud's target is laid over the picture.
  o.colour = vec4<f32>(rgb * in.team.a, in.team.a);
  o.glow = vec4<f32>(base * g * in.team.a, 0.0);
  return o;
}
