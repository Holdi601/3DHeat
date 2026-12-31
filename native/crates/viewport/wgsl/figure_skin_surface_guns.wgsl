
struct SceneUniforms {
  viewProj : mat4x4<f32>,
  camera   : vec4<f32>,
  cfg      : vec4<f32>,
  // The level's lanes of the shared scene uniform (MeshUniforms), not read here.
  level    : array<vec4<f32>, 8>,
  // The figures' follow cut (followCut.ts figureCutFor): its far end xyz, its radius there; 0: none.
  follow   : vec4<f32>,
};
@group(0) @binding(0) var<uniform> u : SceneUniforms;

fn followGap(p : vec3<f32>) -> f32 {
  if (u.follow.w == 0.0) { return 1e20; }
  let d = u.follow.xyz - u.camera.xyz;
  let q = p - u.camera.xyz;
  let t = dot(q, d) / max(dot(d, d), 1e-20);
  if ((t <= 0.0 && u.follow.w > 0.0) || t >= 1.0) { return 1e20; }
  let side = length(q - d * t) - select(-u.follow.w, u.follow.w * t, u.follow.w > 0.0);
  return side;
}
fn followAway(p : vec3<f32>) -> bool { return followGap(p) < 0.0; }
fn followEdge(p : vec3<f32>, span : f32) -> f32 {
  let g = followGap(p);
  return select(1.0 - smoothstep(0.0, 1.5, g / max(span, 1e-9)), 0.0, g < 0.0);
}

// The poses of figures moved by their own clips (figures/clipFigure.ts).
@group(0) @binding(1) var poses : texture_2d<f32>;
@group(1) @binding(0) var skinTex : texture_2d<f32>;
@group(1) @binding(1) var skinSampler : sampler;
// The surface atlas: normal x, y, roughness, metal (`figures/skinLayout.ts`).
@group(1) @binding(2) var surfaceTex : texture_2d<f32>;
struct TracksUniforms {
  viewProj : mat4x4<f32>,
  cam      : vec4<f32>,   // w: the playhead
};
@group(2) @binding(0) var<uniform> tracksU : TracksUniforms;
@group(2) @binding(1) var<storage, read> guns : array<u32>;

fn gunHalf(v : u32, sh : u32) -> f32 { return f32(i32(v << (16u - sh)) >> 16u) / 32767.0; }
fn gunFrom(i : u32, code : u32, t : f32) -> vec3<f32> {
  let none = vec3<f32>(0.0, -100.0, 0.0);
  if (code < 1u || i >= guns[0]) { return none; }
  let o = guns[1u + i];
  if (o == 0u) { return none; }
  var sec = 0u;
  if (code > 1000u) { sec = 1u; }
  let n = code - 1u - sec * 1000u;
  if (n >= guns[o + sec]) { return none; }
  let g = o + 2u + (sec * guns[o] + n) * 6u;
  let c = guns[g + 1u];
  if (c == 0u) { return none; }
  let b = u32(clamp(floor((t - bitcast<f32>(guns[g + 4u])) * bitcast<f32>(guns[g + 5u])), 0.0, f32(guns[g + 3u] - 1u)));
  var lo = max(1u, guns[guns[g + 2u] + b]) - 1u;
  var hi = min(c, guns[guns[g + 2u] + b + 1u] + 2u);
  loop {
    if (hi - lo <= 1u) { break; }
    let mid = (lo + hi) >> 1u;
    if (bitcast<f32>(guns[guns[g] + mid * 2u]) <= t) { lo = mid; } else { hi = mid; }
  }
  let a = guns[g] + lo * 2u;
  let z = guns[g] + min(c - 1u, lo + 1u) * 2u;
  let ta = bitcast<f32>(guns[a]);
  let tz = bitcast<f32>(guns[z]);
  var s = 0.0;
  if (tz > ta) { s = clamp((t - ta) / (tz - ta), 0.0, 1.0); }
  let wa = guns[a + 1u];
  let wz = guns[z + 1u];
  let yaw = mix(gunHalf(wa, 0u), gunHalf(wz, 0u), s) * 50.26548245743669;
  if ((wa >> 16u) == 32768u) { return vec3<f32>(yaw, none.y, 1.0); }
  let pa = gunHalf(wa, 16u);
  var pz = pa;
  if ((wz >> 16u) != 32768u) { pz = gunHalf(wz, 16u); }
  return vec3<f32>(yaw, mix(pa, pz, s) * 1.5707963267948966, 1.0);
}

struct FigureOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) colour : vec4<f32>,
  @location(1) world : vec3<f32>,
  @location(2) edge : vec3<f32>,
  @location(3) @interpolate(flat) solid : f32,
  @location(4) normal : vec3<f32>,
  @location(5) gloss : f32,
  @location(6) uv : vec2<f32>,
  // Whether the triangle is in the atlas, its cut-out threshold, its tint word; the team's colour.
  @location(7) @interpolate(flat) skin : vec3<f32>,
  @location(8) @interpolate(flat) team : vec3<f32>,
  // The figure's position from its origin, turned into the world (the surface maps' tangent frame). Here without them
  // too: both atlas variants have the same vertex shader, compiled once.
  @location(9) local : vec3<f32>,
};
// 0 every part, 1 the solid parts only, 2 the see-through ones only (SEE_THROUGH_BELOW): a constant of the pipeline.
override alphaPass : f32 = 0.0;

fn shadeFigure(base : vec3<f32>, n : vec3<f32>, gloss : f32) -> vec3<f32> {
  if (n.x == 0.0 && n.y == 0.0 && n.z == 0.0) { return min(vec3<f32>(1.0), base * 1.0); }
  let sun = max(0.0, dot(n, vec3<f32>(0.4561, 0.7906, 0.4358)));
  let h = 0.5 + 0.5 * n.y;
  let up = max(0.0, n.y);
  let sheen = gloss * (0.07 + 0.3 * up * up);
  let ground = vec3<f32>(0.27, 0.26, 0.25);
  let light = 0.06 + ground + (vec3<f32>(0.46, 0.48, 0.52) - ground) * h + vec3<f32>(0.82, 0.8, 0.76) * sun;
  let c = base * light + sheen * vec3<f32>(0.78, 0.88, 1.0);
  return min(c, vec3<f32>(0.7)) + 0.3 * (1.0 - exp(-max(c - vec3<f32>(0.7), vec3<f32>(0.0)) / 0.3));
}

