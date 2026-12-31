/**
 * The compute shaders of the GPU tracks: `place` puts every track at the
 * playhead (`evaluate.ts` line for line), culls it to the view, picks how
 * it is drawn - the full figure when it is big on screen (`figures/detail.ts`: 40 px, raised while
 * frames run late), the coarse one from a third of that, the far one below, the dart when tiny - and appends its instance to
 * that mesh's run; `finish` writes each run's count into the indirect draw
 * arguments, no more than the run has room for.
 *
 * Instance (4 x vec4, as `figures/instances.ts`): origin + scale, forward +
 * alpha, up + turret yaw, team colour + gun elevation (from the aim keys
 * after the tracks where the store has them, `store.ts`); a person's words in
 * those slots (`people.ts`).
 */

import { CHUNK_SHIFT, CHUNK_U32, FAR_PX_SHIFT, FLAG_GAPS, FLAG_GUNS, FLAG_NOSE, FLAG_PERSON, KEYS_PER_BUFFER, RING_MESH, TRACK_U32 } from './store';
import { RIDE_OPEN, SOON, STANDS } from './moreWords';
import { cutWgsl } from '../../cut/draw';
import { GAP_FADE_WGSL } from '../../data/gaps';
import { GUN_TRACK_BASE } from './guns';
import { LEAP_M, PATH_KEYS, PEOPLE_WGSL } from './people';
import { SPEED_HALF_S, TOO_FAST } from '../../figures/personMotion';
import { dartIndex as dartIndexOf } from '../symbols/darts';
import { WRECK_GREY, WRECK_TINT } from '../../figures/wreck';
import { GEAR_UP, NO_PITCH } from '../../figures/instances';
import { FAR_RATIO, FULL_FROM_PX } from '../../figures/detail';
import { TRAIL_LOOKS, TRAIL_PART, TRAIL_STEP_KEYS } from './trailWalk';
import { C_AGM, C_SAM, C_SHIP, D_BOMB, D_CHAFF, D_FLARE, D_GROUND, D_HELI, D_MARKER, D_MISC, D_MISSILE, D_ROCKET, D_SHELL, D_STATIC, FADE_FROM_F, FALLBACK_AIR, FALLBACK_GROUND, WEAPON_PX_F, WORD_BASE, WORD_DEAD, WORD_MOVING } from '../symbols/shaderConsts';

const f = (x: number) => (Number.isInteger(x) ? `${x}.0` : `${x}`);

/** `dartIndex` in WGSL: each domain with a dart of its own. */
const DART_INDEX_WGSL = Array.from({ length: 16 }, (_, d) => d)
  .filter((d) => dartIndexOf(d) !== 0)
  .map((d) => `  if (dom == ${d}u) { return ${dartIndexOf(d)}u; }`)
  .join('\n');

