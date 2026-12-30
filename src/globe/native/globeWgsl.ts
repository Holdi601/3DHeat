/**
 * The globe's shaders for the desktop app's native viewport (`native/crates/viewport/src/globe.rs`):
 * the same picture as the page's WebGL ones (`../gl.ts`, `../skyGl.ts`), in WGSL.
 *
 * What differs is the depth. The page writes a logarithmic depth in the fragment shader; the
 * viewport has a 32-bit float depth buffer and uses it reversed with no far plane
 * (`depth = near / distance`), which is as fine near the ground as far off and lets the card
 * leave hidden pixels out before they are shaded.
 *
 * The files beside the crate are written from here by `src/render/native/shaderExport.ts`.
 */

/** Bytes of the frame's block (`Frame`): two matrices' worth of vectors, see `globe.rs` `frame_block`. */
export const GLOBE_FRAME_BYTES = 176;
/** Bytes of one draw's block (`Draw`). */
export const GLOBE_DRAW_BYTES = 80;
/** What a draw is: the shader's `kind`. */
export const GLOBE_KIND = { ground: 0, water: 1, structure: 2, base: 3 } as const;

const FRAME_WGSL = /* wgsl */ `
struct Frame {
  /** The projection's x and y scale, the near plane, pixels a metre at one metre. */
  proj : vec4f,
  /** The view's rows in the earth's axes: right, up, back; the w parts: haze range, dark, quiet. */
  right : vec4f,
  up : vec4f,
  back : vec4f,
  light : vec4f,
  haze : vec4f,
  /** The eye's high and low halves, metres from the earth's centre; w: the heat's radius, its scale. */
  eyeHi : vec4f,
  eyeLo : vec4f,
  /** The heat's gain and opacity, its smallest radius in pixels; how high the eye is (the sky). */
  heat : vec4f,
  /** The eye in earth radii, the earth pressed to a ball. */
  skyEye : vec4f,
  /** How the pressed ball stretches directions; w: the view's half width at one metre. */
  press : vec4f,
}
@group(0) @binding(0) var<uniform> f : Frame;

/** Reversed, no far plane: 1 at the near plane, 0 at infinity. */
fn project(v : vec3f) -> vec4f {
  return vec4f(v.x * f.proj.x, v.y * f.proj.y, f.proj.z, -v.z);
}
`;

export const GLOBE_TILE_WGSL = /* wgsl */ `${FRAME_WGSL}
struct Draw {
  /** The tile's model-view matrix, worked out in double on the processor. */
  mv : mat4x4f,
  /** Kind (ground, water, structure, base), 1 with a picture. */
  what : vec4f,
}
@group(0) @binding(1) var<uniform> d : Draw;
@group(1) @binding(0) var tex : texture_2d<f32>;
@group(1) @binding(1) var samp : sampler;

struct VOut {
  @builtin(position) pos : vec4f,
  @location(0) normal : vec3f,
  @location(1) colour : vec3f,
  @location(2) uv : vec2f,
  @location(3) dist : f32,
}

@vertex
fn vsTile(@location(0) p : vec3f, @location(1) n : vec4f, @location(2) c : vec4f, @location(3) uv : vec2f) -> VOut {
  var o : VOut;
  let v = (d.mv * vec4f(p, 1.0)).xyz;
  o.pos = project(v);
  o.normal = n.xyz;
  o.colour = c.rgb;
  o.uv = uv;
  o.dist = length(v);
  return o;
}

@fragment
fn fsTile(i : VOut) -> @location(0) vec4f {
  // Asked for outside every branch: the card wants the neighbours' coordinates.
  let pic = textureSample(tex, samp, i.uv).rgb;
  var c = i.colour;
  if (d.what.y > 0.5 && i.uv.x >= 0.0) { c = pic; }
  let kind = d.what.x;
  let sea = (kind > 0.5 && kind < 1.5) || kind > 2.5;
  let far = 1.0 - exp(-i.dist / f.right.w);
  let sun = max(dot(normalize(i.normal), f.light.xyz), 0.0);
  if (f.back.w > 0.5) {
    // The quiet look: one muted land, one dark sea, buildings a little lighter.
    var q = vec3f(0.172, 0.205, 0.262);
    if (sea) { q = vec3f(0.043, 0.071, 0.118); } else if (kind > 1.5) { q = vec3f(0.30, 0.34, 0.41); }
    let ql = select(0.72 + 0.28 * sun, 1.0, sea);
    return vec4f(mix(q * ql, vec3f(0.10, 0.14, 0.20), far * 0.5), 1.0);
  }
  let dark = f.up.w;
  if (dark > 0.0) {
    let g = dot(c, vec3f(0.3, 0.59, 0.11));
    c = mix(c, mix(vec3f(g), c, 1.15) * mix(0.34, 0.62, g), dark);
  }
  let l = select(0.6 + 0.4 * sun, 0.42 + 0.58 * sun, kind > 1.5 && kind < 2.5);
  var col = c * l;
  if (kind > 0.5 && kind < 1.5) { col = mix(col, vec3f(0.55, 0.7, 0.85), 0.12 * sun); }
  return vec4f(mix(col, f.haze.rgb * (1.0 - 0.55 * dark), far * 0.55), 1.0);
}
`;