// How skin-like a colour is (figures/tint.ts skinLike).
fn skinLike(c : vec3<f32>) -> f32 {
  if (c.x < c.y || c.y < c.z) { return 0.0; }
  let span = c.x - c.z;
  if (span <= 0.0001) { return 0.0; }
  let hu = (c.y - c.z) / span;
  let sa = span / max(c.x, 0.0001);
  return smoothstep(0.1, 0.2, hu) * (1.0 - smoothstep(0.75, 0.9, hu)) * smoothstep(0.1, 0.2, sa) * (1.0 - smoothstep(0.65, 0.8, sa)) * smoothstep(0.08, 0.15, c.x);
}
fn lookColour(own : vec3<f32>, team : vec3<f32>, tw : f32) -> vec3<f32> {
  var base = own;
  let bits = floor(tw);
  if (bits > 1.5) {
    let k = clamp(dot(own, vec3<f32>(0.299, 0.587, 0.114)) * 2.4, 0.45, 1.0);
    // A fraction on the word: how much of the team's colour (a person's team colour strength, personRig.ts).
    // A person's: skin-coloured texels spared by half (SKIN_SPARE).
    let wa = select(0.35, (tw - bits) * (1.0 - 0.5 * skinLike(own)), tw - bits > 0.004);
    base = mix(own, min(team * k, vec3<f32>(1.0)), vec3<f32>(wa));
  }
  if (bits - 2.0 * floor(bits * 0.5) > 0.5) { base = team * base; }
  return base;
}

fn edgeOf(code : f32) -> vec3<f32> {
  if (code < 0.5) { return vec3<f32>(1.0); }
  let c = u32(code - 0.5);
  let k = c % 3u;
  let m = c / 3u;
  let b = vec3<f32>(select(0.0, 1.0, k == 0u), select(0.0, 1.0, k == 1u), select(0.0, 1.0, k == 2u));
  return max(b, vec3<f32>(f32(m & 1u), f32((m >> 1u) & 1u), f32((m >> 2u) & 1u)));
}

fn edgeShade(e : vec3<f32>) -> f32 {
  let w = max(fwidth(e), vec3<f32>(1e-6));
  let px = e / w;
  let near = min(px.x, min(px.y, px.z));
  let across = mix(1.0 / w, vec3<f32>(1e6), step(vec3<f32>(0.999), e));
  let size = min(across.x, min(across.y, across.z));
  let line = (1.0 - smoothstep(0.35, 1.35, near)) * smoothstep(3.0, 9.0, size);
  return 1.0 - 0.5 * line;
}