export const PLACE_WGSL = /* wgsl */ `
struct U {
  viewProj : mat4x4<f32>,
  cam : vec4<f32>,   // camera xyz, playhead t
  px : vec4<f32>,    // focal length in px (0: orthographic), px size when orthographic, min px, stale s
  lod : vec4<f32>,   // units a metre, scale at true size, full figure from px, figure (not dart) from px
  n : vec4<u32>,     // tracks, meshes, trail vertex room, how far off a trail's line a key may be to be left out, px (f32 bits)
  trail : vec4<f32>, // trail seconds (0: none), weapon streak seconds (<0: weapons hidden), marker seconds, marker px
  m : vec4<u32>,     // markers, 1 when every track is shown, bits: 1 drop lines, 2 the fog off, 4 and 8 the team colour on people, the floor's height (f32 bits)
  x : vec4<u32>,     // the playhead's remainder below cam.w (f32 bits), where the aim keys start in tracks, where the greyed bits start in vis (0: none)
  sym : vec4<f32>,   // far mode (0 figure, 1 arrow, 2 symbol), symbol threshold px, symbol px, 1: drop lines on weapons
  ev : vec4<u32>,    // the events under way (\`events.ts\`): the first, how many, whose (\`match/together.ts\`, a float); the track drawn whatever the cut (its number and 1; 0: none)
  cutLo : vec4<f32>, // the cut (\`cut/draw.ts\`)
  cutHi : vec4<f32>,
  cutSlab : vec4<f32>,
};
@group(0) @binding(0) var<uniform> u : U;
@group(0) @binding(1) var<storage, read> tracks : array<u32>;
@group(0) @binding(2) var<storage, read> keysA : array<vec2<u32>>;
@group(0) @binding(3) var<storage, read> keysB : array<u32>;
@group(0) @binding(4) var<storage, read> runs : array<vec2<u32>>;   // per mesh: first instance, room
@group(0) @binding(5) var<storage, read_write> counts : array<atomic<u32>>;
@group(0) @binding(6) var<storage, read_write> inst : array<vec4<f32>>;
@group(0) @binding(7) var<storage, read_write> trail : array<vec4<f32>>;   // per vertex: position, then colour
@group(0) @binding(8) var<storage, read> vis : array<u32>;   // a bit a track: shown
@group(0) @binding(9) var<storage, read> keysA1 : array<vec2<u32>>;   // the keys past the first buffer's room
${cutWgsl('u.cutLo', 'u.cutHi', 'u.cutSlab')}

const TRACK_U32 = ${TRACK_U32}u;
const KEYS_PER_BUFFER = ${KEYS_PER_BUFFER}u;

fn keyRaw(j : u32) -> vec2<u32> {
  if (j < KEYS_PER_BUFFER) { return keysA[j]; }
  return keysA1[j - KEYS_PER_BUFFER];
}

fn unpackQ(v : u32) -> vec4<f32> {
  return vec4<f32>(
    f32(i32(v << 24u) >> 24u) / 127.0,
    f32(i32(v << 16u) >> 24u) / 127.0,
    f32(i32(v << 8u) >> 24u) / 127.0,
    f32(i32(v & 0x7fffffffu) >> 24u) / 127.0);
}

// A gap in the samples follows key j (\`store.ts\` GAP_BIT, the top bit of its attitude word; w is 0 or more).
fn gapAfter(j : u32) -> bool {
  return (keysB[j] & 0x80000000u) != 0u;
}
${GAP_FADE_WGSL}
${PEOPLE_WGSL}

fn rot(q : vec4<f32>, v : vec3<f32>) -> vec3<f32> {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}

// The track, set per thread before its keys are read: where it is in tracks, its first key, its chunk spans (0: none).
var<private> spanTrack : u32;
var<private> spanFirst : u32;
var<private> spanChunks : u32;
// The playhead as cam.w plus the rest that a f32 of it leaves out: key times are taken relative to it.
var<private> tLo : f32;

// Where key j's span is (origin xyz, position step, first time, time step): its chunk's, else the track's.
fn spanOf(j : u32) -> u32 {
  if (spanChunks == 0u) { return spanTrack + 8u; }
  return spanChunks + ((j - spanFirst) >> ${CHUNK_SHIFT}u) * ${CHUNK_U32}u;
}

// Key j's time, seconds from the playhead: the span's first time less the playhead's f32 is exact near it.
fn timeAt(j : u32) -> f32 {
  let o = spanOf(j);
  return (bitcast<f32>(tracks[o + 4u]) - u.cam.w) + f32(keyRaw(j).y >> 16u) * bitcast<f32>(tracks[o + 5u]) - tLo;
}

// Key j: position, and time from the playhead.
fn keyAt(j : u32) -> vec4<f32> {
  let o = spanOf(j);
  let k = keyRaw(j);
  let O = vec3<f32>(bitcast<f32>(tracks[o]), bitcast<f32>(tracks[o + 1u]), bitcast<f32>(tracks[o + 2u]));
  let t = (bitcast<f32>(tracks[o + 4u]) - u.cam.w) + f32(k.y >> 16u) * bitcast<f32>(tracks[o + 5u]) - tLo;
  return vec4<f32>(O + vec3<f32>(f32(k.x & 0xffffu), f32(k.x >> 16u), f32(k.y & 0xffffu)) * bitcast<f32>(tracks[o + 3u]), t);
}

fn vel(j : u32, first0 : u32, last0 : u32, gaps : bool) -> vec3<f32> {
  let o = keyAt(j);
  // A gap ends the track there, either way.
  var first = first0;
  var last = last0;
  if (gaps) {
    if (j < last && gapAfter(j)) { last = j; }
    if (j > first && gapAfter(j - 1u)) { first = j; }
  }
  if (j > first && j < last) {
    let p = keyAt(j - 1u);
    let n = keyAt(j + 1u);
    let h0 = o.w - p.w;
    let h1 = n.w - o.w;
    return ((o.xyz - p.xyz) / h0) * (h1 / (h0 + h1)) + ((n.xyz - o.xyz) / h1) * (h0 / (h0 + h1));
  }
  if (j < last) {
    let n = keyAt(j + 1u);
    return (n.xyz - o.xyz) / (n.w - o.w);
  }
  if (j > first) {
    let p = keyAt(j - 1u);
    return (o.xyz - p.xyz) / (o.w - p.w);
  }
  return vec3<f32>(0.0);
}

// A person's metres a second about the playhead as the CPU takes it (\`personMotion.ts\` speedAt): the way gone along
// the keys over ${f(SPEED_HALF_S)} s either side, within the track; a step faster than anyone runs (a jump in the recording) and
// a gap in the samples add none. Not the speed of the curve between two keys: a person shuffling on the spot ran there.
fn pathSpeed(k : u32, first : u32, last : u32, gaps : bool) -> f32 {
  let a = max(timeAt(first), -${f(SPEED_HALF_S)});
  let b = min(timeAt(last), ${f(SPEED_HALF_S)});
  if (b - a < 1e-3) { return 0.0; }
  var j = k;
  for (var n = 0u; n < ${PATH_KEYS}u; n = n + 1u) {
    if (j <= first || timeAt(j) <= a) { break; }
    j = j - 1u;
  }
  var gone = 0.0;
  var p = keyAt(j);
  for (var n = 0u; n < 2u * ${PATH_KEYS}u; n = n + 1u) {
    if (j >= last || p.w >= b) { break; }
    let q = keyAt(j + 1u);
    let h = q.w - p.w;
    let chord = length(q.xz - p.xz) / u.lod.x;
    let over = min(q.w, b) - max(p.w, a);
    if (h > 0.0 && over > 0.0 && chord <= ${f(LEAP_M)} + ${f(TOO_FAST)} * h && !(gaps && gapAfter(j))) { gone = gone + chord * over / h; }
    j = j + 1u;
    p = q;
  }
  return gone / ${f(2 * SPEED_HALF_S)};
}

fn noseWeight(v : f32) -> f32 {
  if (v <= 25.0) { return 0.0; }
  if (v >= 40.0) { return 1.0; }
  let x = (v - 25.0) / 15.0;
  return x * x * (3.0 - 2.0 * x);
}

fn turnTowards(a : vec3<f32>, d : vec3<f32>, w : f32) -> vec3<f32> {
  let c = clamp(dot(a, d), -1.0, 1.0);
  let th = acos(c);
  var k0 = 1.0 - w;
  var k1 = w;
  if (th > 1e-4) {
    let sn = sin(th);
    if (sn > 1e-6) { k0 = sin((1.0 - w) * th) / sn; k1 = sin(w * th) / sn; }
  }
  let r = a * k0 + d * k1;
  let l = length(r);
  if (l < 1e-12) { return a; }
  return r / l;
}

fn square(f : vec3<f32>, u0 : vec3<f32>) -> vec3<f32> {
  var r = u0 - f * dot(u0, f);
  var l = length(r);
  if (l < 1e-4) {
    r = vec3<f32>(0.0, 1.0, 0.0) - f * f.y;
    l = max(length(r), 1e-12);
  }
  return r / l;
}

// \`symbols/lod.ts\` farLook: the model's alpha, the glyph's, 1 for a dart, 1 for true size.
fn farLook(dom : u32, trueLen : f32, hasMesh : bool) -> vec4<f32> {
  if (dom == ${D_SHELL}u) { return vec4<f32>(0.0, 0.0, 0.0, 1.0); }
  if (dom == ${D_FLARE}u || dom == ${D_CHAFF}u || dom == ${D_MISC}u) {
    if (dom == ${D_MISC}u && hasMesh && trueLen >= ${WEAPON_PX_F}) { return vec4<f32>(1.0, 0.0, 0.0, 1.0); }
    return vec4<f32>(0.0, 1.0, 0.0, 1.0);
  }
  if (dom >= ${D_MISSILE}u && dom <= ${D_ROCKET}u) {
    var fa = 0.0;
    if (hasMesh) { fa = smoothstep(${WEAPON_PX_F} * ${FADE_FROM_F}, ${WEAPON_PX_F}, trueLen); }
    return vec4<f32>(fa, 1.0 - fa, 0.0, 1.0);
  }
  if (dom == ${D_MARKER}u) { return vec4<f32>(select(0.0, 1.0, hasMesh), 0.0, 0.0, 0.0); }
  if (u.sym.x > 1.5) {
    var fa = 0.0;
    if (hasMesh) { fa = smoothstep(u.sym.y * ${FADE_FROM_F}, u.sym.y, trueLen); }
    return vec4<f32>(fa, 1.0 - fa, 0.0, 0.0);
  }
  let fig = hasMesh && trueLen >= u.lod.w;
  let dartable = dom <= ${D_HELI}u || (dom >= ${D_GROUND}u && dom <= ${D_STATIC}u);
  return vec4<f32>(select(0.0, 1.0, fig), 0.0, select(0.0, 1.0, !fig && dartable), 0.0);
}

fn dartIndex(dom : u32) -> u32 {
${DART_INDEX_WGSL}
  return 0u;
}

fn glyphPx(dom : u32) -> f32 {
  if (dom == ${D_MISSILE}u) { return select(22.0, u.sym.z, u.sym.x > 1.5); }
  if (dom == ${D_ROCKET}u) { return 16.0; }
  if (dom == ${D_BOMB}u) { return 13.0; }
  if (dom == ${D_FLARE}u) { return 12.0; }
  if (dom == ${D_CHAFF}u) { return 10.0; }
  if (dom == ${D_MISC}u) { return 6.0; }
  return u.sym.z;
}

fn chaffMetres(age : f32) -> f32 { return 3.0 + 12.0 * min(1.0, max(0.0, age) / 3.0); }

fn decoyAlpha(dom : u32, age : f32, life : f32, seed : f32) -> f32 {
  let left = max(0.15, 1.0 - max(0.0, age) / max(0.5, life));
  if (dom == ${D_FLARE}u) { return left * (0.8 + 0.2 * sin(seed * 1.7 + u.cam.w * 31.0)); }
  return 0.75 * left;
}

// A trail's colour (x < 0: the team's) and longest seconds (w < 0: as set), by what it is.
fn trailLook(dom : u32) -> vec4<f32> {
  if (dom == ${D_SHELL}u) { return vec4<f32>(1.0, 0.82, 0.4, 0.06); }
  if (dom == ${D_FLARE}u) { return vec4<f32>(0.78, 0.78, 0.76, 1.2); }
  if (dom == ${D_BOMB}u) { return vec4<f32>(0.7, 0.7, 0.7, 1.0); }
  if (dom == ${D_MISSILE}u || dom == ${D_ROCKET}u) { return vec4<f32>(0.93, 0.93, 0.92, -1.0); }
  return vec4<f32>(-1.0, 0.0, 0.0, -1.0);
}

// A motor's burn, seconds, by class: the smoke is thick while it burns, thin after.
fn burnSeconds(dom : u32, cls : u32) -> f32 {
  if (dom == ${D_ROCKET}u) { return 1.5; }
  if (cls == ${C_SAM}u) { return 8.0; }
  if (cls == ${C_AGM}u) { return 5.0; }
  if (cls == ${C_SHIP}u) { return 0.0; }
  return 6.0;
}

fn trailAlpha(dom : u32, cls : u32, age : f32) -> f32 {
  if (dom == ${D_SHELL}u) { return 1.0; }
  if (dom == ${D_FLARE}u) { return 0.5; }
  if (dom == ${D_BOMB}u) { return 0.2; }
  if (dom == ${D_MISSILE}u || dom == ${D_ROCKET}u) { return select(0.25, 0.85, age < burnSeconds(dom, cls)); }
  return 0.8;
}

// The trail's pieces not written yet, their ends as pairs (\`trailWalk.ts\`).
var<private> trailPart : array<vec4<f32>, ${TRAIL_PART * 2}>;
var<private> trailParts : u32;

// The square of how far p is from the line a to b.
fn offLine2(p : vec3<f32>, a : vec3<f32>, b : vec3<f32>) -> f32 {
  let d = b - a;
  let l2 = dot(d, d);
  var s = 0.0;
  if (l2 > 0.0) { s = clamp(dot(p - a, d) / l2, 0.0, 1.0); }
  let q = p - a - d * s;
  return dot(q, q);
}

fn pixelAt(p : vec3<f32>) -> f32 {
  if (u.px.x > 0.0) { return distance(p, u.cam.xyz) / u.px.x; }
  return u.px.y;
}

// Over how many keys back from j (at a) the trail's next piece goes: as many as lie on its line, no more than \`ask\`
// (\`trailWalk.ts\` trailPieces, line for line).
fn trailStep(j : u32, first : u32, ask : u32, a : vec4<f32>, P : vec3<f32>, W : f32, gaps : bool) -> u32 {
  let longest = max(clamp(W / 16.0, 0.5, 1.0), W * ${f(TRAIL_LOOKS)} / 1000.0);
  let aBy = distance(a.xyz, P) < u.lod.x;
  var s = min(ask, j - first);
  while (s > 1u) {
    let b = keyAt(j - s);
    var ok = a.w - b.w <= longest && b.w >= -W;
    let by = aBy && distance(b.xyz, P) < u.lod.x;
    let tol = bitcast<f32>(u.n.w) * min(pixelAt(a.xyz), pixelAt(b.xyz));
    var seen = 0u;
    for (var m = 1u; m < ${TRAIL_LOOKS}u && ok; m = m + 1u) {
      let q = (s * m) / ${TRAIL_LOOKS}u;
      if (q == seen) { continue; }
      seen = q;
      let key = keyAt(j - q).xyz;
      ok = offLine2(key, a.xyz, b.xyz) <= tol * tol || (by && distance(key, P) < u.lod.x);
    }
    if (gaps) {
      for (var g = 1u; g <= s && ok; g = g + 1u) { ok = !gapAfter(j - g); }
    }
    if (ok) { return s; }
    s = s >> 1u;
  }
  return 1u;
}

// The pieces kept so far into the trail buffer, fading over W seconds: those there is room for, all of them counted.
fn writeTrail(tc : vec3<f32>, alpha : f32, W : f32) {
  if (trailParts == 0u) { return; }
  let base = atomicAdd(&counts[u.n.y], trailParts * 2u);
  for (var n = 0u; n < trailParts; n = n + 1u) {
    if (base + n * 2u + 2u > u.n.z) { break; }
    let v = (base + n * 2u) * 2u;
    let a = trailPart[n * 2u];
    let b = trailPart[n * 2u + 1u];
    trail[v] = vec4<f32>(a.xyz, 1.0);
    trail[v + 1u] = vec4<f32>(tc, alpha * clamp(1.0 + a.w / W, 0.0, 1.0));
    trail[v + 2u] = vec4<f32>(b.xyz, 1.0);
    trail[v + 3u] = vec4<f32>(tc, alpha * clamp(1.0 + b.w / W, 0.0, 1.0));
  }
  trailParts = 0u;
}

// The last key at or before the playhead, of the keys \`first\` to \`last\` of the track the spans are set to.
fn keyBefore(first : u32, last : u32) -> u32 {
  var lo = first;
  var hi = last + 1u;
  loop {
    if (hi - lo <= 1u) { break; }
    let mid = (lo + hi) >> 1u;
    if (timeAt(mid) <= 0.0) { lo = mid; } else { hi = mid; }
  }
  return lo;
}

// Whether a track (at b) is past its last key for longer than it is held there (slot 14, plus one; the stale seconds else).
fn gone(k : u32, last : u32, b : u32) -> bool {
  let hold = bitcast<f32>(tracks[b + 14u]);
  return k == last && hold < 1e8 && -timeAt(k) > select(u.px.w, min(u.px.w, hold - 1.0), hold > 0.5);
}

// How much of it shows at key k: fading in a gap in its samples after it (\`data/gaps.ts\`), whole with the fog off
// (\`TeamSettings.fogMode\`, bit 1 of u.m.z: held where last seen until seen again).
fn gapLeft(k : u32, first : u32, last : u32, flags : u32) -> f32 {
  if ((flags & ${FLAG_GAPS}u) == 0u || k >= last || (u.m.z & 2u) != 0u || !gapAfter(k)) { return 1.0; }
  var before = -1.0;
  if (k > first && !gapAfter(k - 1u)) { before = timeAt(k) - timeAt(k - 1u); }
  return gapFade(-timeAt(k), before);
}

@compute @workgroup_size(64)
fn place(@builtin(global_invocation_id) gid : vec3<u32>, @builtin(num_workgroups) nwg : vec3<u32>) {
  // More than 65535 groups of 64 go in rows of them.
  let i = gid.x + gid.y * nwg.x * 64u;
  if (i >= u.n.x) { return; }
  let b = i * TRACK_U32;
  let first = tracks[b];
  let count = tracks[b + 1u];
  var placedBy = b;
  // Times are from the playhead.
  let t = 0.0;
  if (count == 0u) { return; }
  // Hidden by a team toggle or a filter; a weapon while weapons are off.
  if (u.m.y == 0u && ((vis[i >> 5u] >> (i & 31u)) & 1u) == 0u) { return; }
  if (u.trail.y < 0.0 && (tracks[b + 5u] & 4u) != 0u && !hasMore(b)) { return; }
  spanTrack = b;
  spanFirst = first;
  spanChunks = tracks[b + 7u];
  tLo = bitcast<f32>(u.x.x);
  if (timeAt(first) > t) { return; }
  let last = first + count - 1u;
  let k = keyBefore(first, last);
  // What it is at that key (\`moreWords.ts\`): its own words, or another figure's. The next key's word is of use where it
  // is the same thing then, and in no vehicle.
  moreAt(i, timeAt(k));
  var lk = moreLook;
  var ride = moreRide;
  var kw = k;
  if (k < last && timeAt(k + 1u) + ${f(SOON)} < moreTurns) { kw = k + 1u; }
  // Somebody in a vehicle: placed by the vehicle's keys, at their seat. Not to be seen in a closed one, nor where the
  // vehicle is hidden. Where it is not there now, or who drives it on foot, they are where their own keys say.
  var pk = k;
  var pl = lk;
  if (ride != 0u) {
    let v = tracks[ride] & 0xffffffu;
    placedBy = v * TRACK_U32;
    spanTrack = placedBy;
    spanFirst = tracks[placedBy];
    spanChunks = tracks[placedBy + 7u];
    let n = tracks[placedBy + 1u];
    var there = n != 0u && timeAt(spanFirst) <= t;
    if (there) {
      let vLast = spanFirst + n - 1u;
      pk = keyBefore(spanFirst, vLast);
      moreAt(v, timeAt(pk));
      pl = moreLook;
      there = (tracks[pl + 5u] & ${FLAG_PERSON}u) == 0u && !gone(pk, vLast, placedBy) && gapLeft(pk, spanFirst, vLast, tracks[pl + 5u]) > 0.0;
    }
    if (there) {
      lk = b;
      if ((tracks[ride] & ${RIDE_OPEN}u) == 0u || tracks[b + 3u] == 0u) { return; }
      if (u.m.y == 0u && ((vis[v >> 5u] >> (v & 31u)) & 1u) == 0u) { return; }
    } else {
      ride = 0u;
      placedBy = b;
      pk = k;
      pl = lk;
      spanTrack = b;
      spanFirst = first;
      spanChunks = tracks[b + 7u];
    }
  }
  let flags = tracks[lk + 5u];
  let meshes = tracks[lk + 3u];
  let weapon = (flags & 4u) != 0u;
  if (weapon && u.trail.y < 0.0) { return; }
  // The track the place comes from: its own, or the vehicle's.
  let pFlags = tracks[pl + 5u];
  let pFirst = spanFirst;
  let pLast = pFirst + tracks[placedBy + 1u] - 1u;
  let A0 = keyAt(pk);
  var P : vec3<f32>;
  var V : vec3<f32>;
  var sP = 0.0;
  var pkb = pk;
  var K1 = A0;
  // A gap in its samples after this key (\`data/gaps.ts\`): held there, faded out once its next update is late, then hidden.
  let gaps = (pFlags & ${FLAG_GAPS}u) != 0u;
  let inGap = gaps && pk < pLast && gapAfter(pk);
  let gapA = gapLeft(pk, pFirst, pLast, pFlags);
  if (gapA <= 0.0) { return; }
  if (inGap) {
    P = A0.xyz;
    V = vel(pk, pFirst, pLast, true);
  } else if (pk == pLast) {
    if (gone(pk, pLast, placedBy)) { return; }
    P = A0.xyz;
    V = vel(pk, pFirst, pLast, gaps);
  } else {
    pkb = pk + 1u;
    let A1 = keyAt(pk + 1u);
    K1 = A1;
    let h = A1.w - A0.w;
    let s = clamp((t - A0.w) / h, 0.0, 1.0);
    sP = s;
    let va = vel(pk, pFirst, pLast, gaps);
    let vb = vel(pk + 1u, pFirst, pLast, gaps);
    let C = A1.xyz - A0.xyz;
    let cap = 1.5 * length(C);
    var m0 = length(va) * h;
    var m1 = length(vb) * h;
    if (m0 > cap) { m0 = (cap / m0) * h; } else { m0 = h; }
    if (m1 > cap) { m1 = (cap / m1) * h; } else { m1 = h; }
    let s2 = s * s;
    let s3 = s2 * s;
    let h10 = s3 - 2.0 * s2 + s;
    let h01 = -2.0 * s3 + 3.0 * s2;
    let h11 = s3 - s2;
    let d00 = 6.0 * s2 - 6.0 * s;
    let d10 = 3.0 * s2 - 4.0 * s + 1.0;
    let d11 = 3.0 * s2 - 2.0 * s;
    // From A0 (h00 = 1 - h01): no sum of two big coordinates.
    P = A0.xyz + (h10 * va * m0 + h01 * C + h11 * vb * m1);
    V = (d00 * -C + d10 * va * m0 + d11 * vb * m1) / h;
  }

  // Off screen: nothing to draw (a margin for big figures near the edges).
  let clip = u.viewProj * vec4<f32>(P - u.cam.xyz, 1.0);
  if (clip.w <= 0.0) { return; }
  let ndc = clip.xy / clip.w;
  if (abs(ndc.x) > 1.3 || abs(ndc.y) > 1.3) { return; }

  // Outside the cut the unit is not drawn; the part of its trail inside is (\`TRAIL_WGSL\`).
  let away = u.ev.w != i + 1u && (ride == 0u || u.ev.w != placedBy / TRACK_U32 + 1u) && cutAway(P);

  // Forward and up.
  let speed = length(V);
  var f = vec3<f32>(1.0, 0.0, 0.0);
  var up = vec3<f32>(0.0, 1.0, 0.0);
  if ((pFlags & 2u) != 0u) {
    let qa = unpackQ(keysB[pk]);
    var qb = unpackQ(keysB[pkb]);
    var d = dot(qa, qb);
    if (d < 0.0) { qb = -qb; d = -d; }
    var k0 = 1.0 - sP;
    var k1 = sP;
    if (d < 0.9995) {
      let th = acos(min(1.0, d));
      let sn = sin(th);
      k0 = sin((1.0 - sP) * th) / sn;
      k1 = sin(sP * th) / sn;
    }
    let q = normalize(qa * k0 + qb * k1);
    f = rot(q, vec3<f32>(1.0, 0.0, 0.0));
    up = rot(q, vec3<f32>(0.0, 1.0, 0.0));
    let w = select(0.0, noseWeight(speed / u.lod.x), (pFlags & ${FLAG_NOSE}u) != 0u);
    if (w > 0.0) {
      f = turnTowards(f, V / speed, w);
      up = square(f, up);
    }
  } else if (speed > 0.2 * u.lod.x) {
    f = V / speed;
    up = square(f, vec3<f32>(0.0, 1.0, 0.0));
  }
  if ((pFlags & 1u) == 0u) {
    let l = length(f.xz);
    if (l > 1e-6) { f = vec3<f32>(f.x / l, 0.0, f.z / l); } else { f = vec3<f32>(1.0, 0.0, 0.0); }
    up = vec3<f32>(0.0, 1.0, 0.0);
  }

  // At their seat in the vehicle's frame; not in one drawn larger than it is to be seen at all.
  if (ride != 0u) {
    var vPx = u.px.y;
    if (u.px.x > 0.0) { vPx = distance(P, u.cam.xyz) / u.px.x; }
    if (u.px.z * vPx > bitcast<f32>(tracks[pl + 4u]) * u.lod.y) { return; }
    P = P + (f * bitcast<f32>(tracks[ride + 1u]) + up * bitcast<f32>(tracks[ride + 2u]) + cross(f, up) * bitcast<f32>(tracks[ride + 3u])) * u.lod.y;
    spanTrack = b;
    spanFirst = first;
    spanChunks = tracks[b + 7u];
  }
  let kb = select(pkb, k, ride != 0u);
  kw = min(kw, kb);

  // How big on screen at true size, and so how it is drawn (\`symbols/lod.ts\`): its model, its domain's dart, its glyph or symbol.
  var pxSize = u.px.y;
  if (u.px.x > 0.0) { pxSize = distance(P, u.cam.xyz) / u.px.x; }
  let longest = bitcast<f32>(tracks[lk + 4u]);
  let trueLen = longest * u.lod.y / pxSize;
  var word = tracks[lk + 15u];
  if (word == 0u) { word = select(${FALLBACK_GROUND}u, ${FALLBACK_AIR}u, (flags & 1u) != 0u); }
  let dom = (word >> 16u) & 15u;
  let cls = word & 255u;
  if (speed > 0.5 * u.lod.x) { word = word | ${WORD_MOVING}u; }
  let look = farLook(dom, trueLen, meshes != 0u);
  // Seconds since its first key: a decoy's bloom and fade, a motor's burn.
  let age = -timeAt(first);
  let c = tracks[b + 2u];
  var team = vec3<f32>(f32(c & 255u) / 255.0, f32((c >> 8u) & 255u) / 255.0, f32((c >> 16u) & 255u) / 255.0);
  // Out of combat, not destroyed (ACMI Disabled, \`visibility.ts\` withHidden): its colour half way to grey.
  if (u.x.z != 0u && ((vis[u.x.z + (i >> 5u)] >> (i & 31u)) & 1u) != 0u) { team = team * 0.5 + 0.25; }
  // A wreck between its death and its return to life (\`store.ts\` setDeadSpan, as fractions of its keys): charred grey,
  // which its model's instance carries negated (\`figures/wreck.ts\`), and its symbol crossed out.
  var tsign = 1.0;
  var deadFor = -1.0;
  let dA = tracks[b + 5u] >> 16u;
  if (dA != 0u) {
    let frac = age / max(timeAt(last) + age, 1e-6);
    let dB = tracks[b + 6u] >> 16u;
    if (frac >= f32(dA - 1u) / 65534.0 && (dB == 0u || frac < f32(dB - 1u) / 65534.0)) {
      team = vec3<f32>(${f(WRECK_GREY)}) + ${f(WRECK_TINT)} * team;
      tsign = -1.0;
      deadFor = max(0.0, age - f32(dA - 1u) / 65534.0 * (timeAt(last) + age));
      word = (word & ~${WORD_MOVING}u) | ${WORD_DEAD}u;
    }
  }
  // Below the gun's "as built": what it is, for the dart's shape and the glyph (\`symbolClass.ts\`).
  let tag = -${WORD_BASE}.0 - f32(word);
  var glyphA = look.y;
  var dart = look.z > 0.5;
  if (look.x > 0.0 && !away) {
    // Full when big as drawn (after the smallest-figure growth), coarse down to a third of that (or the figure's own far threshold), far below (\`figures/detail.ts\`).
    var scale = u.lod.y;
    if (look.w < 0.5 && ride == 0u) { scale = max(u.lod.y, u.px.z * pxSize / longest); }
    let drawnLen = longest * scale / pxSize;
    var mesh = meshes & 0xffffu;
    let coarseMesh = meshes >> 16u;
    let farMesh = tracks[lk + 6u] & 0xffffu;
    if (drawnLen < u.lod.z) { mesh = coarseMesh; }
    // The far build from a third of that, or higher where the coarse build is heavy (its own threshold, \`farBelowPx\`).
    let farPx = f32((flags >> ${FAR_PX_SHIFT}u) & 255u);
    if (drawnLen < max(u.lod.z / ${f(FAR_RATIO)}, farPx * u.lod.z / ${f(FULL_FROM_PX)})) { mesh = farMesh; }
    var slot = atomicAdd(&counts[mesh], 1u);
    // Its build's run full (the triangle budget's share of a heavy model): the next coarser build, not a dart.
    if (slot >= runs[mesh].y && mesh != coarseMesh) { mesh = coarseMesh; slot = atomicAdd(&counts[mesh], 1u); }
    if (slot >= runs[mesh].y && mesh != farMesh) { mesh = farMesh; slot = atomicAdd(&counts[mesh], 1u); }
    if (slot < runs[mesh].y) {
      let o = (runs[mesh].x + slot) * 4u;
      // The turret and gun, where the store has them after the tracks: between keys the short way round.
      var tYaw = 0.0;
      var gPitch = -100.0;
      var upx = up;
      let person = (flags & ${FLAG_PERSON}u) != 0u && u.x.y + kb < arrayLength(&tracks);
      if (person) {
        // A person: the gait, pose and stance words from the keys either side (\`people.ts\`).
        let held = select(V, vec3<f32>(0.0), kb == k);
        let ka = tracks[u.x.y + k];
        let wa = select(ka, ${STANDS}u, ka == 0u);
        let own = tracks[u.x.y + kw];
        var w = personInstance(wa, select(own, wa, own == 0u), A0, K1, sP, P, held, f, longest, u.lod.x, u.m.z >> 2u, deadFor, u.lod.y / u.lod.x, select(pathSpeed(k, first, last, gaps), 0.0, kb == k));
        if (ride != 0u && deadFor < 0.0) { w = sitWords(tracks[ride], (u.m.z >> 2u) & 3u); }
        tYaw = w.x;
        gPitch = w.y;
        upx = vec3<f32>(w.z, 1.0, 0.0);
      } else if ((flags & 8u) != 0u) {
        let ia = u.x.y + k;
        let ib = u.x.y + kw;
        if (ib < arrayLength(&tracks)) {
          let wa = tracks[ia];
          let wb = tracks[ib];
          if ((wa & 0xffffu) < 0xfffeu) {
            let ya = f32(wa & 0xffffu) / 65534.0 * 6.2831853 - 3.14159265;
            var yb = ya;
            if ((wb & 0xffffu) < 0xfffeu) { yb = f32(wb & 0xffffu) / 65534.0 * 6.2831853 - 3.14159265; }
            var dy = yb - ya;
            if (dy > 3.14159265) { dy = dy - 6.2831853; }
            if (dy < -3.14159265) { dy = dy + 6.2831853; }
            tYaw = ya + dy * sP;
          }
          if ((wa >> 16u) != 0xffffu) {
            let pa = f32(wa >> 16u) / 65534.0 * 3.14159265 - 1.57079633;
            var pb = pa;
            if ((wb >> 16u) != 0xffffu) { pb = f32(wb >> 16u) / 65534.0 * 3.14159265 - 1.57079633; }
            gPitch = pa + (pb - pa) * sP;
          }
          // Landing gear up at the key (store.ts GEAR_UP_WORD): figures/instances.ts GEAR_UP off the slot.
          if ((wa & 0xffffu) == 0xfffeu) { gPitch = ${f(NO_PITCH - GEAR_UP)}; }
        }
      }
      // Its turrets by their own rows: the figure's vertex shader looks them up by the track (\`guns.ts\`).
      if ((flags & ${FLAG_GUNS}u) != 0u) {
        tYaw = -${f(GUN_TRACK_BASE)} - f32(i);
        gPitch = ${f(NO_PITCH)};
      }
      inst[o] = vec4<f32>(P, scale);
      inst[o + 1u] = vec4<f32>(f, look.x * gapA);
      inst[o + 2u] = vec4<f32>(upx, tYaw);
      inst[o + 3u] = vec4<f32>(team * tsign, gPitch);
      // A living person's ring on the ground in their team's colour, as the CPU draws it (\`figures/replay.ts\`
      // teamRingMesh): wide with the strong team colour, thin otherwise (\`ui/teamTint.ts\` ringLevel).
      if (person && ride == 0u && deadFor < 0.0 && ${RING_MESH + 1}u < u.n.y) {
        let rm = ${RING_MESH}u + select(0u, 1u, ((u.m.z >> 2u) & 3u) == 2u);
        let rs = atomicAdd(&counts[rm], 1u);
        if (rs < runs[rm].y) {
          let ro = (runs[rm].x + rs) * 4u;
          inst[ro] = vec4<f32>(P, scale);
          inst[ro + 1u] = vec4<f32>(f, look.x * gapA);
          inst[ro + 2u] = vec4<f32>(up, 0.0);
          inst[ro + 3u] = vec4<f32>(team, ${f(NO_PITCH)});
        }
      }
    } else if (u.sym.x > 1.5 || look.w > 0.5) {
      // Its mesh's run is full: its symbol or glyph.
      glyphA = 1.0;
    } else {
      dart = true;
    }
  }
  // Who sits in a vehicle is drawn as a figure or not at all, and has no trail of their own.
  if (ride != 0u) { return; }
  if (dart && !away) {
    // Its domain's dart, from that dart's own run (\`symbols/darts.ts\`).
    let dm = dartIndex(dom);
    let slot = atomicAdd(&counts[dm], 1u);
    if (slot < runs[dm].y) {
      let o = (runs[dm].x + slot) * 4u;
      inst[o] = vec4<f32>(P, max(u.lod.y, u.px.z * pxSize));
      inst[o + 1u] = vec4<f32>(f, gapA);
      inst[o + 2u] = vec4<f32>(up, 0.0);
      inst[o + 3u] = vec4<f32>(team * tsign, tag);
    }
  }
  if (glyphA > 0.0 && !away) {
    var gpx = glyphPx(dom);
    var ga = glyphA * gapA;
    if (dom == ${D_FLARE}u || dom == ${D_CHAFF}u) {
      let life = timeAt(last) + age;
      ga = ga * decoyAlpha(dom, age, life, f32(i));
      if (dom == ${D_CHAFF}u) { gpx = clamp(chaffMetres(age) * u.lod.x / pxSize, 3.0, 96.0); }
    }
    let slot = atomicAdd(&counts[u.n.y + 1u], 1u);
    if (slot < runs[u.n.y].y) {
      let o = (runs[u.n.y].x + slot) * 4u;
      inst[o] = vec4<f32>(P, gpx);
      inst[o + 1u] = vec4<f32>(f, ga);
      inst[o + 2u] = vec4<f32>(up, 0.0);
      inst[o + 3u] = vec4<f32>(team, tag);
    }
  }

  // Its trail: from where it is back through its keys over the last seconds, fading with age; a weapon's streak.
  var W = u.trail.x;
  if (weapon) { W = max(W, u.trail.y); }
  // A weapon's smoke, a flare's falling smoke, a shell's tracer: their own colour and length (\`trailLook\`).
  let tl = trailLook(dom);
  var tc = team;
  if (tl.x >= 0.0) { tc = tl.xyz; }
  if (tl.w >= 0.0) { W = min(max(W, 0.001), tl.w); }
  if (dom == ${D_CHAFF}u || dom == ${D_MISC}u) { W = 0.0; }
  // A wreck leaves no trail.
  if ((word & ${WORD_DEAD}u) != 0u) { W = 0.0; }
  let ta0 = trailAlpha(dom, cls, age);
  // Its drop line, as Tacview draws it: straight down to the data's floor; none for weapons (unless asked) and decoys.
  let floorY = bitcast<f32>(u.m.w);
  let noDrop = (dom >= ${D_MISSILE}u && dom <= ${D_ROCKET}u && u.sym.w < 0.5) || (dom >= ${D_FLARE}u && dom <= ${D_SHELL}u) || dom == ${D_MISC}u;
  let drop = (u.m.z & 1u) != 0u && P.y - floorY >= 1.0 && !noDrop;
  if (W <= 0.0 && !drop) { return; }
  if (dom == ${D_SHELL}u) {
    // A tracer: a short bright line back along its flight, however far apart its keys are.
    let tb = atomicAdd(&counts[u.n.y], 2u);
    if (tb + 2u > u.n.z) { return; }
    trail[tb * 2u] = vec4<f32>(P, 1.0);
    trail[tb * 2u + 1u] = vec4<f32>(tc, 1.0);
    trail[tb * 2u + 2u] = vec4<f32>(P - V * 0.06, 1.0);
    trail[tb * 2u + 3u] = vec4<f32>(tc, 0.0);
    return;
  }
  if (drop) {
    let base = atomicAdd(&counts[u.n.y], 2u);
    if (base + 2u <= u.n.z) {
      let v = base * 2u;
      trail[v] = vec4<f32>(P, 1.0);
      trail[v + 1u] = vec4<f32>(team, 0.55);
      trail[v + 2u] = vec4<f32>(P.x, floorY, P.z, 1.0);
      trail[v + 3u] = vec4<f32>(team, 0.15);
    }
  }
  if (W <= 0.0) { return; }
  // As far back as is set, over every key that lies on the line between two others (\`trailWalk.ts\`).
  trailParts = 0u;
  var a = vec4<f32>(P, t);
  var j = k;
  var z = keyAt(k);
  var step = 1u;
  loop {
    // A piece within a metre of where the unit is, at both ends, is not drawn: a thing that stays put
    // (a parked tank, a burnt-out tram) draws nothing, however its samples wobble.
    if (distance(a.xyz, P) >= u.lod.x || distance(z.xyz, P) >= u.lod.x) {
      trailPart[trailParts * 2u] = a;
      trailPart[trailParts * 2u + 1u] = z;
      trailParts = trailParts + 1u;
      if (trailParts == ${TRAIL_PART}u) { writeTrail(tc, ta0, W); }
    }
    // It breaks where a gap in the samples was.
    if (j <= first || z.w < t - W || (gaps && gapAfter(j - 1u))) { break; }
    let s = trailStep(j, first, step, z, P, W, gaps);
    a = z;
    j = j - s;
    z = keyAt(j);
    step = min(s * 2u, ${TRAIL_STEP_KEYS}u);
  }
  writeTrail(tc, ta0, W);
}
`;

