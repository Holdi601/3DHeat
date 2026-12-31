/**
 * What an ability looks like in the world, for all three renderers: the ground it covers (fill, edge, dotted range)
 * under the units, and its effect over them (a glow, a burst, a beam, smoke, flames). Our own simple shapes, none of a
 * game's.
 *
 * Two draws a frame, however many there are: one quad an instance, `FX_FLOATS` numbers each (`abilityFx.ts` writes
 * them). Everything goes by the instance's age and seed, never by a clock, so a pause, a jump and going back show the
 * same picture at the same moment.
 *
 * The part that decides how it looks (`SHARED`) is written once, in GLSL; `toWgsl` turns it into WGSL. So the browser's
 * two renderers and the desktop viewport cannot drift apart.
 */

/** Numbers an instance: place and kind; direction (or a beam's end) and size; two sizes, age, fill; colour; effect, seed, two more. */
export const FX_FLOATS = 20;
/** The uniforms: the view of places seen from the eye, then the scale (pixels a unit at one unit's depth, perspective), the eye, its forward. */
export const FX_UNIFORM_FLOATS = 28;

/** On the ground. */
export const FX_GROUND = { circle: 0, ring: 1, cone: 2, line: 3 } as const;
/** In the air. */
export const FX_AIR = { glow: 0, burst: 1, smoke: 2, flame: 3, beam: 4 } as const;
/** What moves in it; `none`: the plain area, with the effects switched off. */
export const FX_LOOK = { none: 0, plain: 1, held: 2, fire: 3, smoke: 4, electric: 5 } as const;

/** Seconds the ring takes from the middle of an area to its edge when the ability goes off. */
export const FX_PULSE_S = 0.45;

/**
 * Plain GLSL, one declaration a line, no `? :`, no vector swizzle written to: what `toWgsl` knows.
 * `s`: kind and three sizes; `look`: age, fill, edge in pixels, how much of the edge is drawn; `tint`: colour and the
 * edge's strength; `fx`: what moves in it, seed, dash (0 whole, 1 dashes, 2 dots), dashes round the edge.
 */
