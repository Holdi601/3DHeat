/**
 * Shots, muzzle flashes, impacts, hits, kills and what bombs leave where they fall, for loads whose units the GPU places
 * (`store.ts`): each event once in one static buffer, in time order; a frame draws the stretch of it that can be
 * under way at the playhead as one instanced draw, and the vertex shader puts each event where it is by then. The
 * CPU looks up two numbers a frame (`eventRange`). The looks are the weapons layer's (`render/weapons.ts`), which
 * draws the same events for smaller loads.
 *
 * `EVENT_F32` floats an event: where it starts (x, y, z) and when; where a shot ends (or, for a flash, where the
 * muzzle is from the unit, metres) and how long it lasts (a shot: its flight); its kind (`EV_*`), its size (a
 * shot's arc, data units; a ball's radius, metres), its match (`match/together.ts`), the track of the unit struck
 * plus one (0: nobody's), which hides it with that unit (`visibility.ts`). A cloud's or a flash's colour is where a
 * shot's end would be; for a hit, where the unit is as its flash ends.
 */

import type { Dataset } from '../../state/types';
import type { SliceJob } from '../../data/slices';
import { BLAST_PX } from '../../data/blasts';
import { CUT_GLSL, cutWgsl } from '../../cut/draw';
import { DUST, DUST_FROM, FIRE, FIRE_CORE, FLASH_CORE, FLASH_FLAME, GUN_LOOK, HIT_LOOK, isStruckLabel, ROUND_LOOK, WATER, type GunClass } from '../weapons';

export const EVENT_F32 = 12;
/** A shot's kind is its gun's class (`EVENT_CLASSES`); then a muzzle flash, a fireball with its dust, water thrown up, a cloud, a short flash (`BlastLook`). */
export const EVENT_CLASSES: readonly GunClass[] = ['main', 'secondary', 'aa', 'torpedo', ''];
export const EV_FLASH = 8;
export const EV_FIREBALL = 9;
export const EV_WATER = 10;
export const EV_CLOUD = 11;
export const EV_POP = 12;
/** A round inferred from a hit (dashed; its size: the shooter's track plus one); a hit's flash on the unit, going with it. */
export const EV_ROUND = 13;
export const EV_HIT = 14;

/** Which kinds are drawn, as the fraction of the match they are of in the uniforms: a match's number keeps it exactly past a million. */
export const EVENT_PART: Record<'all' | 'shots' | 'explosions' | 'none', number> = { all: 0, shots: 0.25, explosions: 0.5, none: 0.75 };

export interface TrackEvents {
  count: number;
  data: Float32Array;
  /** Where the events of each `step` seconds from `from` start in `data`, and one past the last. */
  starts: Uint32Array;
  from: number;
  step: number;
  /** The longest any of them is seen, seconds. */
  longest: number;
}

/** Seconds a bucket of `starts`. */
const STEP = 1 / 32;

/** Events gathered in any order; `sorted` gives them in the order of their times. */
export class EventList {
  private data = new Float32Array(1024 * EVENT_F32);
  count = 0;
  longest = 0;

  add(x: number, y: number, z: number, t: number, ex: number, ey: number, ez: number, seconds: number, kind: number, size: number, match = 0, struck = 0): void {
    if (!Number.isFinite(x + y + z + t + ex + ey + ez) || !(seconds > 0)) return;
    const o = this.count * EVENT_F32;
    if (o + EVENT_F32 > this.data.length) {
      const d = new Float32Array(this.data.length * 2);
      d.set(this.data);
      this.data = d;
    }
    this.data.set([x, y, z, t, ex, ey, ez, seconds, kind, size, match, struck], o);
    this.count++;
    // A shot is seen a twentieth of a second past its landing (`EVENT_WGSL`).
    this.longest = Math.max(this.longest, seconds + 0.05);
  }