/**
 * Deaths as markers: each one dead within the last marker seconds a small
 * cross in its team's colour, fading as it ages, kept some pixels big; its
 * three lines go into the trail buffer, drawn with the trails.
 */
export const MARKS_WGSL = /* wgsl */ `
struct U {
  viewProj : mat4x4<f32>,
  cam : vec4<f32>,
  px : vec4<f32>,
  lod : vec4<f32>,
  n : vec4<u32>,
  trail : vec4<f32>,
  m : vec4<u32>,
};
@group(0) @binding(0) var<uniform> u : U;
@group(0) @binding(1) var<storage, read> markPos : array<vec4<f32>>;   // x, y, z, time
@group(0) @binding(2) var<storage, read> markColour : array<u32>;
@group(0) @binding(3) var<storage, read_write> counts : array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> trail : array<vec4<f32>>;

@compute @workgroup_size(64)
fn marks(@builtin(global_invocation_id) gid : vec3<u32>, @builtin(num_workgroups) nwg : vec3<u32>) {
  let i = gid.x + gid.y * nwg.x * 64u;
  if (i >= u.m.x) { return; }
  let mk = markPos[i];
  let age = u.cam.w - mk.w;
  let W = u.trail.z;
  if (age < 0.0 || age > W) { return; }
  let clip = u.viewProj * vec4<f32>(mk.xyz - u.cam.xyz, 1.0);
  if (clip.w <= 0.0) { return; }
  let ndc = clip.xy / clip.w;
  if (abs(ndc.x) > 1.1 || abs(ndc.y) > 1.1) { return; }
  var pxSize = u.px.y;
  if (u.px.x > 0.0) { pxSize = distance(mk.xyz, u.cam.xyz) / u.px.x; }
  let r = 0.5 * u.trail.w * pxSize;
  let c = markColour[i];
  let a = 0.95 * clamp(1.0 - age / W, 0.3, 1.0);
  let col = vec4<f32>(f32(c & 255u) / 255.0, f32((c >> 8u) & 255u) / 255.0, f32((c >> 16u) & 255u) / 255.0, a);
  let base = atomicAdd(&counts[u.n.y], 6u);
  if (base + 6u > u.n.z) { return; }
  let axes = array<vec3<f32>, 3>(vec3<f32>(r, 0.0, r), vec3<f32>(r, 0.0, -r), vec3<f32>(0.0, 1.4 * r, 0.0));
  for (var k = 0u; k < 3u; k = k + 1u) {
    let v = (base + k * 2u) * 2u;
    trail[v] = vec4<f32>(mk.xyz - axes[k], 1.0);
    trail[v + 1u] = col;
    trail[v + 2u] = vec4<f32>(mk.xyz + axes[k], 1.0);
    trail[v + 3u] = col;
  }
}
`;