export const SHARED = `
float hash1(vec2 p) {
  vec3 a = fract(vec3(p.x, p.y, p.x) * 0.1031);
  float d = dot(a, a.yzx + vec3(33.33));
  vec3 b = a + vec3(d);
  return fract((b.x + b.y) * b.z);
}
float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 w = f * f * (vec2(3.0) - 2.0 * f);
  float lo = mix(hash1(i), hash1(i + vec2(1.0, 0.0)), w.x);
  float hi = mix(hash1(i + vec2(0.0, 1.0)), hash1(i + vec2(1.0, 1.0)), w.x);
  return mix(lo, hi, w.y);
}
float fbm(vec2 p) {
  return 0.6 * noise2(p) + 0.28 * noise2(p * 2.03 + vec2(17.1)) + 0.12 * noise2(p * 4.1 + vec2(5.3));
}
float turnOf(vec2 p) {
  return fract(atan2(p.y, p.x + step(abs(p.x) + abs(p.y), 0.0)) / 6.2831853 + 1.0);
}
float edgeOf(vec2 p, vec4 s) {
  float r = length(p);
  if (s.x < 0.5) {
    return r - s.y;
  }
  if (s.x < 1.5) {
    return max(r - s.y, s.z - r);
  }
  if (s.x < 2.5) {
    float off = min(turnOf(p), 1.0 - turnOf(p)) * 6.2831853 - s.z;
    return max(r - s.y, r * sin(clamp(off, -1.5707, 1.5707)));
  }
  float wide = mix(s.z, s.w, clamp(p.x / s.y, 0.0, 1.0));
  return max(abs(p.y) - wide, max(-p.x, p.x - s.y));
}
vec4 groundColour(vec2 p, vec4 s, vec4 look, vec4 tint, vec4 fx, float d, float w) {
  float inside = clamp(0.5 - d / w, 0.0, 1.0);
  float edge = inside * clamp(d / w + look.z + 0.5, 0.0, 1.0);
  float turn = turnOf(p);
  float along = turn;
  float reach = length(p) / s.y;
  if (s.x > 2.5) {
    along = clamp(p.x / s.y, 0.0, 1.0);
    reach = along;
  }
  edge = edge * step(along, look.w);
  if (fx.z > 0.5) {
    float cell = abs(fract(along * fx.w) - 0.5);
    float px = s.y * 6.2831853 / (fx.w * w);
    if (s.x > 2.5) {
      px = s.y / (fx.w * w);
    }
    float on = 0.333 * px;
    if (fx.z > 1.5) {
      on = 1.0;
    }
    edge = edge * clamp(on - cell * px + 0.5, 0.0, 1.0);
  }
  float fill = look.y;
  vec3 glow = vec3(0.0);
  if (fx.x > 0.5) {
    float k = look.x / ${FX_PULSE_S};
    if (k >= 0.0 && k < 1.0) {
      float near = (reach - k) * 7.0;
      glow = glow + tint.rgb * exp(-near * near) * (1.0 - k) * 0.55;
    }
  }
  if (fx.x > 1.5 && fx.x < 2.5) {
    float arm = 0.5 + 0.5 * cos(turn * 18.849556 + reach * 7.0 - look.x * 2.4);
    if (s.x > 2.5) {
      arm = 0.5 + 0.5 * cos(p.x / s.z * 1.6 - look.x * 6.0);
    }
    fill = fill * (0.6 + 1.5 * arm * arm * arm * smoothstep(0.04, 0.3, reach));
  }
  // While it is cast there is only its edge.
  if (fx.x > 2.5 && fx.x < 3.5 && look.x >= 0.0) {
    float hot = smoothstep(0.42, 0.78, fbm(p / s.y * 5.0 + vec2(fx.y * 31.0, look.x * 1.3)));
    glow = glow + mix(tint.rgb, vec3(1.0, 0.5, 0.12), 0.65) * hot * 0.4 * (1.0 - smoothstep(0.7, 1.02, reach));
  }
  if (fx.x > 4.5 && look.x >= 0.0) {
    float bolt = abs(fbm(p / s.y * 4.0 + vec2(fx.y * 31.0 + floor(look.x * 11.0) * 3.7)) - 0.5);
    glow = glow + mix(tint.rgb, vec3(1.0), 0.4) * (1.0 - smoothstep(0.0, 0.035, bolt)) * 0.45;
  }
  float a = fill * inside;
  a = a + edge * tint.w * (1.0 - a);
  return vec4(tint.rgb * a + glow * inside, a);
}
vec4 airColour(vec2 p, vec4 s, vec4 look, vec4 tint, vec4 fx) {
  float r = length(p);
  if (s.x < 0.5) {
    float soft = max(0.0, exp(-4.5 * r * r) - 0.0111);
    float breath = 0.88 + 0.12 * sin(look.x * 9.0 + fx.y * 6.2831853);
    float core = exp(-26.0 * r * r);
    return vec4((tint.rgb * soft + vec3(core * 0.35)) * tint.w * breath, soft * 0.12 * tint.w);
  }
  if (s.x < 1.5) {
    float t = clamp(look.x / s.w, 0.0, 1.0);
    float grown = 1.0 - (1.0 - t) * (1.0 - t);
    float ray = noise2(vec2(turnOf(p) * 14.0 + fx.y * 57.0, fx.y * 13.0));
    float ring = (r - (0.15 + 0.72 * grown * (0.75 + 0.25 * ray))) / (0.05 + 0.13 * (1.0 - t));
    float lit = exp(-ring * ring) * (0.45 + 0.55 * ray);
    float heart = exp(-r * r * (6.0 + 40.0 * t)) * (1.0 - t);
    vec3 hue = tint.rgb;
    if (fx.x > 2.5 && fx.x < 3.5) {
      hue = mix(tint.rgb, vec3(1.0, 0.55, 0.15), 0.6);
    }
    float all = (lit * (1.0 - t) + heart) * step(r, 1.0) * tint.w;
    return vec4(hue * all + vec3(heart * 0.5 * tint.w), all * 0.15);
  }
  if (s.x < 2.5) {
    vec2 drift = vec2(look.x * 0.07, -look.x * 0.11);
    float puff = fbm(p * 2.2 + drift + vec2(fx.y * 41.0));
    float body = 1.0 - smoothstep(0.62, 1.0, r + (puff - 0.5) * 0.5);
    float shade = 0.62 + 0.3 * puff + 0.16 * p.y;
    float a = body * tint.w;
    return vec4(tint.rgb * shade * a, a);
  }
  if (s.x < 3.5) {
    float up = p.y * 0.5 + 0.5;
    float lick = fbm(vec2(p.x * 1.6 + fx.y * 23.0, up * 1.8 - look.x * 1.7));
    float sway = (noise2(vec2(up * 2.6 - look.x * 2.3, fx.y * 31.0)) - 0.5) * up * 1.3;
    float wide = max((1.0 - up * up) * (0.35 + 0.95 * lick) * (0.35 + 0.65 * smoothstep(0.0, 0.3, up)), 0.0001);
    float body = (1.0 - smoothstep(wide * 0.15, wide, abs(p.x - sway))) * (1.0 - smoothstep(0.35, 1.0, up)) * smoothstep(0.0, 0.08, up);
    vec3 hot = mix(vec3(1.0, 0.36, 0.08), vec3(1.0, 0.86, 0.42), body * (1.0 - up));
    return vec4(mix(hot, tint.rgb, 0.25) * body * tint.w, body * 0.35 * tint.w);
  }
  float across = 1.0 - clamp(abs(p.y), 0.0, 1.0);
  float flow = 1.0;
  if (fx.x > 0.5) {
    flow = 0.75 + 0.35 * noise2(vec2(p.x * 9.0 - look.x * 14.0, fx.y * 19.0));
  }
  if (fx.x > 4.5) {
    float bend = (noise2(vec2(p.x * 11.0, fx.y * 19.0 + floor(look.x * 14.0) * 2.7)) - 0.5) * 1.3;
    across = clamp(1.0 - abs(p.y - bend) * 1.8, 0.0, 1.0);
  }
  float taper = mix(1.0, p.x, s.w);
  if (fx.z > 0.5) {
    flow = flow * step(fract(p.x * fx.w), 0.45);
  }
  float a = across * across * flow * taper * tint.w;
  float white = pow(across, 6.0) * look.y * taper * tint.w;
  return vec4(tint.rgb * a + vec3(white), a * look.w);
}
`;

