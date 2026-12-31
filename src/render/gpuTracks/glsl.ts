/**
 * The GPU tracks for WebGL2, which has no compute: the place shader
 * (`shader.ts`) as a vertex shader run once a track, its output caught by
 * transform feedback - one instance a track, in track order, read back by the
 * dart draw as instance attributes. The tracks and keys are integer textures.
 *
 * Without compute there is no sorting units into one run a mesh, so here every
 * unit small on screen is a dart (scale 0 otherwise: nothing drawn); the few
 * big enough to be figures are placed on the CPU (`near.ts`) and drawn with
 * the figure batches. Same curve, same culling, same sizes as on WebGPU.
 *
 * Output instance: origin + scale (0: not drawn as a dart), forward + alpha,
 * up + weapon speed (-1: no streak), team colour.
 */

import { CUT_GLSL } from '../../cut/draw';
import { CHUNK_SHIFT, FLAG_GAPS, FLAG_NOSE } from './store';
import { MORE_ALPHA, MORE_GLSL } from './moreWords';
import { GAP_FADE_GLSL } from '../../data/gaps';
import { WRECK_GREY, WRECK_TINT } from '../../figures/wreck';
import { C_AGM, C_SAM, C_SHIP, D_BOMB, D_CHAFF, D_FLARE, D_GROUND, D_HELI, D_MARKER, D_MISC, D_MISSILE, D_ROCKET, D_SHELL, D_STATIC, FADE_FROM_F, FALLBACK_AIR, FALLBACK_GROUND, WEAPON_PX_F, WORD_BASE, WORD_DEAD, WORD_MOVING } from '../symbols/shaderConsts';

const f = (x: number) => (Number.isInteger(x) ? `${x}.0` : `${x}`);

/**
 * \`symbols/lod.ts\` in GLSL, as the WebGPU place shader has it (\`shader.ts\`):
 * how a unit is drawn by its size, a glyph's size, a decoy's fade, a motor's burn.
 */
const FAR_GLSL = `
vec4 farLook(uint dom, float trueLen, bool hasMesh) {
  if (dom == ${D_SHELL}u) return vec4(0.0, 0.0, 0.0, 1.0);
  if (dom == ${D_FLARE}u || dom == ${D_CHAFF}u || dom == ${D_MISC}u) {
    if (dom == ${D_MISC}u && hasMesh && trueLen >= ${WEAPON_PX_F}) return vec4(1.0, 0.0, 0.0, 1.0);
    return vec4(0.0, 1.0, 0.0, 1.0);
  }
  if (dom >= ${D_MISSILE}u && dom <= ${D_ROCKET}u) {
    float fa = hasMesh ? smoothstep(${WEAPON_PX_F} * ${FADE_FROM_F}, ${WEAPON_PX_F}, trueLen) : 0.0;
    return vec4(fa, 1.0 - fa, 0.0, 1.0);
  }
  if (dom == ${D_MARKER}u) return vec4(hasMesh ? 1.0 : 0.0, 0.0, 0.0, 0.0);
  if (uSym.x > 1.5) {
    float fa = hasMesh ? smoothstep(uSym.y * ${FADE_FROM_F}, uSym.y, trueLen) : 0.0;
    return vec4(fa, 1.0 - fa, 0.0, 0.0);
  }
  bool fig = hasMesh && trueLen >= uLod.w;
  bool dartable = dom <= ${D_HELI}u || (dom >= ${D_GROUND}u && dom <= ${D_STATIC}u);
  return vec4(fig ? 1.0 : 0.0, 0.0, !fig && dartable ? 1.0 : 0.0, 0.0);
}
float glyphPx(uint dom) {
  if (dom == ${D_MISSILE}u) return uSym.x > 1.5 ? uSym.z : 22.0;
  if (dom == ${D_ROCKET}u) return 16.0;
  if (dom == ${D_BOMB}u) return 13.0;
  if (dom == ${D_FLARE}u) return 12.0;
  if (dom == ${D_CHAFF}u) return 10.0;
  if (dom == ${D_MISC}u) return 6.0;
  return uSym.z;
}
float chaffMetres(float age) { return 3.0 + 12.0 * min(1.0, max(0.0, age) / 3.0); }
float decoyAlpha(uint dom, float age, float life, float seed) {
  float left = max(0.15, 1.0 - max(0.0, age) / max(0.5, life));
  if (dom == ${D_FLARE}u) return left * (0.8 + 0.2 * sin(seed * 1.7 + uCam.w * 31.0));
  return 0.75 * left;
}
float burnSeconds(uint dom, uint cls) {
  if (dom == ${D_ROCKET}u) return 1.5;
  if (cls == ${C_SAM}u) return 8.0;
  if (cls == ${C_AGM}u) return 5.0;
  if (cls == ${C_SHIP}u) return 0.0;
  return 6.0;
}
`;