  *sorted(): SliceJob<TrackEvents | null> {
    const n = this.count;
    if (!n) return null;
    let from = Infinity;
    let to = -Infinity;
    for (let i = 0; i < n; i++) {
      const t = this.data[i * EVENT_F32 + 3];
      if (t < from) from = t;
      if (t > to) to = t;
    }
    yield;
    // A recording of days: longer buckets, never more of them than events ask for.
    const step = Math.max(STEP, (to - from) / Math.max(4096, n));
    const buckets = Math.floor((to - from) / step) + 1;
    const starts = new Uint32Array(buckets + 1);
    const of = (i: number) => Math.min(buckets - 1, Math.floor((this.data[i * EVENT_F32 + 3] - from) / step));
    for (let i = 0; i < n; i++) starts[of(i) + 1]++;
    for (let b = 0; b < buckets; b++) starts[b + 1] += starts[b];
    yield;
    const fill = starts.slice(0, buckets);
    const data = new Float32Array(n * EVENT_F32);
    for (let i = 0; i < n; i++) {
      if ((i & 0xffff) === 0xffff) yield;
      const o = i * EVENT_F32;
      const at = fill[of(i)]++ * EVENT_F32;
      for (let k = 0; k < EVENT_F32; k++) data[at + k] = this.data[o + k];
    }
    return { count: n, data, starts, from, step, longest: this.longest };
  }
}

/** The events that may be under way at `t`: the first and how many. */
export function eventRange(e: TrackEvents | null | undefined, t: number): [number, number] {
  if (!e || !e.count) return [0, 0];
  const last = e.starts.length - 1;
  const at = (x: number) => Math.min(last, Math.max(0, Math.floor((x - e.from) / e.step)));
  if (t < e.from) return [0, 0];
  const a = e.starts[at(t - e.longest)];
  const b = e.starts[Math.min(last, at(t) + 1)];
  return [a, b - a];
}

/** Whether a dataset's event column names shots, impacts, drops, hits or kills: whether its events are worth reading its columns for. */
export function hasEvents(d: Dataset): boolean {
  const ev = d.attrs.find((a) => a.kind === 'category' && /^events?$/i.test(a.name.trim()));
  return !!ev?.categories?.some((c) => isStruckLabel(c ?? '') || /^(shots?|tracer|fired?|gunfire|bullet|torpedo|impacts?|explo.*|effect_start|deton.*|flak|splash|drop|muzzle.*|gun_?shot)$/i.test((c ?? '').trim()));
}

/** Whether a dataset's page rows are all of its rows: a load too big for the page keeps a share of them there (`pageStep`). */
export function wholeOnPage(d: Dataset): boolean {
  return (d.native?.pageStep ?? 1) <= 1;
}

/**
 * Whether every event row of a dataset is on the page: all its rows, or a copy the core chose by the keys (the figure
 * overlay's, `pageTolerance`), which keeps every row that is not a unit's own position. Gated on all rows, an overlay of
 * 1,000 figures and more drew no shot and no explosion at all (2026-12-21).
 */
export function eventsOnPage(d: Dataset): boolean {
  return wholeOnPage(d) || d.native?.pageTolerance !== undefined;
}

// ------------------------------------------------------------------------------------------------- shaders

/** Pieces of a shot's arc behind it; the quads an event may be, and their vertices. */
const ARC_STEPS = 12;
export const EVENT_VERTS = (ARC_STEPS + 1) * 6;

const n = (x: number) => (Number.isInteger(x) ? `${x}.0` : `${x}`);
const looks = EVENT_CLASSES.map((c) => GUN_LOOK[c]);

/**
 * What the two shader languages share, written once: `V3`, `V4` and `SEL(a, b, c)` (c ? b : a) are filled in for
 * each. Reads: eo (start, time), ee (end, seconds), ek (kind, size, match, struck), SHOWN(track), `scope` (whose are drawn: `match/together.ts`), `cam` (camera, playhead), `px` (focal length in
 * px or 0, orthographic px size), `units`, `size` (data units a metre; at the figures' true size), `vid`.
 */
