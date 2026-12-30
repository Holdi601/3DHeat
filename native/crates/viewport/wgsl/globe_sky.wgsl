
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