export const FINISH_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read> runs : array<vec2<u32>>;
@group(0) @binding(1) var<storage, read> counts : array<u32>;
@group(0) @binding(2) var<storage, read_write> args : array<u32>;
@group(0) @binding(3) var<uniform> n : vec4<u32>;   // meshes, trail vertex room (counts: the meshes', the trail's, the glyphs')
@group(0) @binding(4) var<storage, read_write> trailArgs : array<u32>;   // the draw's four words, then the most vertices any pass needed since it was read

@compute @workgroup_size(64)
fn finish(@builtin(global_invocation_id) gid : vec3<u32>) {
  let m = gid.x;
  if (m == n.x) {
    // The trail's vertex count: whole segments that fitted.
    let c = counts[n.x];
    trailArgs[0] = min(c, n.y);
    trailArgs[4] = max(trailArgs[4], c);
    return;
  }
  if (m == n.x + 1u) {
    // The glyphs' run, after the meshes': its draw's arguments after theirs.
    args[n.x * 4u + 1u] = min(counts[m], runs[n.x].y);
    return;
  }
  if (m > n.x) { return; }
  args[m * 4u + 1u] = min(counts[m], runs[m].y);
}
`;

/** Trails: line segments the place pass wrote, position + colour a vertex. */
export const TRAIL_WGSL = /* wgsl */ `
struct SceneUniforms {
  viewProj : mat4x4<f32>,
  camera   : vec4<f32>,
  cfg      : vec4<f32>,
  level    : array<vec4<f32>, 3>,
  cutLo    : vec4<f32>,
  level2   : array<vec4<f32>, 2>,
  cutHi    : vec4<f32>,
  cutSlab  : vec4<f32>,
};
@group(0) @binding(0) var<uniform> u : SceneUniforms;
${cutWgsl('u.cutLo', 'u.cutHi', 'u.cutSlab')}

struct TrailOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) colour : vec4<f32>,
  @location(1) world : vec3<f32>,
};

@vertex
fn vsTrail(@location(0) position : vec4<f32>, @location(1) colour : vec4<f32>) -> TrailOut {
  var out : TrailOut;
  out.colour = colour;
  out.world = position.xyz;
  out.pos = u.viewProj * vec4<f32>(position.xyz - u.camera.xyz, 1.0);
  return out;
}

@fragment
fn fsTrail(in : TrailOut) -> @location(0) vec4<f32> {
  if (in.colour.a <= 0.002 || cutAway(in.world)) { discard; }
  return in.colour;
}
`;