function body(wgsl: boolean): string {
  const V3 = wgsl ? 'vec3<f32>' : 'vec3';
  const V4 = wgsl ? 'vec4<f32>' : 'vec4';
  const let_ = (t: string) => (wgsl ? 'let' : t);
  const var_ = (t: string) => (wgsl ? 'var' : t);
  const F = let_('float'), P = let_('vec3');
  const sel = (a: string, b: string, c: string) => (wgsl ? `select(${a}, ${b}, ${c})` : `((${c}) ? (${b}) : (${a}))`);
  const col = (c: readonly number[]) => `${V3}(${c.map(n).join(', ')})`;
  const u = wgsl ? 'u' : '';
  const float = wgsl ? 'f32' : 'float';
  const uint = (x: string) => (wgsl ? `u32(${x})` : `uint(${x})`);
  const pick = (f: (l: (typeof looks)[number]) => string) => looks.map((l, i) => `  if (kind == ${n(i)}) { v = ${f(l)}; }`).join('\n');
  // The fewest pixels a burst has (`blastPixels`).
  const least = `clamp(ek.y * ${n(BLAST_PX[2])}, ${n(BLAST_PX[0])}, ${n(BLAST_PX[1])})`;
  return `
  // Another match's than the one shown (-1: all are).
  ${F} whose = floor(scope);
  if (whose > -0.5 && abs(ek.z - whose) > 0.5) { return NONE; }
  // The fraction: the shots and their flashes alone, the explosions alone, or neither (EVENT_PART). A hit's flash stays.
  ${F} part = scope - whose;
  ${let_('bool')} round = ek.x > ${n(EV_ROUND - 0.5)} && ek.x < ${n(EV_ROUND + 0.5)};
  ${let_('bool')} burst = ek.x > ${n(EV_FLASH + 0.5)} && ek.x < ${n(EV_ROUND - 0.5)};
  if (burst && ((part > 0.1 && part < 0.4) || part > 0.6)) { return NONE; }
  if (part > 0.4 && (round || ek.x < ${n(EV_FLASH + 0.5)})) { return NONE; }
  // A hit goes with the unit it struck: not shown, no hit; and a round with who fired it too.
  if (ek.w > 0.5 && !SHOWN(${uint('ek.w')} - 1${u || 'u'})) { return NONE; }
  if (round && ek.y > 0.5 && !SHOWN(${uint('ek.y')} - 1${u || 'u'})) { return NONE; }
  ${F} age = cam.w - eo.w;
  ${F} kind = ek.x;
  ${let_('uint')} q = vid / 6${u || 'u'};
  ${let_('uint')} c = vid % 6${u || 'u'};
  // The corner of the quad: along it (0 its start, 1 its end), and to its side.
  ${F} along = ${sel('0.0', '1.0', wgsl ? 'c == 2u || c == 4u || c == 5u' : 'c == 2u || c == 4u || c == 5u')};
  ${F} side = ${sel('-1.0', '1.0', 'c == 1u || c == 2u || c == 4u')};
  if (kind < 7.5) {
    // A shot: the round on its arc, and its path behind it (a main gun's).
    ${var_('vec4')} v = ${V4}(0.0);
${pick((l) => `${V4}(${n(l.width)}, ${n(l.px)}, ${n(l.alpha)}, ${l.trail ? '1.0' : '0.0'})`).replace(/^ {2}/gm, '    ')}
    ${let_('vec4')} look = v;
    v = ${V4}(0.0);
${pick((l) => `${V4}(${l.col.map(n).join(', ')}, 0.0)`).replace(/^ {2}/gm, '    ')}
    ${P} col = v.xyz;
    ${F} range = distance(ee.xyz, eo.xyz);
    ${F} speed = range / ee.w;
    ${F} flown = age * speed;
    if (age < 0.0 || flown > range + speed * 0.05) { return NONE; }
    ${F} head = min(range, flown);
    ${F} tail = max(0.0, head - min(range, max(30.0 * units, speed * 0.035)));
    if (head <= tail) { return NONE; }
    ${var_('float')} s0 = tail / range;
    ${var_('float')} s1 = head / range;
    ${var_('float')} alpha = look.z * ${sel('1.0', '0.5', 'flown > range')};
    ${var_('float')} width = look.x * units;
    ${var_('float')} least = look.y;
    if (q < ${ARC_STEPS}u) {
      if (look.w < 0.5 || ek.y <= 0.0 || tail <= 0.0) { return NONE; }
      s1 = s0 * ${float}(q + 1u) / ${n(ARC_STEPS)};
      s0 = s0 * ${float}(q) / ${n(ARC_STEPS)};
      alpha = 0.22 * look.z;
      width = 0.4 * width;
      least = 1.0;
    }
    ${P} a = mix(eo.xyz, ee.xyz, s0) + ${V3}(0.0, 4.0 * ek.y * s0 * (1.0 - s0), 0.0);
    ${P} b = mix(eo.xyz, ee.xyz, s1) + ${V3}(0.0, 4.0 * ek.y * s1 * (1.0 - s1), 0.0);
    ${P} w = cross(b - a, (a + b) * 0.5 - cam.xyz);
    ${F} wl = length(w);
    if (wl < 1e-9) { return NONE; }
    ${P} at = mix(a, b, along);
    ${F} half_ = 0.5 * max(width, least * pxAt(at));
    return EMIT(at + w / wl * side * half_, ${V4}(col, alpha * mix(0.35, 1.0, along)), ${V3}(0.0));
  }
  if (round) {
    // A round nobody wrote down, from a hit: dashed (three pieces with gaps), arriving where the unit struck was.
    if (q > 2u || age < 0.0 || age > ee.w + 0.05) { return NONE; }
    ${F} range = distance(ee.xyz, eo.xyz);
    ${F} head = range * min(1.0, age / ee.w);
    ${F} tail = max(0.0, head - 30.0 * units);
    ${F} third = (head - tail) / 3.0;
    if (range < 1e-6 || third <= 0.0) { return NONE; }
    ${P} a = mix(eo.xyz, ee.xyz, (tail + third * ${float}(q)) / range);
    ${P} b = mix(eo.xyz, ee.xyz, (tail + third * (${float}(q) + 0.55)) / range);
    ${P} w = cross(b - a, (a + b) * 0.5 - cam.xyz);
    ${F} wl = length(w);
    if (wl < 1e-9) { return NONE; }
    ${P} at = mix(a, b, along);
    ${F} half_ = 0.5 * max(${n(ROUND_LOOK.width)} * units, ${n(ROUND_LOOK.px)} * pxAt(at));
    return EMIT(at + w / wl * side * half_, ${V4}(${col(ROUND_LOOK.col)}, ${n(ROUND_LOOK.alpha)} * mix(0.35, 1.0, along)), ${V3}(0.0));
  }
  // Balls: a flash its flame and its core, a fireball its core, its fire and the smoke out of it, water one.
  if (age < 0.0 || age > ee.w || q > 2u) { return NONE; }
  ${var_('vec3')} at = eo.xyz;
  ${var_('float')} r = 0.0;
  ${var_('vec4')} col = ${V4}(0.0);
  ${F} left = 1.0 - age / ee.w;
  if (kind == ${n(EV_FLASH)}) {
    if (q > 1u) { return NONE; }
    at = at + ee.xyz * size;
    r = max(ek.y * size, 3.0 * pxAt(at));
    col = ${V4}(${col(FIRE)}, ${n(FLASH_FLAME)} * 0.95 * left);
    if (q == 1u) {
      r = r * ${n(FLASH_CORE)};
      col = ${V4}(${col(FIRE_CORE)}, 0.95 * left);
    }
  } else if (kind == ${n(EV_HIT)}) {
    // On the unit hit, as it goes on; a person's smaller than a vehicle's.
    if (q > 0u) { return NONE; }
    at = mix(eo.xyz, ee.xyz, age / ee.w);
    r = max(ek.y * units, ${sel(n(HIT_LOOK.vehicle.px), n(HIT_LOOK.person.px), 'ek.y < 1.0')} * pxAt(at)) * (0.6 + age);
    col = ${V4}(${col(FIRE_CORE)}, 0.85 * left);
  } else if (kind == ${n(EV_WATER)}) {
    if (q > 0u) { return NONE; }
    ${F} up = min(1.0, age / 0.4);
    ${F} big = max(ek.y * units, ${least} * pxAt(at));
    at = at + ${V3}(0.0, big * 0.6 * up, 0.0);
    r = big * (0.4 + 0.6 * up);
    col = ${V4}(${WATER.map(n).join(', ')}, 0.6 * left);
  } else if (kind == ${n(EV_CLOUD)}) {
    if (q > 0u) { return NONE; }
    r = max(ek.y * units, ${least} * pxAt(at)) * (0.35 + 0.65 * min(1.0, age / 0.6));
    col = ${V4}(ee.xyz, 0.5 * min(1.0, 2.0 * left));
  } else if (kind == ${n(EV_POP)}) {
    if (q > 0u) { return NONE; }
    r = max(ek.y * units, ${least} * pxAt(at)) * (1.0 - 0.4 * left);
    col = ${V4}(ee.xyz, 0.9 * left);
  } else {
    ${F} big = max(ek.y * units, ${least} * pxAt(at));
    ${F} grow = min(1.0, age / min(0.35, ee.w / 3.0));
    ${F} k = 1.0 - age / (ee.w * 0.5);
    if (q == 0u) {
      if (ek.y < ${n(DUST_FROM)}) { return NONE; }
      at = at + ${V3}(0.0, big * 0.5 * (1.0 - left), 0.0);
      r = big * (0.4 + 0.7 * (1.0 - left)) * grow;
      col = ${V4}(${col(DUST)}, 0.3 * left);
    } else {
      if (k <= 0.0) { return NONE; }
      if (q == 1u) {
        r = big * (0.4 + 0.6 * grow);
        col = ${V4}(${col(FIRE)}, 0.45 * k);
      } else {
        r = big * (0.25 + 0.35 * grow);
        col = ${V4}(${col(FIRE_CORE)}, 0.85 * k);
      }
    }
  }
  if (r <= 0.0 || col.w <= 0.01) { return NONE; }
  ${P} away = normalize(at - cam.xyz);
  ${var_('vec3')} right = cross(away, ${V3}(0.0, 1.0, 0.0));
  if (length(right) < 1e-4) { right = ${V3}(1.0, 0.0, 0.0); }
  right = normalize(right);
  ${P} up2 = cross(right, away);
  ${F} vy = along * 2.0 - 1.0;
  return EMIT(at + (right * side + up2 * vy) * r, col, ${V3}(side, vy, 1.0));`;
}