// Every turn moves a place and its normal at once (columns 0 and 1): written out twice, the shader compiler takes twice as long.
fn personTurn(d : vec2<f32>, r : vec2<f32>) -> vec2<f32> { return vec2<f32>(d.x * r.x - d.y * r.y, d.x * r.y + d.y * r.x); }
// The two legs of personRig.ts legAt at once: the foot's way and height, the hip's height, the foot's own turn.
fn personLegs(psi : vec2<f32>, beta : f32, S : f32, lift : f32, R : f32, L : f32, run : f32) -> mat2x4<f32> {
  let half0 = beta * S * 0.5;
  let back = min(0.08 * L, 0.3 * half0);
  var fore : f32 = half0 - back;
  let aft = half0 + back;
  let over = sqrt(max(R * R - fore * fore, 0.0));
  let heel = min(0.03 * L, R - over);
  let low = over + heel;
  let toe = low - sqrt(max(R * R - aft * aft, 0.0));
  let foot = 0.08 * L;
  // On the ground.
  let xf = vec2<f32>(fore) - S * psi;
  let z = sqrt(max(vec2<f32>(R * R) - xf * xf, vec2<f32>(0.0)));
  let hip = min(vec2<f32>(low) + (0.4 - 0.7 * run) * max(z - vec2<f32>(low), vec2<f32>(0.0)), vec2<f32>(R));
  let e = max(hip - z, vec2<f32>(0.0));
  let bend = e * mix(vec2<f32>(-1.0 / (0.16 * L)), vec2<f32>(1.0 / (0.1 * L)), step(vec2<f32>(0.0), xf));
  // On its way to the next step.
  let q = (psi - vec2<f32>(beta)) / (1.0 - beta);
  let m = -S * (1.0 - beta);
  let q2 = q * q;
  let q3 = q2 * q;
  let way = 3.0 * q2 - 2.0 * q3;
  let xs = (way - vec2<f32>(1.0)) * aft + (q3 - 2.0 * q2 + q) * m + way * fore + (q3 - q2) * m;
  let su = sin(3.14159265 * q);
  let up = step(vec2<f32>(beta), psi);
  let x = mix(xf, xs, up);
  let y = mix(e, vec2<f32>(toe) + (heel - toe) * way + lift * su, up);
  let h = mix(hip, min(vec2<f32>(low) + 0.12 * L * su, vec2<f32>(R)), up) + vec2<f32>(foot);
  var t : vec2<f32> = mix(bend, vec2<f32>(-toe / (0.16 * L)) + (heel / (0.1 * L) + toe / (0.16 * L)) * way, up);
  return mat2x4<f32>(vec4<f32>(x.x, y.x, h.x, t.x), vec4<f32>(x.y, y.y, h.y, t.y));
}
fn personRotZ(o : mat2x3<f32>, c : vec2<f32>, a : f32, w : f32) -> mat2x3<f32> {
  let r = vec2<f32>(cos(a) - 1.0, sin(a)) * w;
  return o + mat2x3<f32>(vec3<f32>(personTurn(o[0].xy - c, r), 0.0), vec3<f32>(personTurn(o[1].xy, r), 0.0));
}
fn personRotX(o : mat2x3<f32>, c : vec2<f32>, a : f32, w : f32) -> mat2x3<f32> {
  let r = vec2<f32>(cos(a) - 1.0, sin(a)) * w;
  return o + mat2x3<f32>(vec3<f32>(0.0, personTurn(o[0].yz - c, r)), vec3<f32>(0.0, personTurn(o[1].yz, r)));
}
fn personRotY(o : mat2x3<f32>, c : vec2<f32>, a : f32, w : f32) -> mat2x3<f32> {
  let r = vec2<f32>(cos(a) - 1.0, sin(a)) * w;
  let d = personTurn(o[0].xz - c, r);
  let e = personTurn(o[1].xz, r);
  return o + mat2x3<f32>(vec3<f32>(d.x, 0.0, d.y), vec3<f32>(e.x, 0.0, e.y));
}
// `own`: a textured model's corner (in the atlas): only its paint (TINT_WASH) takes the team's colour (personTint, GLSL).
fn personTint(tw : f32, B : f32, own : bool) -> f32 {
  if (B < 8388607.5) { return tw; }
  let t = u32(B) & 3u;
  let bits = floor(tw);
  if (t == 3u || bits - 2.0 * floor(bits * 0.5) > 0.5) { return tw; }
  if (t == 0u) { return 0.0; }
  let hb = floor(bits * 0.5);
  if (own && hb - 2.0 * floor(hb * 0.5) < 0.5) { return tw; }
  return 2.0 + select(0.55, 0.3, t == 1u);
}
// The arm on a weapon (personRig.ts holdArm): two bones solved to the hand. What a direction moves by in the turn about k.
fn personArc(v : vec3<f32>, k : vec3<f32>, cs : f32) -> vec3<f32> {
  return v * (cs - 1.0) + cross(k, v) + k * (dot(k, v) / max(1e-3, 1.0 + cs));
}
fn personHoldArm(o : mat2x3<f32>, s : vec3<f32>, e : vec3<f32>, f : f32, side : f32, ahead : f32, lift : f32, wP : f32, wQ : f32) -> mat2x3<f32> {
  var fore : vec3<f32> = vec3<f32>(0.242353216, -0.969412864, 0.0387765146 * side);
  var g : vec3<f32> = e - s + f * vec3<f32>(personTurn(fore.xy, vec2<f32>(-0.323289567, 0.946300088)), fore.z);
  g = vec3<f32>(personTurn(g.xy, vec2<f32>(0.980066578, 0.198669331)), g.z);
  let h = personTurn(g.xz, vec2<f32>(0.852524522, -0.522687229 * side));
  var a : f32 = max(1e-3, length(e - s));
  let most = a + f - 0.004;
  var t : vec3<f32> = vec3<f32>(h.x, g.y + lift, select(h.y, -2.0 * s.z - h.y, side < 0.0));
  let easy = 0.9 * (a + f);
  if (side < 0.0) { t.x = max(min(t.x + ahead, sqrt(max(0.0, easy * easy - t.y * t.y - t.z * t.z))), min(t.x, 0.0)); }
  let l = max(1e-3, length(t));
  let d = clamp(l, abs(a - f) + 0.004, most);
  let u = t / l;
  let way = vec3<f32>(-0.25, -1.0, 0.35 * side);
  let n = way - u * dot(way, u);
  var c : f32 = clamp((a * a + d * d - f * f) / (2.0 * a * d), -1.0, 1.0);
  let eb = u * c + n * (sqrt(1.0 - c * c) / max(1e-3, length(n)));
  let was = (e - s) / a;
  let k = cross(was, eb);
  let cs = dot(was, eb);
  let m = o + mat2x3<f32>(personArc(o[0] - s, k, cs) * wP, personArc(o[1], k, cs) * wP);
  fore = fore + personArc(fore, k, cs);
  let to = (u * d - eb * a) / f;
  let k2 = cross(fore, to);
  let cs2 = dot(fore, to);
  return m + mat2x3<f32>(personArc(m[0] - s - eb * a, k2, cs2) * wQ, personArc(m[1], k2, cs2) * wQ);
}
fn personPose(p0 : mat2x3<f32>, A : f32, B : f32, C : f32, art0 : vec4<f32>, art1 : vec4<f32>, art2 : vec4<f32>) -> mat2x3<f32> {
  // No words (a renderer pass that knows nothing of people): as built.
  if (A < 4095.5 && B < 8388607.5) { return p0; }
  let P = art0.yzw;
  let Q = art1.xyz;
  let limb = floor(art1.w + 0.0005);
  if (limb < 0.5) { return p0; }
  let wQ = clamp((art1.w - limb) / 0.99, 0.0, 1.0);
  let wP = art2.x;
  let L = max(floor(-art2.y) / 1000.0, 0.05);
  let a0 = select(0.0, A - 4096.0, A > 4095.5);
  let ai = floor(a0);
  let phase = a0 - ai;
  let v = (ai - 256.0 * floor(ai / 256.0)) / 16.0;
  var lean : f32 = 0.0;
  var aim : f32 = 0.0;
  var pr : f32 = 0.0;
  var act : i32 = 0i;
  if (B > 8388607.5) {
    let b = u32(B) - 8388608u;
    lean = f32((b >> 2u) & 31u) / 15.0 - 1.0;
    aim = (f32((b >> 7u) & 127u) - 63.0) * 0.024933275;
    act = i32((b >> 14u) & 7u);
    pr = f32((b >> 17u) & 63u) / 63.0;
  }
  var reach : i32 = 0i;
  var stance : f32 = 0.0;
  var side : f32 = 1.0;
  var legs : f32 = 0.0;
  var air : f32 = 0.0;
  var seat : i32 = -1i;
  if (C > 8388607.5) {
    let c = u32(C) - 8388608u;
    stance = f32(c & 255u) / 127.0;
    if (((c >> 10u) & 1u) == 1u) { side = -1.0; }
    legs = (f32((c >> 11u) & 127u) - 63.0) / 63.0 * 1.57079633;
    air = f32((c >> 18u) & 7u) / 7.0;
    reach = i32(4u * ((c >> 8u) & 3u) + ((c >> 21u) & 3u));
    // Sits (personRig.ts sitWord): the seat in the air's bits.
    if ((c & 255u) == 255u) {
      seat = min(i32((c >> 18u) & 7u), 4i);
      stance = 0.0;
      air = 0.0;
      side = 1.0;
    }
  }
  let lie = clamp(stance - 1.0, 0.0, 1.0);
  let up = 1.0 - lie;
  var crouch : f32 = select(up, stance, stance <= 1.0);
  if (act == 3) { crouch = max(crouch, pr * up); }
  // The weapon state in whole 63rds, EMPTY_HANDS over it where the hands hold no item (personRig.ts itemAway).
  // A shot carries the state it is fired from, a reload has the weapon before the chest (firePart).
  let raw = i32(floor(pr * 63.0 + 0.5));
  // A throw or a slash (personRig.ts SWING, swingTurn).
  let swings = act == 1 && raw >= 40i;
  let sw = (f32(raw - 40i) + 0.5) / 24.0;
  let swing = select(0.0, (1.3 * smoothstep(0.0, 0.4, sw) - 1.9 * smoothstep(0.4, 0.58, sw) + 0.6 * smoothstep(0.62, 1.0, sw)) * up, swings);
  let wraw = select(select(select(0i, 1i, act == 2), select(raw >> 3u, 7i, swings), act == 1), raw, act == 7);
  if (act == 1) { pr = select(f32(raw & 7i) / 7.0, 1.0, swings); }
  if (act == 7 && wraw < 16i && (wraw & 7i) == 6i) { crouch = max(crouch, up); }
  // Killed: over backwards from standing or kneeling; who lies stays lying.
  let fall = select(0.0, pr * up, act == 5);
  let alive = select(1.0, 1.0 - pr, act == 5);
  let vn = v / L;
  let run = smoothstep(1.8, 3.6, vn);
  let S = select(0.0, L * (1.0 + 0.43 * max(vn, 0.5)) * min(1.0, vn / 0.5) * up, v > 0.0);
  let beta = min(0.62 - 0.24 * run, 1.0 * L / max(S, 1e-4));
  let lift = L * (0.1 + 0.18 * run) * min(1.0, vn / 0.5) * up;
  let R = 0.915 * L;
  let both = personLegs(vec2<f32>(phase, fract(phase + 0.5)), beta, S, lift, R, L, run);
  var fl : vec4<f32> = both[0];
  var fr : vec4<f32> = both[1];
  // In the air one knee up, the other leg behind; crouched and still one foot before the other.
  air = air * up * alive;
  let apart = 0.2 * L * max(crouch, 0.35 * up) * (1.0 - min(1.0, vn / 0.5)) * (1.0 - air);
  fl = mix(fl, vec4<f32>(0.12, 0.3, 1.0, 0.0) * L, air) + vec4<f32>(apart, 0.0, 0.0, 0.0);
  fr = mix(fr, vec4<f32>(-0.18, 0.16, 1.0, 0.0) * L, air) - vec4<f32>(apart, 0.0, 0.0, 0.0);
  // On a ladder (personRig.ts climbArms): a hand and the other foot up in turn.
  let climb = select(0.0, min(1.0, f32(raw) / 62.0) * up, act == 6 && raw < 63i);
  let turn = sin(6.28318531 * phase);
  fl = mix(fl, vec4<f32>(0.24, 0.2 + 0.2 * turn, 1.0, 0.0) * L, climb);
  fr = mix(fr, vec4<f32>(0.24, 0.2 - 0.2 * turn, 1.0, 0.0) * L, climb);
  fl.w *= 1.0 - crouch;
  fr.w *= 1.0 - crouch;
  // In a seat: both feet before them on its floor (personRig.ts SIT).
  var sitLegs : vec3<f32> = vec3<f32>(0.0);
  var sitArms : vec3<f32> = vec3<f32>(0.0);
  if (alive < 1.0) { seat = -1i; }
  if (seat >= 0) {
    if (seat == 0) { sitLegs = vec3<f32>(0.5, 0.52, 0.04); sitArms = vec3<f32>(0.95, 0.3, 0.12); }
    if (seat == 1) { sitLegs = vec3<f32>(0.5, 0.52, 0.04); sitArms = vec3<f32>(0.95, 0.3, 0.12); }
    if (seat == 2) { sitLegs = vec3<f32>(0.7, 0.44, 0.14); sitArms = vec3<f32>(0.7, 0.85, 0.15); }
    if (seat == 3) { sitLegs = vec3<f32>(0.5, 0.52, 0.0); sitArms = vec3<f32>(1.0, 0.75, 0.25); }
    if (seat == 4) { sitLegs = vec3<f32>(0.5, 0.52, 0.04); sitArms = vec3<f32>(0.95, 0.3, 0.12); }
    fl = vec4<f32>(sitLegs.x * L, 0.0, 0.0, 0.0);
    fr = fl;
  }
  let standY = min(0.995 * L, min(fl.z, fr.z)) - crouch * (0.4 - 0.1 * min(1.0, vn / 0.5)) * L;
  let hipY = select(standY, sitLegs.y * L, seat >= 0);
  aim *= alive;
  let holds = abs(limb - 1.0) < 0.5 || (limb > 6.5 && limb < 7.5);
  var tau : f32 = select(0.0, clamp(0.5 * aim, -0.6, 0.6) * up, holds) - crouch * 0.35 * alive + 0.012 * sin(1.9 * u.camera.w + 6.283 * phase) * alive + select(0.0, 0.3 * lie, side > 0.0) - 0.12 * run * up * alive;
  tau += sitLegs.z;
  var roll : f32 = lean * 0.436332313 * alive;
  var hold : f32 = 0.0;
  var nod : f32 = 0.0;
  let sp = sin(3.14159265 * pr);
  if (act == 1) {
    tau += 0.03 * (1.0 - pr);
    hold = 0.06 * (1.0 - pr);
  }
  if (act == 2) {
    hold = -0.45 * sp;
    roll += 0.12 * sp;
  }
  if (act == 3) {
    tau -= 0.45 * pr;
    hold = -0.5 * pr;
    nod = -0.4 * pr;
  }
  // How the hands hold the weapon: its state is the progress (personRig.ts WEAPON, WEAPON_HOLD).
  // On the way from the ready to another (WEAPON_WAY): that one and the share.
  let way = wraw - 16i;
  let wcode = select(min(wraw & 7i, 7i), 1i, way >= 0i);
  let wto = select(select(select(3i, 2i, way < 32i), 4i, way < 16i), 0i, way < 0i);
  let wm = select((f32(way & 15i) + 0.5) / 16.0, 0.0, way < 0i);
  if (act == 7 || act == 1) { hold += mix(select(select(select(select(0.0, -1.3, wcode == 6), -1.3, wcode == 5), 0.8, wcode == 3), -0.6, wcode == 2), select(select(select(select(0.0, -1.3, wto == 6), -1.3, wto == 5), 0.8, wto == 3), -0.6, wto == 2), wm) * up + swing; }
  // What the eyes and the weapon turn by to stay on the aim, whatever the body under them does.
  let level = (aim - tau) * alive + side * lie * 1.57079633;
  // The sights at the eye: arms and weapon higher.
  let ads = 0.12 * (select(select(0.0, wm, wto == 4), 1.0, wcode == 4));
  var o : mat2x3<f32> = p0;
  // What all of a person's parts share, once: turned about Q and P, then the upper body about the hips.
  var aQ : f32 = 0.0;
  var aP : f32 = 0.0;
  var aX : f32 = 0.0;
  var aY : f32 = 0.0;
  var wT : f32 = 1.0;
  var waist : vec3<f32> = vec3<f32>(0.0, 1.25 * L, 0.0);
  let leg = limb > 1.5 && limb < 3.5;
  let arm = limb > 3.5 && limb < 5.5;
  let left = limb < (select(4.5, 2.5, leg));
  var kw : f32 = 0.0;
  if (leg) {
    let f = select(fr, fl, left);
    // Lying: the legs a little apart, drawn up in turn while crawling.
    let s = select(1.0, -1.0, left);
    let crawl = lie * (0.1 + min(1.0, vn / 0.3) * (0.25 + 0.25 * sin(6.28318531 * phase + (select(3.14159265, 0.0, left)))));
    o = personRotX(o, Q.yz, s * 1.4 * (crawl - 0.1 * lie), wQ);
    o = personRotX(o, P.yz, -s * crawl, wP);
    let ty = f.y + 0.08 * L - hipY;
    let d = clamp(length(vec2<f32>(f.x, ty)), 0.05 * L, R);
    let la = max(0.02 * L, length(vec2<f32>(Q.x - P.x, P.y - Q.y)));
    let lb = max(0.02 * L, 0.92 * L - (P.y - Q.y));
    let th1 = atan2(f.x, -ty) + acos(clamp((la * la + d * d - lb * lb) / (2.0 * la * d), -1.0, 1.0));
    let K = acos(clamp((la * la + lb * lb - d * d) / (2.0 * la * lb), -1.0, 1.0));
    let th2 = th1 - (3.14159265 - K);
    let th1r = atan2(Q.x - P.x, P.y - Q.y);
    // The foot flat on the ground as far as an ankle goes.
    let was = o[1];
    o = personRotZ(o, vec2<f32>(Q.x, 0.08 * L), (f.w - clamp(th2, -0.75, 0.35)) * up, 1.0 - smoothstep(0.07 * L, 0.11 * L, p0[0].y));
    o = mat2x3<f32>(o[0], was);
    aQ = th2 - th1 + th1r;
    aP = th1 - th1r;
    // The legs the way they walk.
    aY = legs * up * alive;
    wT = 0.0;
  } else if (arm) {
    let xo = select(fl.x - apart, fr.x + apart, left);
    aQ = 0.12 + 0.9 * run * up + 0.5 * lie;
    aP = 0.9 * atan2(xo, L) * (1.0 - 0.5 * crouch) + 0.6 * air + (select(2.4, 0.3, side < 0.0)) * lie;
    // Hands up, or bound behind the back (personRig.ts ARMS_UP, ARMS_BOUND).
    let arms = select(vec3<f32>(0.15, -0.45, 0.22), vec3<f32>(0.75, 2.5, 0.35), act == 4);
    let k = select(select(0.0, pr * alive, act == 6 && raw > 62), pr * up * alive, act == 4);
    aQ = mix(aQ, arms.x, k);
    aP = mix(aP, arms.y, k);
    let high = 0.5 + (select(0.5, -0.5, left)) * turn;
    aQ = mix(aQ, 1.2 - 0.8 * high, climb);
    aP = mix(aP, 0.9 + 1.6 * high, climb);
    // Holding the weapon (personRig.ts WEAPON_ARMS): the arms before the chest, the hands in together.
    kw = select(0.0, up * alive, (wcode == 1 || wcode == 2 || wcode == 3 || wcode == 4 || wcode == 6 || wcode == 7) && !(wcode == 7 && left));
    let cower = select(0.0, kw, wcode == 6);
    kw -= cower;
    aQ = mix(aQ, 1.55, cower);
    aP = mix(aP, 1.68, cower);
    aX = (select(1.0, -1.0, left)) * arms.z * k;
    aY = (select(-1.0, 1.0, left)) * 1.0 * cower;
    if (seat >= 0 && kw <= 0.0) {
      aQ = sitArms.x;
      aP = sitArms.y;
      aY = select(-1.0, 1.0, left) * sitArms.z;
    }
  } else {
    let item = limb > 7.5;
    // A held item the hands do not hold now: all of it at one point, drawn as nothing.
    if (item && (act == 4 || act == 6 || (act == 7 && wraw < 16 && (wraw >= 8 || wcode == 5 || wcode == 6)))) { o = mat2x3<f32>(Q, o[1]); }
    if (item) { o = mat2x3<f32>(o[0] + vec3<f32>(0.0, ads, 0.0), o[1]); }
    aQ = select(clamp(level, -0.8, 1.1) + nod, level + hold, limb > 6.5);
    // An item leans with the arms on it.
    if (!item) { waist = P; }
    wT = wP;
  }
  o = personRotZ(o, Q.xy, aQ, wQ);
  o = personRotZ(o, P.xy, aP, wP);
  o = personRotX(o, P.yz, aX, wP);
  o = personRotY(o, P.xz, aY, wP);
  if (kw > 0.0) {
    // Arms and weapon turned as one; reloading the left hand goes down for the magazine and back.
    var held : mat2x3<f32> = personHoldArm(p0, P, Q, 2.0 * L * fract(-art2.y), select(1.0, -1.0, left), select(0.0, f32(reach) * 0.026, left), ads - (select(0.0, 0.2 * sp, left && act == 2)), wP, wQ);
    held = personRotZ(held, P.xy, level + hold, wP);
    o = mat2x3<f32>(mix(o[0], held[0], kw), mix(o[1], held[1], kw));
  }
  o = personRotZ(o, waist.xy, tau, wT);
  o = personRotX(o, waist.yz, roll, wT);
  // Lying down: over the feet onto the belly or the back, the hips staying where the person is; killed: over backwards.
  o = personRotZ(mat2x3<f32>(o[0] + vec3<f32>(0.0, hipY - L, 0.0), o[1]), vec2<f32>(0.0), -side * 1.57079633 * lie + 1.45 * fall, 1.0);
  return mat2x3<f32>(o[0] + vec3<f32>(-side * sin(1.57079633 * lie) * hipY, (0.15 * lie + 0.12 * fall) * L, 0.0), o[1]);
}