/**
 * Keys from their span (`store.ts`: the chunk's, else the track's), times
 * from the playhead: uCam.w, the playhead as a float, and uTLo, what that
 * leaves out (2 ms at five hours, half a metre at 250 m/s).
 */
const SPAN_GLSL = `uniform float uTLo;
// The track's first texel, its first key, its chunk spans' first texel (0: none): set before its keys are read.
int spanTrack;
int spanFirst;
int spanChunks;
// Key j's span: origin xyz + position step, then first time + time step, two texels.
int spanOf(int j) { return spanChunks == 0 ? spanTrack + 2 : spanChunks + ((j - spanFirst) >> ${CHUNK_SHIFT}) * 2; }
float timeAt(int j) {
  uvec4 b = texelFetch(uTracks, at(spanOf(j) + 1), 0);
  return (uintBitsToFloat(b.x) - uCam.w) + float(texelFetch(uKeysA, at(j), 0).y >> 16u) * uintBitsToFloat(b.y) - uTLo;
}
vec4 keyAt(int j) {
  int o = spanOf(j);
  uvec4 a = texelFetch(uTracks, at(o), 0);
  uvec4 b = texelFetch(uTracks, at(o + 1), 0);
  uvec2 k = texelFetch(uKeysA, at(j), 0).xy;
  float t = (uintBitsToFloat(b.x) - uCam.w) + float(k.y >> 16u) * uintBitsToFloat(b.y) - uTLo;
  return vec4(vec3(uintBitsToFloat(a.x), uintBitsToFloat(a.y), uintBitsToFloat(a.z)) + vec3(float(k.x & 0xffffu), float(k.x >> 16u), float(k.y & 0xffffu)) * uintBitsToFloat(a.w), t);
}`;

export const EVAL_GLSL_VS = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D uTracks;   // RGBA32UI, four texels a track
uniform usampler2D uKeysA;    // RG32UI
uniform usampler2D uKeysB;    // R32UI
uniform usampler2D uVis;      // R32UI, a bit a track
uniform int uW;               // the textures' width
uniform int uBack;            // the most keys back a trail may go this frame (0: no trails)
uniform mat4 uViewProj;
uniform vec3 uOrigin;
uniform vec4 uCam;            // camera xyz, playhead t
uniform vec4 uPx;             // focal px (0: orthographic), px size when orthographic, min px, stale s
uniform vec4 uLod;            // units a metre, scale at true size, full figure from px, figure (not dart) from px
uniform vec4 uOpt;            // weapon streak s (<0: weapons hidden), 1 when every track is shown, 1 when greyed bits follow, the shown bits' words
uniform vec4 uSym;            // far mode (0 figure, 1 arrow, 2 symbol), symbol threshold px, symbol px, 1 the fog off
uniform int uKeep;            // the one unit the cut leaves alone (its number and 1; 0: none)
${CUT_GLSL}
out vec4 oOrigin;
out vec4 oForward;
out vec4 oUp;
out vec4 oTeam;

ivec2 at(int n) { return ivec2(n % uW, n / uW); }
uvec4 trackTexel(int i, int k) { return texelFetch(uTracks, at(i * 4 + k), 0); }
${SPAN_GLSL}
${MORE_GLSL}
${FAR_GLSL}
vec4 unpackQ(uint v) {
  ivec4 b = ivec4(int(v << 24u) >> 24, int(v << 16u) >> 24, int(v << 8u) >> 24, int(v & 0x7fffffffu) >> 24);
  return vec4(b) / 127.0;
}
// A gap in the samples follows key j (\`store.ts\` GAP_BIT, the top bit of its attitude word; w is 0 or more).
bool gapAfter(int j) { return (texelFetch(uKeysB, at(j), 0).x & 0x80000000u) != 0u; }
${GAP_FADE_GLSL}
vec3 rot(vec4 q, vec3 v) {
  vec3 t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}
