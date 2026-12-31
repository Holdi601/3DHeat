
struct FxView {
  // The view of places seen from the eye (relView.ts).
  viewProj: mat4x4f,
  // x: pixels a world unit at one unit's depth, y: 1 in perspective.
  scale: vec4f,
  eye: vec4f,
  forward: vec4f,
};
@group(0) @binding(0) var<uniform> view: FxView;

fn hash1(p: vec2f) -> f32 {
  var a: vec3f = fract(vec3f(p.x, p.y, p.x) * 0.1031);
  var d: f32 = dot(a, a.yzx + vec3f(33.33));
  var b: vec3f = a + vec3f(d);
  return fract((b.x + b.y) * b.z);
}
fn noise2(p: vec2f) -> f32 {
  var i: vec2f = floor(p);
  var f: vec2f = fract(p);
  var w: vec2f = f * f * (vec2f(3.0) - 2.0 * f);
  var lo: f32 = mix(hash1(i), hash1(i + vec2f(1.0, 0.0)), w.x);
  var hi: f32 = mix(hash1(i + vec2f(0.0, 1.0)), hash1(i + vec2f(1.0, 1.0)), w.x);
  return mix(lo, hi, w.y);
}
fn fbm(p: vec2f) -> f32 {
  return 0.6 * noise2(p) + 0.28 * noise2(p * 2.03 + vec2f(17.1)) + 0.12 * noise2(p * 4.1 + vec2f(5.3));
}
fn turnOf(p: vec2f) -> f32 {
  return fract(atan2(p.y, p.x + step(abs(p.x) + abs(p.y), 0.0)) / 6.2831853 + 1.0);
}
fn edgeOf(p: vec2f, s: vec4f) -> f32 {
  var r: f32 = length(p);
  if (s.x < 0.5) {
    return r - s.y;
  }
  if (s.x < 1.5) {
    return max(r - s.y, s.z - r);
  }
  if (s.x < 2.5) {
    var off: f32 = min(turnOf(p), 1.0 - turnOf(p)) * 6.2831853 - s.z;
    return max(r - s.y, r * sin(clamp(off, -1.5707, 1.5707)));
  }
  var wide: f32 = mix(s.z, s.w, clamp(p.x / s.y, 0.0, 1.0));
  return max(abs(p.y) - wide, max(-p.x, p.x - s.y));
}
fn groundColour(p: vec2f, s: vec4f, look: vec4f, tint: vec4f, fx: vec4f, d: f32, w: f32) -> vec4f {
  var inside: f32 = clamp(0.5 - d / w, 0.0, 1.0);
  var edge: f32 = inside * clamp(d / w + look.z + 0.5, 0.0, 1.0);
  var turn: f32 = turnOf(p);
  var along: f32 = turn;
  var reach: f32 = length(p) / s.y;
  if (s.x > 2.5) {
    along = clamp(p.x / s.y, 0.0, 1.0);
    reach = along;
  }
  edge = edge * step(along, look.w);
  if (fx.z > 0.5) {
    var cell: f32 = abs(fract(along * fx.w) - 0.5);
    var px: f32 = s.y * 6.2831853 / (fx.w * w);
    if (s.x > 2.5) {
      px = s.y / (fx.w * w);
    }
    var on: f32 = 0.333 * px;
    if (fx.z > 1.5) {
      on = 1.0;
    }
    edge = edge * clamp(on - cell * px + 0.5, 0.0, 1.0);
  }
  var fill: f32 = look.y;
  var glow: vec3f = vec3f(0.0);
  if (fx.x > 0.5) {
    var k: f32 = look.x / 0.45;
    if (k >= 0.0 && k < 1.0) {
      var near: f32 = (reach - k) * 7.0;
      glow = glow + tint.rgb * exp(-near * near) * (1.0 - k) * 0.55;
    }
  }
  if (fx.x > 1.5 && fx.x < 2.5) {
    var arm: f32 = 0.5 + 0.5 * cos(turn * 18.849556 + reach * 7.0 - look.x * 2.4);
    if (s.x > 2.5) {
      arm = 0.5 + 0.5 * cos(p.x / s.z * 1.6 - look.x * 6.0);
    }
    fill = fill * (0.6 + 1.5 * arm * arm * arm * smoothstep(0.04, 0.3, reach));
  }
  // While it is cast there is only its edge.
  if (fx.x > 2.5 && fx.x < 3.5 && look.x >= 0.0) {
    var hot: f32 = smoothstep(0.42, 0.78, fbm(p / s.y * 5.0 + vec2f(fx.y * 31.0, look.x * 1.3)));
    glow = glow + mix(tint.rgb, vec3f(1.0, 0.5, 0.12), 0.65) * hot * 0.4 * (1.0 - smoothstep(0.7, 1.02, reach));
  }
  if (fx.x > 4.5 && look.x >= 0.0) {
    var bolt: f32 = abs(fbm(p / s.y * 4.0 + vec2f(fx.y * 31.0 + floor(look.x * 11.0) * 3.7)) - 0.5);
    glow = glow + mix(tint.rgb, vec3f(1.0), 0.4) * (1.0 - smoothstep(0.0, 0.035, bolt)) * 0.45;
  }
  var a: f32 = fill * inside;
  a = a + edge * tint.w * (1.0 - a);
  return vec4f(tint.rgb * a + glow * inside, a);
}
fn airColour(p: vec2f, s: vec4f, look: vec4f, tint: vec4f, fx: vec4f) -> vec4f {
  var r: f32 = length(p);
  if (s.x < 0.5) {
    var soft: f32 = max(0.0, exp(-4.5 * r * r) - 0.0111);
    var breath: f32 = 0.88 + 0.12 * sin(look.x * 9.0 + fx.y * 6.2831853);
    var core: f32 = exp(-26.0 * r * r);
    return vec4f((tint.rgb * soft + vec3f(core * 0.35)) * tint.w * breath, soft * 0.12 * tint.w);
  }
  if (s.x < 1.5) {
    var t: f32 = clamp(look.x / s.w, 0.0, 1.0);
    var grown: f32 = 1.0 - (1.0 - t) * (1.0 - t);
    var ray: f32 = noise2(vec2f(turnOf(p) * 14.0 + fx.y * 57.0, fx.y * 13.0));
    var ring: f32 = (r - (0.15 + 0.72 * grown * (0.75 + 0.25 * ray))) / (0.05 + 0.13 * (1.0 - t));
    var lit: f32 = exp(-ring * ring) * (0.45 + 0.55 * ray);
    var heart: f32 = exp(-r * r * (6.0 + 40.0 * t)) * (1.0 - t);
    var hue: vec3f = tint.rgb;
    if (fx.x > 2.5 && fx.x < 3.5) {
      hue = mix(tint.rgb, vec3f(1.0, 0.55, 0.15), 0.6);
    }
    var all: f32 = (lit * (1.0 - t) + heart) * step(r, 1.0) * tint.w;
    return vec4f(hue * all + vec3f(heart * 0.5 * tint.w), all * 0.15);
  }
  if (s.x < 2.5) {
    var drift: vec2f = vec2f(look.x * 0.07, -look.x * 0.11);
    var puff: f32 = fbm(p * 2.2 + drift + vec2f(fx.y * 41.0));
    var body: f32 = 1.0 - smoothstep(0.62, 1.0, r + (puff - 0.5) * 0.5);
    var shade: f32 = 0.62 + 0.3 * puff + 0.16 * p.y;
    var a: f32 = body * tint.w;
    return vec4f(tint.rgb * shade * a, a);
  }
  if (s.x < 3.5) {
    var up: f32 = p.y * 0.5 + 0.5;
    var lick: f32 = fbm(vec2f(p.x * 1.6 + fx.y * 23.0, up * 1.8 - look.x * 1.7));
    var sway: f32 = (noise2(vec2f(up * 2.6 - look.x * 2.3, fx.y * 31.0)) - 0.5) * up * 1.3;
    var wide: f32 = max((1.0 - up * up) * (0.35 + 0.95 * lick) * (0.35 + 0.65 * smoothstep(0.0, 0.3, up)), 0.0001);
    var body: f32 = (1.0 - smoothstep(wide * 0.15, wide, abs(p.x - sway))) * (1.0 - smoothstep(0.35, 1.0, up)) * smoothstep(0.0, 0.08, up);
    var hot: vec3f = mix(vec3f(1.0, 0.36, 0.08), vec3f(1.0, 0.86, 0.42), body * (1.0 - up));
    return vec4f(mix(hot, tint.rgb, 0.25) * body * tint.w, body * 0.35 * tint.w);
  }
  var across: f32 = 1.0 - clamp(abs(p.y), 0.0, 1.0);
  var flow: f32 = 1.0;
  if (fx.x > 0.5) {
    flow = 0.75 + 0.35 * noise2(vec2f(p.x * 9.0 - look.x * 14.0, fx.y * 19.0));
  }
  if (fx.x > 4.5) {
    var bend: f32 = (noise2(vec2f(p.x * 11.0, fx.y * 19.0 + floor(look.x * 14.0) * 2.7)) - 0.5) * 1.3;
    across = clamp(1.0 - abs(p.y - bend) * 1.8, 0.0, 1.0);
  }
  var taper: f32 = mix(1.0, p.x, s.w);
  if (fx.z > 0.5) {
    flow = flow * step(fract(p.x * fx.w), 0.45);
  }
  var a: f32 = across * across * flow * taper * tint.w;
  var white: f32 = pow(across, 6.0) * look.y * taper * tint.w;
  return vec4f(tint.rgb * a + vec3f(white), a * look.w);
}