export const GLOBE_HEAT_WGSL = /* wgsl */ `${FRAME_WGSL}
struct VOut {
  @builtin(position) pos : vec4f,
  @location(0) c : vec2f,
  @location(1) w : f32,
}

@vertex
fn vsHeat(@builtin(vertex_index) vi : u32, @location(0) hi : vec3f, @location(1) lo : vec3f, @location(2) weight : f32) -> VOut {
  let corner = vec2f(f32(vi & 1u), f32(vi >> 1u)) * 2.0 - 1.0;
  // High from high, low from low: what is left is metres from the eye, exact close by.
  let p = (hi - f.eyeHi.xyz) + (lo - f.eyeLo.xyz);
  let up = normalize(hi);
  var e = cross(vec3f(0.0, 0.0, 1.0), up);
  e = select(normalize(e + vec3f(1e-20)), vec3f(1.0, 0.0, 0.0), dot(e, e) < 1e-8);
  let n = cross(up, e);
  let dist = max(length(p), 1e-3);
  let radius = f.eyeHi.w;
  let rPx = radius * f.proj.w / dist;
  let minPx = f.heat.z;
  var r = radius;
  var w = weight;
  if (rPx < minPx) {
    r = minPx * dist / f.proj.w;
    let k = rPx / minPx;
    w = w * k * k;
  }
  let q = p + (e * corner.x + n * corner.y) * r;
  var o : VOut;
  o.pos = project(vec3f(dot(q, f.right.xyz), dot(q, f.up.xyz), dot(q, f.back.xyz)));
  // The far side of the body: the point faces away from the eye. A weight of 0 is a row left out.
  if (dot(up, -p) < -0.02 * dist || weight == 0.0) { o.pos = vec4f(2.0, 2.0, 2.0, 1.0); }
  o.c = corner;
  o.w = w;
  return o;
}

@fragment
fn fsHeat(i : VOut) -> @location(0) vec4f {
  let q = dot(i.c, i.c);
  if (q >= 1.0) { discard; }
  let k = (1.0 - q) * (1.0 - q);
  return vec4f(i.w * k * f.eyeLo.w, 0.0, 0.0, 1.0);
}
`;

const FULL_WGSL = /* wgsl */ `
/** One triangle over the whole view; its place from -1 to 1. */
fn corner(vi : u32) -> vec2f {
  return vec2f(f32((vi << 1u) & 2u), f32(vi & 2u)) * 2.0 - 1.0;
}
`;

export const GLOBE_SHOW_WGSL = /* wgsl */ `${FRAME_WGSL}${FULL_WGSL}
@group(1) @binding(0) var sums : texture_2d<f32>;

@vertex
fn vsShow(@builtin(vertex_index) vi : u32) -> @builtin(position) vec4f {
  return vec4f(corner(vi), 0.0, 1.0);
}

fn ramp(t : f32) -> vec3f {
  let a = vec3f(0.23, 0.05, 0.38);
  let b = vec3f(0.80, 0.12, 0.23);
  let c = vec3f(0.98, 0.50, 0.07);
  let d = vec3f(0.99, 0.88, 0.25);
  let e = vec3f(1.0, 1.0, 0.85);
  if (t < 0.25) { return mix(a, b, t / 0.25); }
  if (t < 0.5) { return mix(b, c, (t - 0.25) / 0.25); }
  if (t < 0.8) { return mix(c, d, (t - 0.5) / 0.3); }
  return mix(d, e, (t - 0.8) / 0.2);
}

@fragment
fn fsShow(@builtin(position) at : vec4f) -> @location(0) vec4f {
  let v = textureLoad(sums, vec2i(at.xy), 0).r * f.heat.x;
  if (v <= 0.002) { discard; }
  let t = clamp(v, 0.0, 1.0);
  return vec4f(ramp(t), clamp(v * 6.0, 0.0, 1.0) * (0.55 + 0.45 * t) * f.heat.y);
}
`;

export const GLOBE_SKY_WGSL = /* wgsl */ `${FRAME_WGSL}${FULL_WGSL}
struct VOut {
  @builtin(position) pos : vec4f,
  @location(0) dir : vec3f,
}

@vertex
fn vsSky(@builtin(vertex_index) vi : u32) -> VOut {
  let p = corner(vi);
  let v = vec3f(p.x / f.proj.x, p.y / f.proj.y, -1.0);
  var o : VOut;
  o.dir = f.right.xyz * v.x + f.up.xyz * v.y + f.back.xyz * v.z;
  o.pos = vec4f(p, 0.0, 1.0);
  return o;
}

@fragment
fn fsSky(i : VOut) -> @location(0) vec4f {
  let d = normalize(normalize(i.dir) * f.press.xyz);
  let eye = f.skyEye.xyz;
  let along = dot(eye, d);
  let near = select(eye, eye - d * along, along < 0.0);
  let h = max(length(near) - 1.0, 0.0);
  // A bright thread right at the ground, a wide soft glow over it.
  let a = 0.95 * exp(-h / 0.0035) + 0.55 * exp(-h / 0.016);
  let c = mix(vec3f(0.10, 0.30, 0.95), vec3f(0.55, 0.78, 1.0), exp(-h / 0.004));
  return vec4f(c * min(a, 1.0) * f.skyEye.w, 1.0);
}
`;