vec3 vel(int j, int first, int last, bool gaps) {
  vec4 o = keyAt(j);
  // A gap ends the track there, either way.
  if (gaps) {
    if (j < last && gapAfter(j)) last = j;
    if (j > first && gapAfter(j - 1)) first = j;
  }
  if (j > first && j < last) {
    vec4 p = keyAt(j - 1);
    vec4 n = keyAt(j + 1);
    float h0 = o.w - p.w;
    float h1 = n.w - o.w;
    return ((o.xyz - p.xyz) / h0) * (h1 / (h0 + h1)) + ((n.xyz - o.xyz) / h1) * (h0 / (h0 + h1));
  }
  if (j < last) { vec4 n = keyAt(j + 1); return (n.xyz - o.xyz) / (n.w - o.w); }
  if (j > first) { vec4 p = keyAt(j - 1); return (o.xyz - p.xyz) / (o.w - p.w); }
  return vec3(0.0);
}
float noseWeight(float v) {
  if (v <= 25.0) return 0.0;
  if (v >= 40.0) return 1.0;
  float x = (v - 25.0) / 15.0;
  return x * x * (3.0 - 2.0 * x);
}
vec3 turnTowards(vec3 a, vec3 d, float w) {
  float c = clamp(dot(a, d), -1.0, 1.0);
  float th = acos(c);
  float k0 = 1.0 - w;
  float k1 = w;
  if (th > 1e-4) {
    float sn = sin(th);
    if (sn > 1e-6) { k0 = sin((1.0 - w) * th) / sn; k1 = sin(w * th) / sn; }
  }
  vec3 r = a * k0 + d * k1;
  float l = length(r);
  return l < 1e-12 ? a : r / l;
}
vec3 squareUp(vec3 f, vec3 u0) {
  vec3 r = u0 - f * dot(u0, f);
  float l = length(r);
  if (l < 1e-4) { r = vec3(0.0, 1.0, 0.0) - f * f.y; l = max(length(r), 1e-12); }
  return r / l;
}