struct FxIn {
  @builtin(vertex_index) corner: u32,
  @location(0) at: vec4f,
  @location(1) dir: vec4f,
  @location(2) size: vec4f,
  @location(3) tint: vec4f,
  @location(4) fx: vec4f,
};
struct FxOut {
  @builtin(position) pos: vec4f,
  @location(0) p: vec2f,
  @location(1) @interpolate(flat) shape: vec4f,
  @location(2) @interpolate(flat) look: vec4f,
  @location(3) @interpolate(flat) tint: vec4f,
  @location(4) @interpolate(flat) fx: vec4f,
};

// World units a pixel covers at a point, seen from the eye.
fn pixelAt(q: vec3f) -> f32 {
  return mix(1.0, length(q), view.scale.y) / view.scale.x;
}
fn cornerOf(i: u32) -> vec2f {
  return vec2f(select(-1.0, 1.0, i == 1u || i == 2u || i == 4u), select(-1.0, 1.0, i == 2u || i == 4u || i == 5u));
}

@vertex
fn vsGround(v: FxIn) -> FxOut {
  let c = cornerOf(v.corner);
  let near = v.at.xyz - view.eye.xyz;
  let ahead = vec2f(v.dir.x, v.dir.z);
  // The quad round the shape, in the shape's own lengths: ahead and across.
  var mid = vec2f(0.0);
  var ext = vec2f(v.dir.w);
  if (v.at.w > 2.5) {
    mid = vec2f(v.dir.w * 0.5, 0.0);
    ext = vec2f(v.dir.w * 0.5, max(v.size.x, v.size.y));
  }
  let q = mid + c * ext;
  let on = near + vec3f(ahead.x * q.x - ahead.y * q.y, 0.0, ahead.y * q.x + ahead.x * q.y);
  let p = mid + c * (ext + vec2f(min(2.0 * pixelAt(on), 0.5 * v.dir.w)));
  var o: FxOut;
  o.pos = view.viewProj * vec4f(near.x + ahead.x * p.x - ahead.y * p.y, near.y, near.z + ahead.y * p.x + ahead.x * p.y, 1.0);
  o.p = p;
  o.shape = vec4f(v.at.w, v.dir.w, v.size.x, v.size.y);
  // One the camera stands in, or almost, would lie over the whole picture: its edge, with hardly any fill. By the
  // eye of the picture drawn: a member watching has their own.
  let reach = v.dir.w * select(1.0, 0.5, v.at.w > 1.5);
  let heart = near + vec3f(ahead.x, 0.0, ahead.y) * select(0.0, reach, v.at.w > 1.5);
  let within = smoothstep(0.65, 0.85, reach / max(length(heart), 1e-6));
  o.look = vec4f(v.size.z, mix(v.size.w, min(v.size.w, 0.03), within), v.fx.z, v.dir.y);
  o.tint = v.tint;
  // As many dashes as fit, in steps of two: walking by, they do not crawl along the edge.
  let px = v.dir.w * select(6.2831853, 1.0, v.at.w > 2.5) / pixelAt(near);
  let dashes = exp2(round(log2(max(px / select(12.0, 7.0, v.fx.w > 1.5), 4.0))));
  o.fx = vec4f(v.fx.xy, v.fx.w, dashes);
  return o;
}