// A place or a direction from the trunnion with the gun raised in the plane of d and up.
fn raisedBy(w : vec3<f32>, d : vec3<f32>, c : f32, s : f32) -> vec3<f32> {
  let along = dot(w, d);
  return w + d * (along * (c - 1.0) - w.y * s) + vec3<f32>(0.0, along * s + w.y * (c - 1.0), 0.0);
}
fn spunBy(w : vec3<f32>, k : vec3<f32>, c : f32, s : f32) -> vec3<f32> {
  return w * c + cross(k, w) * s + k * (dot(k, w) * (1.0 - c));
}
fn articulate(v : mat2x3<f32>, yaw : f32, pitch0 : f32, stance : f32, art0 : vec4<f32>, art1 : vec4<f32>, art2 : vec4<f32>) -> mat2x3<f32> {
  let kind = art0.x;
  if (kind > 5.5) { return personPose(v, yaw, pitch0, stance, art0, art1, art2); }
  // Landing gear up (GEAR_UP off the slot): a gear part folds into its pivot.
  let gearUp = pitch0 < -250.0 && pitch0 > -999.0;
  let pitch = pitch0 + (select(0.0, 200.0, gearUp));
  var o : mat2x3<f32> = v;
  if (kind > 4.5) {
    if (gearUp) { o = mat2x3<f32>(art0.yzw, v[1]); }
    return o;
  }
  if (kind > 3.5) {
    // A propeller or rotor: turned about its shaft by the clock, at the power the gun elevation slot carries.
    let power = select(1.0, clamp((-101.0 - pitch) / 98.0, 0.0, 1.0), pitch < -100.5);
    var a : f32 = u.camera.w * art1.w * power;
    return mat2x3<f32>(art0.yzw + spunBy(v[0] - art0.yzw, art1.xyz, cos(a), sin(a)), spunBy(v[1], art1.xyz, cos(a), sin(a)));
  }
  if (kind >= 1.5 && pitch > -50.0) {
    let d = vec3<f32>(cos(art1.w), 0.0, sin(art1.w));
    var a : f32 = pitch - art2.x;
    o = mat2x3<f32>(art1.xyz + raisedBy(v[0] - art1.xyz, d, cos(a), sin(a)), raisedBy(v[1], d, cos(a), sin(a)));
  }
  return personRotY(o, art0.yz, yaw - art0.w, select(0.0, 1.0, kind > 0.5 && kind < 2.5));
}