void main() {
  int i = gl_VertexID;
  oOrigin = vec4(0.0);
  oForward = vec4(1.0, 0.0, 0.0, 1.0);
  oUp = vec4(0.0, 1.0, 0.0, -1.0);
  oTeam = vec4(0.0);
  uvec4 t0 = trackTexel(i, 0);
  uvec4 t1 = trackTexel(i, 1);
  uvec4 t3 = trackTexel(i, 3);
  int first = int(t0.x);
  int count = int(t0.y);
  // Another figure at times, or in a vehicle (\`moreWords.ts\`).
  bool more = (t0.z >> 24u) == ${MORE_ALPHA}u;
  // Times are from the playhead.
  float t = 0.0;
  if (count == 0) return;
  if (uOpt.y < 0.5) {
    uint word = texelFetch(uVis, at(i >> 5), 0).x;
    if (((word >> uint(i & 31)) & 1u) == 0u) return;
  }
  if (uOpt.x < 0.0 && !more && (t1.y & 4u) != 0u) return;
  spanTrack = i * 4;
  spanFirst = first;
  spanChunks = int(t1.w) / 4;
  if (timeAt(first) > t) return;
  int last = first + count - 1;
  int lo = first;
  int hi = last + 1;
  for (int it = 0; it < 32; it++) {
    if (hi - lo <= 1) break;
    int mid = (lo + hi) >> 1;
    if (timeAt(mid) <= t) lo = mid; else hi = mid;
  }
  int k = lo;
  uint meshes = t0.w;
  uint flags = t1.y;
  float longest = uintBitsToFloat(t1.x);
  // What it is (\`symbolClass.ts\`), below the gun's "as built": the dart's shape, the glyph, the streak's look.
  uint word = t3.w;
  if (more) {
    // Who sits in a vehicle is drawn as a figure (on the CPU, \`near.ts\`) or not at all.
    if (rides(i)) return;
    spanTrack = i * 4;
    spanFirst = first;
    spanChunks = int(t1.w) / 4;
    int l = lookOf(i, timeAt(k));
    meshes = texelFetch(uTracks, at(l), 0).w;
    uvec4 l1 = texelFetch(uTracks, at(l + 1), 0);
    longest = uintBitsToFloat(l1.x);
    flags = l1.y;
    word = texelFetch(uTracks, at(l + 3), 0).w;
  }
  bool weapon = (flags & 4u) != 0u;
  if (weapon && uOpt.x < 0.0) return;
  vec4 A0 = keyAt(k);
  vec3 P;
  vec3 V;
  float sP = 0.0;
  int kb = k;
  // A gap in its samples after this key (\`data/gaps.ts\`): held there, faded out once its next update is late, then hidden.
  bool gaps = (flags & ${FLAG_GAPS}u) != 0u;
  bool inGap = gaps && k < last && gapAfter(k);
  float gapA = 1.0;
  if (inGap) {
    // The fog off (uSym.w 1): held where last seen, whole, until seen again.
    if (uSym.w < 0.5) {
      float before = k > first && !gapAfter(k - 1) ? A0.w - timeAt(k - 1) : -1.0;
      gapA = gapFade(t - A0.w, before);
      if (gapA <= 0.0) return;
    }
    P = A0.xyz;
    V = vel(k, first, last, true);
  } else if (k == last) {
    float hold = uintBitsToFloat(t3.z);
    if (hold < 1e8 && t - A0.w > (hold > 0.5 ? min(uPx.w, hold - 1.0) : uPx.w)) return;
    P = A0.xyz;
    V = vel(k, first, last, gaps);
  } else {
    kb = k + 1;
    vec4 A1 = keyAt(k + 1);
    float h = A1.w - A0.w;
    float s = clamp((t - A0.w) / h, 0.0, 1.0);
    sP = s;
    vec3 va = vel(k, first, last, gaps);
    vec3 vb = vel(k + 1, first, last, gaps);
    vec3 C = A1.xyz - A0.xyz;
    float cap = 1.5 * length(C);
    float m0 = length(va) * h;
    float m1 = length(vb) * h;
    m0 = m0 > cap ? (cap / m0) * h : h;
    m1 = m1 > cap ? (cap / m1) * h : h;
    float s2 = s * s;
    float s3 = s2 * s;
    // From A0 (h00 = 1 - h01): no sum of two big coordinates.
    P = A0.xyz + ((s3 - 2.0 * s2 + s) * va * m0 + (-2.0 * s3 + 3.0 * s2) * C + (s3 - s2) * vb * m1);
    V = ((6.0 * s2 - 6.0 * s) * -C + (3.0 * s2 - 4.0 * s + 1.0) * va * m0 + (3.0 * s2 - 2.0 * s) * vb * m1) / h;
  }
  float speed = length(V);
  vec3 f = vec3(1.0, 0.0, 0.0);
  vec3 up = vec3(0.0, 1.0, 0.0);
  if ((flags & 2u) != 0u) {
    vec4 qa = unpackQ(texelFetch(uKeysB, at(k), 0).x);
    vec4 qb = unpackQ(texelFetch(uKeysB, at(kb), 0).x);
    float d = dot(qa, qb);
    if (d < 0.0) { qb = -qb; d = -d; }
    float k0 = 1.0 - sP;
    float k1 = sP;
    if (d < 0.9995) {
      float th = acos(min(1.0, d));
      float sn = sin(th);
      k0 = sin((1.0 - sP) * th) / sn;
      k1 = sin(sP * th) / sn;
    }
    vec4 q = normalize(qa * k0 + qb * k1);
    f = rot(q, vec3(1.0, 0.0, 0.0));
    up = rot(q, vec3(0.0, 1.0, 0.0));
    float w = (flags & ${FLAG_NOSE}u) != 0u ? noseWeight(speed / uLod.x) : 0.0;
    if (w > 0.0) { f = turnTowards(f, V / speed, w); up = squareUp(f, up); }
  } else if (speed > 0.2 * uLod.x) {
    f = V / speed;
    up = squareUp(f, vec3(0.0, 1.0, 0.0));
  }
  if ((flags & 1u) == 0u) {
    float l = length(f.xz);
    f = l > 1e-6 ? vec3(f.x / l, 0.0, f.z / l) : vec3(1.0, 0.0, 0.0);
    up = vec3(0.0, 1.0, 0.0);
  }
  uint c = t0.z;
  if (word == 0u) word = (flags & 1u) != 0u ? ${FALLBACK_AIR}u : ${FALLBACK_GROUND}u;
  uint dom = (word >> 16u) & 15u;
  uint cls = word & 255u;
  if (speed > 0.5 * uLod.x) word |= ${WORD_MOVING}u;
  float age = -timeAt(first);
  vec3 team = vec3(float(c & 255u) / 255.0, float((c >> 8u) & 255u) / 255.0, float((c >> 16u) & 255u) / 255.0);
  // Out of combat, not destroyed (ACMI Disabled, \`visibility.ts\` withHidden): its colour half way to grey.
  if (uOpt.z > 0.5 && ((texelFetch(uVis, at(int(uOpt.w) + (i >> 5)), 0).x >> uint(i & 31)) & 1u) != 0u) team = team * 0.5 + 0.25;
  // A wreck between its death and its return to life (\`store.ts\` setDeadSpan): charred grey, negated for its
  // model (\`figures/wreck.ts\`; the glyphs and trails take its size), its symbol crossed out.
  uint dA = t1.y >> 16u;
  if (dA != 0u) {
    float frac = age / max(timeAt(last) + age, 1e-6);
    uint dB = t1.z >> 16u;
    if (frac >= float(dA - 1u) / 65534.0 && (dB == 0u || frac < float(dB - 1u) / 65534.0)) {
      team = -(vec3(${f(WRECK_GREY)}) + ${f(WRECK_TINT)} * team);
      word = (word & ~${WORD_MOVING}u) | ${WORD_DEAD}u;
    }
  }
  oTeam = vec4(team, -${WORD_BASE}.0 - float(word));
  oForward = vec4(f, gapA);
  // The streak's speed; past a motor's burn, a million more (thin smoke).
  float sp = weapon && uOpt.x > 0.0 ? speed : -1.0;
  if (sp >= 0.0 && (dom == ${D_MISSILE}u || dom == ${D_ROCKET}u) && age >= burnSeconds(dom, cls)) sp += 1e6;
  // No streak: how many of its keys back its trail may go before a gap in its samples, as -2 less that (\`TRAIL_GLSL_VS\`).
  if (sp < 0.0 && gaps) {
    int back = 0;
    for (int it = 0; it < uBack; it++) {
      if (k - back <= first || gapAfter(k - back - 1)) break;
      back++;
    }
    if (back < uBack) sp = -2.0 - float(back);
  }
  oUp = vec4(up, sp);
  oOrigin = vec4(P, 0.0);
  // Outside the cut: neither, and the part of its trail inside is (\`LINE_FS\`).
  if (gl_VertexID + 1 != uKeep && cutAway(P)) return;
  // Off screen: neither dart nor glyph (its streak may still show).
  vec4 clip = uViewProj * vec4(P - uOrigin, 1.0);
  if (clip.w <= 0.0) return;
  vec2 ndc = clip.xy / clip.w;
  if (abs(ndc.x) > 1.3 || abs(ndc.y) > 1.3) return;
  float pxSize = uPx.x > 0.0 ? distance(P, uCam.xyz) / uPx.x : uPx.y;
  float trueLen = longest * uLod.y / pxSize;
  // How it is drawn (\`symbols/lod.ts\`): its model is placed on the CPU (\`near.ts\`); here its dart, or its glyph (scale < 0: the glyph's px).
  vec4 look = farLook(dom, trueLen, meshes != 0u);
  if (look.z > 0.5) {
    oOrigin.w = max(uLod.y, uPx.z * pxSize);
  } else if (look.y > 0.0) {
    float gpx = glyphPx(dom);
    float ga = look.y * gapA;
    if (dom == ${D_FLARE}u || dom == ${D_CHAFF}u) {
      ga *= decoyAlpha(dom, age, timeAt(last) + age, float(i));
      if (dom == ${D_CHAFF}u) gpx = clamp(chaffMetres(age) * uLod.x / pxSize, 3.0, 96.0);
    }
    oOrigin.w = -gpx;
    oForward.w = ga;
  }
}
`;

/** The transform feedback pass draws nothing. */
export const EVAL_GLSL_FS = `#version 300 es
precision highp float;
out vec4 o;
void main() { o = vec4(0.0); }
`;

/** A weapon's streak: from it back along its flight, fading, as two-vertex line instances. */
export const STREAK_GLSL_VS = `#version 300 es
precision highp float;
layout(location = 4) in vec4 iOrigin;
layout(location = 5) in vec4 iForward;
layout(location = 6) in vec4 iUp;
layout(location = 7) in vec4 iTeam;
uniform mat4 uViewProj;
uniform vec3 uOrigin;
uniform float uStreak;
out vec4 vColor;
out vec3 vWorld;
void main() {
  uint dom = iTeam.w <= -999.5 ? (uint(-iTeam.w - 999.5) >> 16u) & 15u : 0u;
  if (iUp.w < 0.0 || dom == ${D_CHAFF}u || dom == ${D_MISC}u) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vColor = vec4(0.0); vWorld = vec3(0.0); return; }
  // A missile's smoke (thin once its motor is out), a flare's falling smoke, a bomb's faint wake, a shell's tracer.
  bool burnt = iUp.w >= 1e6;
  float speed = burnt ? iUp.w - 1e6 : iUp.w;
  float secs = uStreak;
  vec3 col = abs(iTeam.rgb);
  float a = 0.9;
  if (dom == ${D_SHELL}u) { secs = 0.06; col = vec3(1.0, 0.82, 0.4); a = 1.0; }
  else if (dom == ${D_FLARE}u) { secs = 1.2; col = vec3(0.78, 0.78, 0.76); a = 0.5; }
  else if (dom == ${D_BOMB}u) { secs = min(secs, 1.0); col = vec3(0.7); a = 0.2; }
  else if (dom == ${D_MISSILE}u || dom == ${D_ROCKET}u) { col = vec3(0.93, 0.93, 0.92); a = burnt ? 0.25 : 0.85; }
  float back = gl_VertexID == 1 ? speed * secs : 0.0;
  vec3 p = iOrigin.xyz - iForward.xyz * back;
  vColor = vec4(col, gl_VertexID == 1 ? 0.0 : a);
  vWorld = p;
  gl_Position = uViewProj * vec4(p - uOrigin, 1.0);
}
`;

/**
 * Trails and drop lines, as the WebGPU place shader writes them (`shader.ts`):
 * one instance a track (its placed instance from the feedback buffer, so a
 * hidden, stale or not yet started unit draws nothing), two vertices a line.
 * Line n is the trail's n-th piece: from where the unit is (n = 0) or its
 * key k - (n - 1) uStep back uStep keys, kept while it begins no older than
 * the trail seconds, fading with age, as many as the busiest unit has keys in
 * that time (`trailWalk.ts` trailLines); the last line is the drop line, straight
 * down to the data's floor. Units off screen draw neither, as on WebGPU.
 * A trail stops where a gap in the unit's samples was: the eval pass gives
 * how many keys back it may go as its streak speed, -2 less that.
 */
export const TRAIL_GLSL_VS = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
layout(location = 4) in vec4 iOrigin;
layout(location = 6) in vec4 iUp;
layout(location = 7) in vec4 iTeam;
uniform usampler2D uTracks;
uniform usampler2D uKeysA;
uniform int uW;
uniform mat4 uViewProj;
uniform vec3 uOrigin;
uniform vec4 uCam;      // camera xyz, playhead t
uniform vec4 uTrail;    // trail seconds (0: none), 1 for drop lines, the floor's height, segments
uniform int uStep;      // keys a piece goes back over: 1, more where all units' pieces would be too many
uniform float uDropWeapons;   // 1: drop lines under weapons too
uniform float uUnits;   // data units a metre
out vec4 vColor;
out vec3 vWorld;

ivec2 at(int n) { return ivec2(n % uW, n / uW); }
${SPAN_GLSL}

void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vColor = vec4(0.0);
  vWorld = vec3(0.0);
  // Placed this frame (the eval pass writes the gun elevation -100 only then), and on screen.
  if (iTeam.w > -99.0) return;
  uint dom = iTeam.w <= -999.5 ? (uint(-iTeam.w - 999.5) >> 16u) & 15u : 0u;
  bool weapon = dom >= ${D_MISSILE}u && dom <= ${D_ROCKET}u;
  bool effect = dom >= ${D_FLARE}u && dom != ${D_MARKER}u;
  // A wreck leaves no trail (\`shader.ts\`).
  bool dead = iTeam.w <= -999.5 && (uint(-iTeam.w - 999.5) & ${WORD_DEAD}u) != 0u;
  vec3 P = iOrigin.xyz;
  vec4 clip = uViewProj * vec4(P - uOrigin, 1.0);
  if (clip.w <= 0.0) return;
  vec2 ndc = clip.xy / clip.w;
  if (abs(ndc.x) > 1.3 || abs(ndc.y) > 1.3) return;
  int n = gl_VertexID / 2;
  bool end = (gl_VertexID % 2) == 1;
  int segs = int(uTrail.w);
  vec3 p;
  float a;
  if (n == segs) {
    if (uTrail.y < 0.5 || P.y - uTrail.z < 1.0 || effect || (weapon && uDropWeapons < 0.5)) return;
    p = end ? vec3(P.x, uTrail.z, P.z) : P;
    a = end ? 0.15 : 0.55;
  } else {
    float W = uTrail.x;
    if (W <= 0.0 || weapon || effect || dead) return;
    int i = gl_InstanceID;
    uvec4 t0 = texelFetch(uTracks, at(i * 4), 0);
    uvec4 t1 = texelFetch(uTracks, at(i * 4 + 1), 0);
    int first = int(t0.x);
    int last = first + int(t0.y) - 1;
    spanTrack = i * 4;
    spanFirst = first;
    spanChunks = int(t1.w) / 4;
    float t = 0.0;
    int lo = first;
    int hi = last + 1;
    for (int it = 0; it < 32; it++) {
      if (hi - lo <= 1) break;
      int mid = (lo + hi) >> 1;
      if (timeAt(mid) <= t) lo = mid; else hi = mid;
    }
    int k = lo;
    // Not back across a gap in its samples (the eval pass's count, \`EVAL_GLSL_VS\`).
    int oldest = iUp.w <= -1.5 ? max(first, k - int(-iUp.w - 1.5)) : first;
    int from = k - (n - 1) * uStep;
    if (n > 0 && (from <= oldest || timeAt(from) < t - W)) return;
    int to = max(oldest, k - n * uStep);
    vec4 key = end ? keyAt(to) : (n == 0 ? vec4(P, t) : keyAt(from));
    // A piece within a metre of where the unit is, at both ends, is not drawn: a thing that stays put
    // (a parked tank, a burnt-out tram) draws nothing, however its samples wobble.
    vec4 other = end ? (n == 0 ? vec4(P, t) : keyAt(from)) : keyAt(to);
    if (distance(key.xyz, P) < uUnits && distance(other.xyz, P) < uUnits) return;
    p = key.xyz;
    a = 0.8 * clamp(1.0 - (t - key.w) / W, 0.0, 1.0);
  }
  vColor = vec4(abs(iTeam.rgb), a);
  vWorld = p;
  gl_Position = uViewProj * vec4(p - uOrigin, 1.0);
}
`;