@fragment
fn fsGround(v: FxOut) -> @location(0) vec4f {
  let d = edgeOf(v.p, v.shape);
  let w = max(length(vec2f(dpdx(d), dpdy(d))), 1e-9);
  return groundColour(v.p, v.shape, v.look, v.tint, v.fx, d, w);
}

@vertex
fn vsAir(v: FxIn) -> FxOut {
  let c = cornerOf(v.corner);
  let near = v.at.xyz - view.eye.xyz;
  var o: FxOut;
  o.shape = vec4f(v.at.w, v.dir.w, v.size.x, v.size.y);
  o.look = vec4f(v.size.z, v.size.w, 0.0, v.fx.z);
  o.tint = v.tint;
  o.fx = vec4f(v.fx.xy, v.fx.w, 1.0);
  var nearQ: vec3f;
  if (v.at.w > 3.5) {
    // From one end to the other, turned to the eye, as wide as it is but never under so many pixels.
    let far = c.x > 0.0;
    let other = v.dir.xyz - view.eye.xyz;
    let end = select(near, other, far);
    let along = v.dir.xyz - v.at.xyz;
    let toEye = mix(-view.forward.xyz, -end, view.scale.y);
    let side = cross(along, toEye);
    let wide = max(v.dir.w, v.size.x * pixelAt(end));
    nearQ = end + side / max(length(side), 1e-9) * c.y * wide;
    o.p = vec2f(c.x * 0.5 + 0.5, c.y);
    o.fx.w = max(length(along) / pixelAt(0.5 * (near + other)) / 9.0, 1.0);
  } else {
    let away = normalize(mix(view.forward.xyz, near, view.scale.y));
    let up0 = select(vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), abs(away.y) > 0.99);
    let right = normalize(cross(away, up0));
    let up = cross(right, away);
    let wide = max(v.dir.w, 3.0 * pixelAt(near));
    var tall = up * c.y * wide;
    if (v.at.w > 2.5) {
      // Flames stand up, and lean up the picture as the eye looks down on them: from straight above they would be a line.
      tall = normalize(vec3f(0.0, 1.0, 0.0) + up * smoothstep(0.5, 1.0, abs(away.y))) * (c.y * 0.5 + 0.5) * v.size.x;
    }
    // Out of the body it is at, towards the eye: a large hero does not hide their own glow.
    let out = select(0.0, min(v.size.x, 0.5 * length(near)), v.at.w < 1.5);
    nearQ = near + right * c.x * wide + tall - away * out;
    o.p = c;
  }
  o.pos = view.viewProj * vec4f(nearQ, 1.0);
  return o;
}

@fragment
fn fsAir(v: FxOut) -> @location(0) vec4f {
  return airColour(v.p, v.shape, v.look, v.tint, v.fx);
}