fn poseRow(joint : f32, row : f32) -> vec4<f32> {
  let i = u32(joint);
  return textureLoad(poses, vec2<u32>((i % 512u) * 3u + u32(row), i / 512u), 0);
}
fn clipRow(base : f32, key : f32, n : f32, j : f32, row : f32) -> vec4<f32> {
  let k = floor(key);
  return mix(poseRow(base + k * n + j, row), poseRow(base + (k + 1.0) * n + j, row), key - k);
}
fn clipJoint(j : f32, w : f32, up : vec3<f32>, yaw : f32, share : vec2<f32>, n : f32) -> mat3x4<f32> {
  if (w <= 0.0) { return mat3x4<f32>(vec4<f32>(0.0), vec4<f32>(0.0), vec4<f32>(0.0)); }
  let base = up.x - 8388608.0;
  var a : vec4<f32> = clipRow(base, yaw, n, j, 0.0);
  var b : vec4<f32> = clipRow(base, yaw, n, j, 1.0);
  var c : vec4<f32> = clipRow(base, yaw, n, j, 2.0);
  if (share.x > 0.0) {
    a = mix(a, clipRow(base, up.y, n, j, 0.0), share.x);
    b = mix(b, clipRow(base, up.y, n, j, 1.0), share.x);
    c = mix(c, clipRow(base, up.y, n, j, 2.0), share.x);
  }
  if (share.y > 0.0) {
    let d = clipRow(base, up.z, n, j, 0.0);
    // Zeros: that clip leaves this joint alone.
    if (dot(d.xyz, d.xyz) > 0.0) {
      a = mix(a, d, share.y);
      b = mix(b, clipRow(base, up.z, n, j, 1.0), share.y);
      c = mix(c, clipRow(base, up.z, n, j, 2.0), share.y);
    }
  }
  return mat3x4<f32>(a * w, b * w, c * w);
}
// A place and its normal (columns 0 and 1), as the people's own pose has them.
fn clipPose(v : mat2x3<f32>, up : vec3<f32>, yaw : f32, word : f32, art0 : vec4<f32>, art1 : vec4<f32>) -> mat2x3<f32> {
  let s = word - 8388608.0;
  let hi = floor(s / 4096.0);
  let share = vec2<f32>(floor(s / 4.0) - 1024.0 * hi, hi) / 1023.0;
  let n = art0.w;
  let j1 = floor(art0.y / 4096.0);
  let j3 = floor(art0.z / 4096.0);
  let m = clipJoint(art0.y - 4096.0 * j1, art1.x, up, yaw, share, n) + clipJoint(j1, art1.y, up, yaw, share, n)
    + clipJoint(art0.z - 4096.0 * j3, art1.z, up, yaw, share, n) + clipJoint(j3, art1.w, up, yaw, share, n);
  let p = vec4<f32>(v[0], 1.0);
  return mat2x3<f32>(vec3<f32>(dot(m[0], p), dot(m[1], p), dot(m[2], p)), vec3<f32>(dot(m[0].xyz, v[1]), dot(m[1].xyz, v[1]), dot(m[2].xyz, v[1])));
}

