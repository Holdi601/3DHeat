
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

/** One triangle over the whole view; its place from -1 to 1. */
fn corner(vi : u32) -> vec2f {
  return vec2f(f32((vi << 1u) & 2u), f32(vi & 2u)) * 2.0 - 1.0;
}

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