/** The events' shader (`vsEvent`, `fsEvent`) in WGSL: group 0 the tracks' uniform (`PLACE_WGSL`'s `U`) and the shown tracks' bits. */
export const EVENT_WGSL = /* wgsl */ `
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
${cutWgsl('u.cutLo', 'u.cutHi', 'u.cutSlab')}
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
  let scope = u.ev.z;${body(true)}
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
`;

export const EVENT_GLSL_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec4 eo;
layout(location = 1) in vec4 ee;
layout(location = 2) in vec4 ek;
uniform mat4 uViewProj;
uniform vec4 uCam;
uniform vec4 uPx;
uniform vec4 uLod;
uniform float uScope;
uniform highp usampler2D uVis; // R32UI, a bit a track; read only when uAllShown is 0
uniform int uAllShown;
uniform int uW;
out vec4 vColour;
out vec3 vDisc;
out vec3 vWorld;
const vec4 NONE = vec4(2.0, 2.0, 2.0, 1.0);
float pxAt(vec3 p) { return uPx.x > 0.0 ? distance(p, uCam.xyz) / uPx.x : uPx.y; }
bool SHOWN(uint i) {
  int word = int(i >> 5u);
  return uAllShown == 1 || ((texelFetch(uVis, ivec2(word % uW, word / uW), 0).x >> (i & 31u)) & 1u) == 1u;
}
vec4 EMIT(vec3 p, vec4 colour, vec3 disc) {
  vColour = colour;
  vDisc = disc;
  vWorld = p;
  return uViewProj * vec4(p, 1.0);
}
vec4 place(uint vid) {
  vec4 cam = uCam;
  float units = uLod.x;
  float size = uLod.y;
  float scope = uScope;${body(false)}
}
void main() {
  vColour = vec4(0.0);
  vDisc = vec3(0.0);
  vWorld = vec3(0.0);
  gl_Position = place(uint(gl_VertexID));
}
`;

export const EVENT_GLSL_FS = `#version 300 es
precision highp float;
in vec4 vColour;
in vec3 vDisc;
in vec3 vWorld;
layout(location = 0) out vec4 outColor;
${CUT_GLSL}
void main() {
  if (cutAway(vWorld)) discard;
  float a = vColour.a;
  vec3 c = vColour.rgb;
  if (vDisc.z > 0.5) {
    float rr = dot(vDisc.xy, vDisc.xy);
    if (rr >= 1.0) discard;
    c = min(vec3(1.0), c * (0.75 + 0.25 * vDisc.y));
    a *= 1.0 - smoothstep(0.85, 1.0, rr);
  }
  if (a <= 0.004) discard;
  outColor = vec4(c, a);
}
`;