fn surfaceNormal(n : vec3<f32>, dp1 : vec3<f32>, dp2 : vec3<f32>, duv1 : vec2<f32>, duv2 : vec2<f32>, xy : vec2<f32>, scale : f32) -> vec3<f32> {
  // dP/du and dP/dv from the two pixel steps (their scale does not matter), turned with the texture's own
  // handedness (a mirrored half of a model), laid into the surface.
  let det = duv1.x * duv2.y - duv2.x * duv1.y;
  if (det == 0.0) { return n; }
  let sg = sign(det);
  var t = (dp1 * duv2.y - dp2 * duv1.y) * sg;
  var b = (dp2 * duv1.x - dp1 * duv2.x) * sg;
  t = t - n * dot(n, t);
  b = b - n * dot(n, b);
  let tl = length(t);
  let bl = length(b);
  if (tl < 1e-30 || bl < 1e-30) { return n; }
  let c = xy * 2.0 - vec2<f32>(1.0);
  let z = sqrt(max(0.0, 1.0 - dot(c, c)));
  let k = c * scale;
  // +Y of the map is up in the image, the texture's v runs down: the bitangent is along -v.
  let p = t * (k.x / tl) - b * (k.y / bl) + n * z;
  let l = length(p);
  if (l < 1e-6) { return n; }
  return p / l;
}

