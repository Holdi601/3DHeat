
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