const TYPES: Record<string, string> = { float: 'f32', vec2: 'vec2f', vec3: 'vec3f', vec4: 'vec4f' };

/** `SHARED` as WGSL: its functions' heads, its declarations and its vectors; the bodies' arithmetic is the same in both. */
export function toWgsl(glsl: string): string {
  return glsl
    .replace(/^(float|vec[234]) (\w+)\(([^)]*)\) \{/gm, (_, t: string, name: string, args: string) => {
      const list = args.split(',').map((a) => a.trim().split(' '));
      return `fn ${name}(${list.map(([ty, n]) => `${n}: ${TYPES[ty]}`).join(', ')}) -> ${TYPES[t]} {`;
    })
    .replace(/^(\s+)(float|vec[234]) (\w+) = /gm, (_, pad: string, t: string, name: string) => `${pad}var ${name}: ${TYPES[t]} = `)
    .replace(/\bvec([234])\(/g, 'vec$1f(');
}

export const FX_WGSL = /* wgsl */ `
struct FxView {
  // The view of places seen from the eye (relView.ts).
  viewProj: mat4x4f,
  // x: pixels a world unit at one unit's depth, y: 1 in perspective.
  scale: vec4f,
  eye: vec4f,
  forward: vec4f,
};
@group(0) @binding(0) var<uniform> view: FxView;
${toWgsl(SHARED)}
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
`;

/** The vertex stage of the ground (`air` false) or of what is over it, in GLSL: step by step as the WGSL's. */
export const fxGlslVs = (air: boolean): string => `#version 300 es
precision highp float;
layout(location = 0) in vec4 aAt;
layout(location = 1) in vec4 aDir;
layout(location = 2) in vec4 aSize;
layout(location = 3) in vec4 aTint;
layout(location = 4) in vec4 aFx;
uniform mat4 uViewProj;
uniform vec4 uScale;
uniform vec4 uEye;
uniform vec4 uForward;
out vec2 vP;
flat out vec4 vShape;
flat out vec4 vLook;
flat out vec4 vTint;
flat out vec4 vFx;
float pixelAt(vec3 q) {
  return mix(1.0, length(q), uScale.y) / uScale.x;
}
void main() {
  int i = gl_VertexID;
  vec2 c = vec2(i == 1 || i == 2 || i == 4 ? 1.0 : -1.0, i == 2 || i == 4 || i == 5 ? 1.0 : -1.0);
  vec3 near = aAt.xyz - uEye.xyz;
  vShape = vec4(aAt.w, aDir.w, aSize.x, aSize.y);
  vTint = aTint;
${
  air
    ? `  vLook = vec4(aSize.z, aSize.w, 0.0, aFx.z);
  vFx = vec4(aFx.xy, aFx.w, 1.0);
  vec3 nearQ;
  if (aAt.w > 3.5) {
    vec3 other = aDir.xyz - uEye.xyz;
    vec3 end = c.x > 0.0 ? other : near;
    vec3 along = aDir.xyz - aAt.xyz;
    vec3 toEye = mix(-uForward.xyz, -end, uScale.y);
    vec3 side = cross(along, toEye);
    float wide = max(aDir.w, aSize.x * pixelAt(end));
    nearQ = end + side / max(length(side), 1e-9) * c.y * wide;
    vP = vec2(c.x * 0.5 + 0.5, c.y);
    vFx.w = max(length(along) / pixelAt(0.5 * (near + other)) / 9.0, 1.0);
  } else {
    vec3 away = normalize(mix(uForward.xyz, near, uScale.y));
    vec3 up0 = abs(away.y) > 0.99 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
    vec3 right = normalize(cross(away, up0));
    vec3 up = cross(right, away);
    float wide = max(aDir.w, 3.0 * pixelAt(near));
    vec3 tall = aAt.w > 2.5 ? normalize(vec3(0.0, 1.0, 0.0) + up * smoothstep(0.5, 1.0, abs(away.y))) * (c.y * 0.5 + 0.5) * aSize.x : up * c.y * wide;
    float outBy = aAt.w < 1.5 ? min(aSize.x, 0.5 * length(near)) : 0.0;
    nearQ = near + right * c.x * wide + tall - away * outBy;
    vP = c;
  }
  gl_Position = uViewProj * vec4(nearQ, 1.0);`
    : `  vec2 ahead = vec2(aDir.x, aDir.z);
  vec2 mid = vec2(0.0);
  vec2 ext = vec2(aDir.w);
  if (aAt.w > 2.5) {
    mid = vec2(aDir.w * 0.5, 0.0);
    ext = vec2(aDir.w * 0.5, max(aSize.x, aSize.y));
  }
  vec2 q = mid + c * ext;
  vec3 on = near + vec3(ahead.x * q.x - ahead.y * q.y, 0.0, ahead.y * q.x + ahead.x * q.y);
  vec2 p = mid + c * (ext + vec2(min(2.0 * pixelAt(on), 0.5 * aDir.w)));
  vP = p;
  float reach = aDir.w * (aAt.w > 1.5 ? 0.5 : 1.0);
  vec3 heart = near + vec3(ahead.x, 0.0, ahead.y) * (aAt.w > 1.5 ? reach : 0.0);
  float within = smoothstep(0.65, 0.85, reach / max(length(heart), 1e-6));
  vLook = vec4(aSize.z, mix(aSize.w, min(aSize.w, 0.03), within), aFx.z, aDir.y);
  float px = aDir.w * (aAt.w > 2.5 ? 1.0 : 6.2831853) / pixelAt(near);
  float dashes = exp2(floor(log2(max(px / (aFx.w > 1.5 ? 7.0 : 12.0), 4.0)) + 0.5));
  vFx = vec4(aFx.xy, aFx.w, dashes);
  gl_Position = uViewProj * vec4(near.x + ahead.x * p.x - ahead.y * p.y, near.y, near.z + ahead.y * p.x + ahead.x * p.y, 1.0);`
}
}
`;

export const fxGlslFs = (air: boolean): string => `#version 300 es
precision highp float;
#define atan2(y, x) atan(y, x)
in vec2 vP;
flat in vec4 vShape;
flat in vec4 vLook;
flat in vec4 vTint;
flat in vec4 vFx;
layout(location = 0) out vec4 outColor;
${SHARED}
void main() {
${
  air
    ? '  outColor = airColour(vP, vShape, vLook, vTint, vFx);'
    : `  float d = edgeOf(vP, vShape);
  float w = max(length(vec2(dFdx(d), dFdy(d))), 1e-9);
  outColor = groundColour(vP, vShape, vLook, vTint, vFx, d, w);`
}
}
`;

/** The uniforms, for both languages: `out` is `FX_UNIFORM_FLOATS` long. */
export function fxUniforms(p: { viewProjRel: ArrayLike<number>; proj: ArrayLike<number>; height: number; cameraPos: ArrayLike<number>; cameraForward: ArrayLike<number>; perspective: boolean }, out: Float32Array): Float32Array {
  out.set(p.viewProjRel, 0);
  out[16] = (p.proj[5] * p.height) / 2;
  out[17] = p.perspective ? 1 : 0;
  for (let i = 0; i < 3; i++) {
    out[20 + i] = p.cameraPos[i];
    out[24 + i] = p.cameraForward[i];
  }
  return out;
}
