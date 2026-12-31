
struct U {
  viewProj : mat4x4<f32>,
  cam : vec4<f32>,
  px : vec4<f32>,
  lod : vec4<f32>,
  // The place shader's own, then whose events are drawn (z).
  rest : array<vec4<f32>, 5>,
  ev : vec4<f32>,
  cutLo : vec4<f32>,
  cutHi : vec4<f32>,
  cutSlab : vec4<f32>,
};
@group(0) @binding(0) var<uniform> u : U;
@group(0) @binding(1) var<storage, read> vis : array<u32>;

fn cutAway(p : vec3<f32>) -> bool {
  if (any(p < u.cutLo.xyz) || any(p > u.cutHi.xyz)) { return true; }
  if (u.cutHi.w < 0.5) { return false; }
  let s = dot(p.xz, u.cutSlab.xy);
  return s < u.cutSlab.z || s > u.cutSlab.w;
}

struct EventOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) colour : vec4<f32>,
  @location(1) disc : vec3<f32>,
  @location(2) world : vec3<f32>,
};
fn pxAt(p : vec3<f32>) -> f32 {
  if (u.px.x > 0.0) { return distance(p, u.cam.xyz) / u.px.x; }
  return u.px.y;
}
// Whether a track is shown: all are (writeTracksUniform, word 37), or its bit says so.
fn SHOWN(i : u32) -> bool {
  return bitcast<u32>(u.rest[2].y) == 1u || ((vis[i >> 5u] >> (i & 31u)) & 1u) == 1u;
}
fn EMIT(p : vec3<f32>, colour : vec4<f32>, disc : vec3<f32>) -> EventOut {
  return EventOut(u.viewProj * vec4<f32>(p, 1.0), colour, disc, p);
}
@vertex
fn vsEvent(@builtin(vertex_index) vid : u32, @location(0) eo : vec4<f32>, @location(1) ee : vec4<f32>, @location(2) ek : vec4<f32>) -> EventOut {
  let NONE = EventOut(vec4<f32>(2.0, 2.0, 2.0, 1.0), vec4<f32>(0.0), vec3<f32>(0.0), vec3<f32>(0.0));
  let cam = u.cam;
  let units = u.lod.x;
  let size = u.lod.y;
  let scope = u.ev.z;
  // Another match's than the one shown (-1: all are).
  let whose = floor(scope);
  if (whose > -0.5 && abs(ek.z - whose) > 0.5) { return NONE; }
  // The fraction: the shots and their flashes alone, the explosions alone, or neither (EVENT_PART). A hit's flash stays.
  let part = scope - whose;
  let round = ek.x > 12.5 && ek.x < 13.5;
  let burst = ek.x > 8.5 && ek.x < 12.5;
  if (burst && ((part > 0.1 && part < 0.4) || part > 0.6)) { return NONE; }
  if (part > 0.4 && (round || ek.x < 8.5)) { return NONE; }
  // A hit goes with the unit it struck: not shown, no hit; and a round with who fired it too.
  if (ek.w > 0.5 && !SHOWN(u32(ek.w) - 1u)) { return NONE; }
  if (round && ek.y > 0.5 && !SHOWN(u32(ek.y) - 1u)) { return NONE; }
  let age = cam.w - eo.w;
  let kind = ek.x;
  let q = vid / 6u;
  let c = vid % 6u;
  // The corner of the quad: along it (0 its start, 1 its end), and to its side.
  let along = select(0.0, 1.0, c == 2u || c == 4u || c == 5u);
  let side = select(-1.0, 1.0, c == 1u || c == 2u || c == 4u);
  if (kind < 7.5) {
    // A shot: the round on its arc, and its path behind it (a main gun's).
    var v = vec4<f32>(0.0);
    if (kind == 0.0) { v = vec4<f32>(1.2, 4.0, 1.0, 1.0); }
    if (kind == 1.0) { v = vec4<f32>(0.4, 2.0, 0.75, 0.0); }
    if (kind == 2.0) { v = vec4<f32>(0.2, 1.2, 0.45, 0.0); }
    if (kind == 3.0) { v = vec4<f32>(0.6, 3.0, 0.9, 0.0); }
    if (kind == 4.0) { v = vec4<f32>(0.3, 3.0, 1.0, 0.0); }
    let look = v;
    v = vec4<f32>(0.0);
    if (kind == 0.0) { v = vec4<f32>(1.0, 0.62, 0.18, 0.0); }
    if (kind == 1.0) { v = vec4<f32>(1.0, 0.9, 0.6, 0.0); }
    if (kind == 2.0) { v = vec4<f32>(0.85, 0.9, 1.0, 0.0); }
    if (kind == 3.0) { v = vec4<f32>(0.6, 0.9, 1.0, 0.0); }
    if (kind == 4.0) { v = vec4<f32>(1.0, 0.82, 0.32, 0.0); }
    let col = v.xyz;
    let range = distance(ee.xyz, eo.xyz);
    let speed = range / ee.w;
    let flown = age * speed;
    if (age < 0.0 || flown > range + speed * 0.05) { return NONE; }
    let head = min(range, flown);
    let tail = max(0.0, head - min(range, max(30.0 * units, speed * 0.035)));
    if (head <= tail) { return NONE; }
    var s0 = tail / range;
    var s1 = head / range;
    var alpha = look.z * select(1.0, 0.5, flown > range);
    var width = look.x * units;
    var least = look.y;
    if (q < 12u) {
      if (look.w < 0.5 || ek.y <= 0.0 || tail <= 0.0) { return NONE; }
      s1 = s0 * f32(q + 1u) / 12.0;
      s0 = s0 * f32(q) / 12.0;
      alpha = 0.22 * look.z;
      width = 0.4 * width;
      least = 1.0;
    }
    let a = mix(eo.xyz, ee.xyz, s0) + vec3<f32>(0.0, 4.0 * ek.y * s0 * (1.0 - s0), 0.0);
    let b = mix(eo.xyz, ee.xyz, s1) + vec3<f32>(0.0, 4.0 * ek.y * s1 * (1.0 - s1), 0.0);
    let w = cross(b - a, (a + b) * 0.5 - cam.xyz);
    let wl = length(w);
    if (wl < 1e-9) { return NONE; }
    let at = mix(a, b, along);
    let half_ = 0.5 * max(width, least * pxAt(at));
    return EMIT(at + w / wl * side * half_, vec4<f32>(col, alpha * mix(0.35, 1.0, along)), vec3<f32>(0.0));
  }
  if (round) {
    // A round nobody wrote down, from a hit: dashed (three pieces with gaps), arriving where the unit struck was.
    if (q > 2u || age < 0.0 || age > ee.w + 0.05) { return NONE; }
    let range = distance(ee.xyz, eo.xyz);
    let head = range * min(1.0, age / ee.w);
    let tail = max(0.0, head - 30.0 * units);
    let third = (head - tail) / 3.0;
    if (range < 1e-6 || third <= 0.0) { return NONE; }
    let a = mix(eo.xyz, ee.xyz, (tail + third * f32(q)) / range);
    let b = mix(eo.xyz, ee.xyz, (tail + third * (f32(q) + 0.55)) / range);
    let w = cross(b - a, (a + b) * 0.5 - cam.xyz);
    let wl = length(w);
    if (wl < 1e-9) { return NONE; }
    let at = mix(a, b, along);
    let half_ = 0.5 * max(0.25 * units, 2.5 * pxAt(at));
    return EMIT(at + w / wl * side * half_, vec4<f32>(vec3<f32>(1.0, 0.86, 0.45), 0.95 * mix(0.35, 1.0, along)), vec3<f32>(0.0));
  }
  // Balls: a flash its flame and its core, a fireball its core, its fire and the smoke out of it, water one.
  if (age < 0.0 || age > ee.w || q > 2u) { return NONE; }
  var at = eo.xyz;
  var r = 0.0;
  var col = vec4<f32>(0.0);
  let left = 1.0 - age / ee.w;
  if (kind == 8.0) {
    if (q > 1u) { return NONE; }
    at = at + ee.xyz * size;
    r = max(ek.y * size, 3.0 * pxAt(at));
    col = vec4<f32>(vec3<f32>(1.0, 0.55, 0.15), 0.55 * 0.95 * left);
    if (q == 1u) {
      r = r * 0.6;
      col = vec4<f32>(vec3<f32>(1.0, 0.9, 0.55), 0.95 * left);
    }
  } else if (kind == 14.0) {
    // On the unit hit, as it goes on; a person's smaller than a vehicle's.
    if (q > 0u) { return NONE; }
    at = mix(eo.xyz, ee.xyz, age / ee.w);
    r = max(ek.y * units, select(7.0, 3.0, ek.y < 1.0) * pxAt(at)) * (0.6 + age);
    col = vec4<f32>(vec3<f32>(1.0, 0.9, 0.55), 0.85 * left);
  } else if (kind == 10.0) {
    if (q > 0u) { return NONE; }
    let up = min(1.0, age / 0.4);
    let big = max(ek.y * units, clamp(ek.y * 1.5, 1.2, 6.0) * pxAt(at));
    at = at + vec3<f32>(0.0, big * 0.6 * up, 0.0);
    r = big * (0.4 + 0.6 * up);
    col = vec4<f32>(0.85, 0.92, 1.0, 0.6 * left);
  } else if (kind == 11.0) {
    if (q > 0u) { return NONE; }
    r = max(ek.y * units, clamp(ek.y * 1.5, 1.2, 6.0) * pxAt(at)) * (0.35 + 0.65 * min(1.0, age / 0.6));
    col = vec4<f32>(ee.xyz, 0.5 * min(1.0, 2.0 * left));
  } else if (kind == 12.0) {
    if (q > 0u) { return NONE; }
    r = max(ek.y * units, clamp(ek.y * 1.5, 1.2, 6.0) * pxAt(at)) * (1.0 - 0.4 * left);
    col = vec4<f32>(ee.xyz, 0.9 * left);
  } else {
    let big = max(ek.y * units, clamp(ek.y * 1.5, 1.2, 6.0) * pxAt(at));
    let grow = min(1.0, age / min(0.35, ee.w / 3.0));
    let k = 1.0 - age / (ee.w * 0.5);
    if (q == 0u) {
      if (ek.y < 1.0) { return NONE; }
      at = at + vec3<f32>(0.0, big * 0.5 * (1.0 - left), 0.0);
      r = big * (0.4 + 0.7 * (1.0 - left)) * grow;
      col = vec4<f32>(vec3<f32>(0.5, 0.47, 0.43), 0.3 * left);
    } else {
      if (k <= 0.0) { return NONE; }
      if (q == 1u) {
        r = big * (0.4 + 0.6 * grow);
        col = vec4<f32>(vec3<f32>(1.0, 0.55, 0.15), 0.45 * k);
      } else {
        r = big * (0.25 + 0.35 * grow);
        col = vec4<f32>(vec3<f32>(1.0, 0.9, 0.55), 0.85 * k);
      }
    }
  }
  if (r <= 0.0 || col.w <= 0.01) { return NONE; }
  let away = normalize(at - cam.xyz);
  var right = cross(away, vec3<f32>(0.0, 1.0, 0.0));
  if (length(right) < 1e-4) { right = vec3<f32>(1.0, 0.0, 0.0); }
  right = normalize(right);
  let up2 = cross(right, away);
  let vy = along * 2.0 - 1.0;
  return EMIT(at + (right * side + up2 * vy) * r, col, vec3<f32>(side, vy, 1.0));
}
@fragment
fn fsEvent(in : EventOut) -> @location(0) vec4<f32> {
  if (cutAway(in.world)) { discard; }
  var a = in.colour.a;
  var c = in.colour.rgb;
  if (in.disc.z > 0.5) {
    // A ball, lit from above.
    let rr = dot(in.disc.xy, in.disc.xy);
    if (rr >= 1.0) { discard; }
    c = min(vec3<f32>(1.0), c * (0.75 + 0.25 * in.disc.y));
    a = a * (1.0 - smoothstep(0.85, 1.0, rr));
  }
  if (a <= 0.004) { discard; }
  return vec4<f32>(c, a);
}