fn surfaceSpecular(base : vec3<f32>, n : vec3<f32>, v : vec3<f32>, l : vec3<f32>, rough : f32, metal : f32, sunCol : vec3<f32>, sky : vec3<f32>, ground : vec3<f32>, ao : f32) -> vec3<f32> {
  let r = clamp(rough, 0.12, 1.0);
  let f0 = mix(vec3<f32>(0.04), base, clamp(metal, 0.0, 1.0));
  let h = normalize(l + v);
  let nl = max(dot(n, l), 0.0);
  let nh = max(dot(n, h), 0.0);
  let lh = max(dot(l, h), 0.0);
  let a = r * r;
  let a2 = a * a;
  let d = nh * nh * (a2 - 1.0) + 1.0;
  let spec = min(a2 / (3.14159265 * d * d) * nl * 0.25 / max(lh * lh, 0.05), 6.0);
  let nv = clamp(dot(n, v), 0.0, 1.0);
  let sharp = (1.0 - r) * (1.0 - r);
  let fres = f0 + (vec3<f32>(1.0) - f0) * (pow(1.0 - nv, 5.0) * sharp);
  let rd = reflect(-v, n);
  let env = mix(ground, sky, 0.5 + 0.5 * clamp(rd.y, -1.0, 1.0)) * (1.5 * (1.0 - 0.5 * r));
  return f0 * sunCol * spec + fres * env * ao;
}

fn surfaceLight(base : vec3<f32>, n : vec3<f32>, v : vec3<f32>, l : vec3<f32>, rough : f32, metal : f32, ao : f32, sunCol : vec3<f32>, sky : vec3<f32>, ground : vec3<f32>, ambient : f32) -> vec3<f32> {
  let nl = max(dot(n, l), 0.0);
  let hemi = vec3<f32>(ambient) + ground + (sky - ground) * (0.5 + 0.5 * n.y);
  let m = clamp(metal, 0.0, 1.0);
  let diffuse = base * (1.0 - m) * (hemi * ao + sunCol * nl);
  return diffuse + surfaceSpecular(base, n, v, l, rough, m, sunCol, sky, ground, ao);
}