/** Deaths: a small cross each (three lines), in its team's colour, fading with age, kept some pixels big. */
export const MARK_GLSL_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec4 aMark;     // x, y, z, time
layout(location = 1) in vec4 aColour;   // rgba8, normalised
uniform mat4 uViewProj;
uniform vec3 uOrigin;
uniform vec4 uCam;     // camera xyz, playhead t
uniform vec4 uMark;    // seconds shown, pixels across, focal px (0: orthographic), px size when orthographic
out vec4 vColor;
out vec3 vWorld;
void main() {
  float age = uCam.w - aMark.w;
  vWorld = aMark.xyz;
  if (age < 0.0 || age > uMark.x) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vColor = vec4(0.0); return; }
  float pxSize = uMark.z > 0.0 ? distance(aMark.xyz, uCam.xyz) / uMark.z : uMark.w;
  float r = 0.5 * uMark.y * pxSize;
  int seg = gl_VertexID / 2;
  float side = (gl_VertexID % 2) == 0 ? -1.0 : 1.0;
  vec3 axis = seg == 0 ? vec3(r, 0.0, r) : seg == 1 ? vec3(r, 0.0, -r) : vec3(0.0, 1.4 * r, 0.0);
  vec3 p = aMark.xyz + side * axis;
  vColor = vec4(aColour.rgb, 0.95 * clamp(1.0 - age / uMark.x, 0.3, 1.0));
  vWorld = p;
  gl_Position = uViewProj * vec4(p - uOrigin, 1.0);
}
`;
