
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