fn shadeSurface(base : vec3<f32>, n : vec3<f32>, v : vec3<f32>, surf : vec4<f32>, gloss : f32) -> vec3<f32> {
  let up = max(0.0, n.y);
  let ground = vec3<f32>(0.27, 0.26, 0.25);
  var c = surfaceLight(base, n, v, vec3<f32>(0.4561, 0.7906, 0.4358), surf.z, surf.w, 1.0, vec3<f32>(0.82, 0.8, 0.76), vec3<f32>(0.46, 0.48, 0.52), ground, 0.06);
  c = c + gloss * (0.07 + 0.3 * up * up) * vec3<f32>(0.78, 0.88, 1.0);
  return min(c, vec3<f32>(0.7)) + 0.3 * (1.0 - exp(-max(c - vec3<f32>(0.7), vec3<f32>(0.0)) / 0.3));
}
@vertex
fn vsFigure(
  @location(0) position : vec3<f32>,
  @location(1) colour : vec4<f32>,
  @location(2) normal : vec4<f32>,
  @location(3) tint : f32,
  @location(4) origin : vec4<f32>,
  @location(5) forward : vec4<f32>,
  @location(6) upAxis : vec4<f32>,
  @location(7) team : vec4<f32>,
  @location(8) art0 : vec4<f32>,
  @location(9) art1 : vec4<f32>,
  @location(10) art2 : vec4<f32>,
) -> FigureOut {
  var out : FigureOut;
  // Not drawn: a dart's vertex of another domain's shape (`symbols/darts.ts`).
  var dom = 0.0;
  if (team.w <= -999.5) { dom = f32((u32(-team.w - 999.5) >> 16u) & 15u); }
  dom = max(dom, 1.0);
  if (origin.w <= 0.0 || (art2.y > 0.5 && abs(art2.y - 1.0 - dom) > 0.5)) {
    out.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.colour = vec4<f32>(0.0);
    out.world = vec3<f32>(0.0);
    out.edge = vec3<f32>(1.0);
    out.solid = 1.0;
    out.normal = vec3<f32>(0.0);
    out.gloss = 0.0;
    out.uv = vec2<f32>(0.0);
    out.skin = vec3<f32>(0.0);
    out.team = vec3<f32>(0.0);
    out.local = vec3<f32>(0.0);
    return out;
  }
  let f = forward.xyz;
  // A person's stance word in place of its up axis's x (figures/personRig.ts): its up is up.
  let stance = select(0.0, upAxis.x, upAxis.x > 8388607.5);
  let up = select(upAxis.xyz, vec3<f32>(0.0, 1.0, 0.0), stance > 0.0);
  let r = cross(f, up);
  var yaw = upAxis.w;
  var elev = team.w;
  // Its turrets have rows of their own (`gpuTracks/guns.ts`): the slot names the track; each as built where nothing is read for it.
  if (yaw < -999.5) {
    let gun = gunFrom(u32(-999.5 - yaw), u32(max(0.0, -art2.y) + 0.5), tracksU.cam.w);
    yaw = art0.w + gun.x;
    if (art0.x < 3.5) { elev = gun.y; }
  }
  var at = mat2x3<f32>(position, normal.xyz);
  if (art0.x > 6.5) { at = clipPose(at, upAxis.xyz, yaw, elev, art0, art1); }
  else { at = articulate(at, yaw, elev, stance, art0, art1, art2); }
  let p = at[0] * origin.w;
  let an = at[1];
  let local = f * p.x + up * p.y + r * p.z;
  let world = origin.xyz + local;
  out.local = local;
  let n = f * an.x + up * an.y + r * an.z;
  var tw = tint - 8.0 * floor(tint / 8.0);
  if (art0.x > 5.5) { tw = personTint(tw, team.w, art2.w < -0.5); }
  // The place in the atlas: -(1 + x * 4096 + y), 12 bits an axis (figures/skinLayout.ts packSkinUv).
  let q = max(-art2.w - 1.0, 0.0);
  let qx = floor(q / 4096.0);
  out.uv = vec2<f32>(qx, q - qx * 4096.0) / 4095.0;
  out.skin = vec3<f32>(select(0.0, 1.0, art2.w < -0.5), floor(tint / 8.0) / 255.0, tw);
  out.team = team.rgb;
  out.normal = n;
  out.gloss = normal.w;
  out.colour = vec4<f32>(colour.rgb, colour.a * forward.w);
  out.world = world;
  out.edge = edgeOf(art2.z);
  out.solid = select(0.0, 1.0, colour.a >= 0.995);
  out.pos = u.viewProj * vec4<f32>(world - u.camera.xyz, 1.0);
  return out;
}

@fragment
fn fsFigure(in : FigureOut) -> @location(0) vec4<f32> {
  // Sampled before anything is left out, in uniform control flow.
  let tex = textureSample(skinTex, skinSampler, in.uv);
  let k = edgeShade(in.edge);
  let duv1 = dpdx(in.uv);
  let duv2 = dpdy(in.uv);
  let dp1 = dpdx(in.local);
  let dp2 = dpdy(in.local);
  if (alphaPass > 0.5 && (alphaPass < 1.5) != (in.solid > 0.5)) { discard; }
  if (followAway(in.world)) { discard; }
  let inAtlas = in.skin.x > 0.5;
  if (inAtlas && tex.a < in.skin.y) { discard; }
  let own = select(in.colour.rgb, tex.rgb, inAtlas);
  var base = lookColour(own, in.team, in.skin.z);
  if (in.team.r < 0.0) { base = -in.team * (0.55 + 0.9 * dot(own, vec3<f32>(0.299, 0.587, 0.114))); }
  let nl = length(in.normal);
  var nn = vec3<f32>(0.0);
  if (nl > 1e-6) { nn = in.normal / nl; }
  var lit = shadeFigure(base, nn, in.gloss);
  // Surface maps where the figure is near enough to show them (SURFACE_FOOT), faded in: no read past that.
  let ts = vec2<f32>(textureDimensions(surfaceTex));
  let foot = max(length(duv1 * ts), length(duv2 * ts));
  var w = 0.0;
  if (inAtlas && nl > 1e-6) { w = 1.0 - smoothstep(4.0, 8.0, foot); }
  if (w > 0.0) {
    let sm = textureSampleGrad(surfaceTex, skinSampler, in.uv, duv1, duv2);
    let sn = surfaceNormal(nn, dp1, dp2, duv1, duv2, sm.xy, 1.0);
    lit = mix(lit, shadeSurface(base, sn, normalize(u.camera.xyz - in.world), sm, in.gloss), vec3<f32>(w));
  }
  let a = in.colour.a * select(1.0, tex.a, inAtlas && in.solid < 0.5);
  let d = distance(in.world, u.camera.xyz);
  let fade = 1.0 - smoothstep(u.cfg.x, u.cfg.y, d);
  if (fade <= 0.001) { discard; }
  return vec4<f32>(lit * k, a * fade);
}
