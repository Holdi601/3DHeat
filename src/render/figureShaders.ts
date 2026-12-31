/**
 * The shaders that draw instanced figures (`figures/instances.ts`), for both
 * renderers, made from the figures' light (`figures/light.ts`) so that the
 * GPU and the CPU placing can never light a figure differently: the
 * constants are written into the source, the formula is `shade`'s line for
 * line.
 *
 * Vertex inputs: the mesh (position, colour, normal + gloss, tint, how it
 * moves) and the instance (origin + scale, forward + alpha, up + turret yaw,
 * team colour + gun elevation); moving parts as `articulate` in
 * `figures/instances.ts` moves them. Output: the
 * world position (for the distance fade the other scene geometry has), the
 * lit colour and the triangle's feature edges (`figureEdge`).
 */

import { GEAR_UP, GEAR_UP_BELOW, MESH_STRIDE, NO_PITCH, NO_PITCH_BELOW } from '../figures/instances';
import { GUN_TRACK_BELOW, gunWgsl } from './gpuTracks/guns';
import { WRECK_BASE, WRECK_GAIN } from '../figures/wreck';
import { AMBIENT, GROUND_COLOR, KNEE, SHEEN_BASE, SHEEN_COLOR, SHEEN_UP, SKY_COLOR, SUN_COLOR, SUN_DIR, UNLIT } from '../figures/light';
import { SKIN_UV_STEPS } from '../figures/skinLayout';
import { PAINT_WASH, SKIN_DARK, SKIN_HUE, SKIN_SAT, SKIN_SPARE, TINT_CUT, WASH_GAIN, WASH_RANGE } from '../figures/tint';
import { POSE_ROW } from '../figures/clipFigure';
import { ACTION, AIM_STEP, ANKLE, BEHIND, HEEL, SWEEP, ARMS_BOUND, ARMS_UP, CROUCH_DROP, ELBOW_WAY, FOOT_DOWN, FOOT_UP, GAIT_MARK, PERSON_LEAN_MAX, POSE_MARK, SPEED_STEPS, STANCE_MARK, TEAM_WASH, EMPTY_HANDS, WEAPON, SWING, WEAPON_ADS_LIFT, WEAPON_ARMS, WEAPON_HOLD, REACH_STEP, LEVEL_STEPS, WEAPON_WAY, WEAPON_WAYS } from '../figures/personRig';
import { surfaceLightGlsl, surfaceLightWgsl } from './surfaceLight';
import { FOLLOW_CUT_GLSL, followCutWgsl } from './followCut';

/** `values[i]` for an integer shader variable `v` as a chain of choices (no arrays indexed at run time). GLSL. */
function glslPick(v: string, values: readonly string[], none: string): string {
  return values.reduceRight((rest, val, i) => (val === none ? rest : `(${v} == ${i} ? ${val} : ${rest})`), none);
}

/** `glslPick` in WGSL. */
function wgslPick(v: string, values: readonly string[], none: string): string {
  return values.reduceRight((rest, val, i) => (val === none ? rest : `select(${rest}, ${val}, ${v} == ${i})`), none);
}

/**
 * Surface maps (the `surface` shader variants) are drawn in full where one pixel spans at most the first number of
 * the surface atlas's texels, fading out by the second: a far or small figure keeps the plain look and skips the read.
 */
export const SURFACE_FOOT: readonly [number, number] = [4, 8];

/**
 * A part, or a triangle of the scene, at least this opaque is drawn solid: in
 * the first pass, writing its depth. Below it (a propeller's disc, a canopy,
 * smoke, fire, a blast, a glow) it is see-through and drawn in a pass of its
 * own after everything solid and the see-through structures, depth tested but
 * not writing depth: what is behind it must still be drawn, and seen through it.
 */
export const SEE_THROUGH_BELOW = 0.995;

/** Whether a figure mesh (`MESH_STRIDE` floats a vertex, alpha the seventh) has a see-through part. */
export function seeThrough(data: Float32Array): boolean {
  for (let i = 6; i < data.length; i += MESH_STRIDE) if (data[i] < SEE_THROUGH_BELOW) return true;
  return false;
}

const f = (v: number) => {
  const s = String(Number(v.toPrecision(9)));
  return /[.eE]/.test(s) ? s : `${s}.0`;
};
const v3 = (fn: string, a: readonly number[]) => `${fn}(${f(a[0])}, ${f(a[1])}, ${f(a[2])})`;

/** `shade` in GLSL ES 3.0. */
function glslShade(): string {
  return `
vec3 shadeFigure(vec3 base, vec3 n, float gloss) {
  if (n.x == 0.0 && n.y == 0.0 && n.z == 0.0) return min(vec3(1.0), base * ${f(UNLIT)});
  float sun = max(0.0, dot(n, ${v3('vec3', SUN_DIR)}));
  float h = 0.5 + 0.5 * n.y;
  float up = max(0.0, n.y);
  float sheen = gloss * (${f(SHEEN_BASE)} + ${f(SHEEN_UP)} * up * up);
  vec3 ground = ${v3('vec3', GROUND_COLOR)};
  vec3 light = ${f(AMBIENT)} + ground + (${v3('vec3', SKY_COLOR)} - ground) * h + ${v3('vec3', SUN_COLOR)} * sun;
  vec3 c = base * light + sheen * ${v3('vec3', SHEEN_COLOR)};
  return min(c, vec3(${f(KNEE)})) + ${f(1 - KNEE)} * (1.0 - exp(-max(c - ${f(KNEE)}, vec3(0.0)) / ${f(1 - KNEE)}));
}`;
}

/**
 * The figures' light with surface maps (GLSL ES 3.0): `surfaceLight` (`surfaceLight.ts`) under the figures' sun and
 * hemisphere, glass's sheen on top, through the same knee as `shadeFigure`.
 */
function glslShadeSurface(): string {
  return `${surfaceLightGlsl()}
vec3 shadeSurface(vec3 base, vec3 n, vec3 v, vec4 surf, float gloss) {
  float up = max(0.0, n.y);
  vec3 ground = ${v3('vec3', GROUND_COLOR)};
  vec3 c = surfaceLight(base, n, v, ${v3('vec3', SUN_DIR)}, surf.z, surf.w, 1.0, ${v3('vec3', SUN_COLOR)}, ${v3('vec3', SKY_COLOR)}, ground, ${f(AMBIENT)});
  c += gloss * (${f(SHEEN_BASE)} + ${f(SHEEN_UP)} * up * up) * ${v3('vec3', SHEEN_COLOR)};
  return min(c, vec3(${f(KNEE)})) + ${f(1 - KNEE)} * (1.0 - exp(-max(c - ${f(KNEE)}, vec3(0.0)) / ${f(1 - KNEE)}));
}`;
}

function wgslShadeSurface(): string {
  return `${surfaceLightWgsl()}
fn shadeSurface(base : vec3<f32>, n : vec3<f32>, v : vec3<f32>, surf : vec4<f32>, gloss : f32) -> vec3<f32> {
  let up = max(0.0, n.y);
  let ground = ${v3('vec3<f32>', GROUND_COLOR)};
  var c = surfaceLight(base, n, v, ${v3('vec3<f32>', SUN_DIR)}, surf.z, surf.w, 1.0, ${v3('vec3<f32>', SUN_COLOR)}, ${v3('vec3<f32>', SKY_COLOR)}, ground, ${f(AMBIENT)});
  c = c + gloss * (${f(SHEEN_BASE)} + ${f(SHEEN_UP)} * up * up) * ${v3('vec3<f32>', SHEEN_COLOR)};
  return min(c, vec3<f32>(${f(KNEE)})) + ${f(1 - KNEE)} * (1.0 - exp(-max(c - vec3<f32>(${f(KNEE)}), vec3<f32>(0.0)) / ${f(1 - KNEE)}));
}`;
}

/** `shade` in WGSL. */
function wgslShade(): string {
  return `
fn shadeFigure(base : vec3<f32>, n : vec3<f32>, gloss : f32) -> vec3<f32> {
  if (n.x == 0.0 && n.y == 0.0 && n.z == 0.0) { return min(vec3<f32>(1.0), base * ${f(UNLIT)}); }
  let sun = max(0.0, dot(n, ${v3('vec3<f32>', SUN_DIR)}));
  let h = 0.5 + 0.5 * n.y;
  let up = max(0.0, n.y);
  let sheen = gloss * (${f(SHEEN_BASE)} + ${f(SHEEN_UP)} * up * up);
  let ground = ${v3('vec3<f32>', GROUND_COLOR)};
  let light = ${f(AMBIENT)} + ground + (${v3('vec3<f32>', SKY_COLOR)} - ground) * h + ${v3('vec3<f32>', SUN_COLOR)} * sun;
  let c = base * light + sheen * ${v3('vec3<f32>', SHEEN_COLOR)};
  return min(c, vec3<f32>(${f(KNEE)})) + ${f(1 - KNEE)} * (1.0 - exp(-max(c - vec3<f32>(${f(KNEE)}), vec3<f32>(0.0)) / ${f(1 - KNEE)}));
}`;
}

/**
 * The feature edges (`markEdges` in `figures/instances.ts`): a thin dark line
 * along each crease and rim, a pixel wide whatever the distance, so add-on
 * armour, bricks, bins and sight heads stand out from the plates they sit on
 * the way they do in a recognition drawing. Faded out on triangles only a few
 * pixels across, so a small or far figure keeps its colour instead of turning
 * into lines. The vertex shader turns the edge code into a barycentric
 * (a side that is no feature held at 1); the fragment shader reads how many
 * pixels the fragment is from the nearest feature side and how big its
 * triangle is on screen.
 */
export const EDGE_DARK = 0.5;
/** Triangles under the first size (pixels, across) get no lines, over the second full ones. */
export const EDGE_FADE: readonly [number, number] = [3, 9];

function glslEdgeOf(): string {
  return `
vec3 edgeOf(float code) {
  if (code < 0.5) return vec3(1.0);
  float c = code - 1.0;
  float k = mod(c, 3.0);
  float m = floor(c / 3.0 + 0.01);
  vec3 b = vec3(k < 0.5 ? 1.0 : 0.0, abs(k - 1.0) < 0.5 ? 1.0 : 0.0, k > 1.5 ? 1.0 : 0.0);
  return max(b, vec3(mod(m, 2.0) > 0.5 ? 1.0 : 0.0, mod(floor(m / 2.0), 2.0) > 0.5 ? 1.0 : 0.0, m > 3.5 ? 1.0 : 0.0));
}`;
}

function wgslEdgeOf(): string {
  return `
fn edgeOf(code : f32) -> vec3<f32> {
  if (code < 0.5) { return vec3<f32>(1.0); }
  let c = u32(code - 0.5);
  let k = c % 3u;
  let m = c / 3u;
  let b = vec3<f32>(select(0.0, 1.0, k == 0u), select(0.0, 1.0, k == 1u), select(0.0, 1.0, k == 2u));
  return max(b, vec3<f32>(f32(m & 1u), f32((m >> 1u) & 1u), f32((m >> 2u) & 1u)));
}`;
}

/** How dark the feature line makes a fragment: 1 none, \`EDGE_DARK\` on a line of a big triangle. Derivatives: call in uniform flow. */
function glslEdgeShade(): string {
  return `
float edgeShade(vec3 e) {
  vec3 w = max(fwidth(e), vec3(1e-6));
  vec3 px = e / w;
  float near = min(px.x, min(px.y, px.z));
  vec3 across = mix(1.0 / w, vec3(1e6), step(0.999, e));
  float size = min(across.x, min(across.y, across.z));
  float line = (1.0 - smoothstep(0.35, 1.35, near)) * smoothstep(${f(EDGE_FADE[0])}, ${f(EDGE_FADE[1])}, size);
  return 1.0 - ${f(EDGE_DARK)} * line;
}`;
}

function wgslEdgeShade(): string {
  return `
fn edgeShade(e : vec3<f32>) -> f32 {
  let w = max(fwidth(e), vec3<f32>(1e-6));
  let px = e / w;
  let near = min(px.x, min(px.y, px.z));
  let across = mix(1.0 / w, vec3<f32>(1e6), step(vec3<f32>(0.999), e));
  let size = min(across.x, min(across.y, across.z));
  let line = (1.0 - smoothstep(0.35, 1.35, near)) * smoothstep(${f(EDGE_FADE[0])}, ${f(EDGE_FADE[1])}, size);
  return 1.0 - ${f(EDGE_DARK)} * line;
}`;
}

/**
 * A vertex's colour as its tint word says (`figures/tint.ts`): times the team's colour (a built figure's team part),
 * or a model's paint washed with it at its own lightness; else its own. GLSL ES 3.0.
 */
function glslLook(): string {
  const [h, sa, dk] = [SKIN_HUE.map(f), SKIN_SAT.map(f), SKIN_DARK.map(f)];
  return `
// How skin-like a colour is (figures/tint.ts skinLike).
float skinLike(vec3 c) {
  if (c.x < c.y || c.y < c.z) return 0.0;
  float span = c.x - c.z;
  if (span <= 0.0001) return 0.0;
  float hu = (c.y - c.z) / span;
  float sa = span / max(c.x, 0.0001);
  return smoothstep(${h[0]}, ${h[1]}, hu) * (1.0 - smoothstep(${h[2]}, ${h[3]}, hu)) * smoothstep(${sa[0]}, ${sa[1]}, sa) * (1.0 - smoothstep(${sa[2]}, ${sa[3]}, sa)) * smoothstep(${dk[0]}, ${dk[1]}, c.x);
}
vec3 lookColour(vec3 own, vec3 team, float tw) {
  vec3 base = own;
  float bits = floor(tw);
  if (bits > 1.5) {
    float k = clamp(dot(own, vec3(0.299, 0.587, 0.114)) * ${f(WASH_GAIN)}, ${f(WASH_RANGE[0])}, ${f(WASH_RANGE[1])});
    // A fraction on the word: how much of the team's colour (a person's team colour strength, personRig.ts).
    // A person's: skin-coloured texels spared by half (SKIN_SPARE).
    float wa = tw - bits > 0.004 ? (tw - bits) * (1.0 - ${f(SKIN_SPARE)} * skinLike(own)) : ${f(PAINT_WASH)};
    base = mix(own, min(team * k, vec3(1.0)), wa);
  }
  if (mod(bits, 2.0) > 0.5) base = team * base;
  return base;
}`;
}

function wgslLook(): string {
  const [h, sa, dk] = [SKIN_HUE.map(f), SKIN_SAT.map(f), SKIN_DARK.map(f)];
  return `
// How skin-like a colour is (figures/tint.ts skinLike).
fn skinLike(c : vec3<f32>) -> f32 {
  if (c.x < c.y || c.y < c.z) { return 0.0; }
  let span = c.x - c.z;
  if (span <= 0.0001) { return 0.0; }
  let hu = (c.y - c.z) / span;
  let sa = span / max(c.x, 0.0001);
  return smoothstep(${h[0]}, ${h[1]}, hu) * (1.0 - smoothstep(${h[2]}, ${h[3]}, hu)) * smoothstep(${sa[0]}, ${sa[1]}, sa) * (1.0 - smoothstep(${sa[2]}, ${sa[3]}, sa)) * smoothstep(${dk[0]}, ${dk[1]}, c.x);
}
fn lookColour(own : vec3<f32>, team : vec3<f32>, tw : f32) -> vec3<f32> {
  var base = own;
  let bits = floor(tw);
  if (bits > 1.5) {
    let k = clamp(dot(own, vec3<f32>(0.299, 0.587, 0.114)) * ${f(WASH_GAIN)}, ${f(WASH_RANGE[0])}, ${f(WASH_RANGE[1])});
    // A fraction on the word: how much of the team's colour (a person's team colour strength, personRig.ts).
    // A person's: skin-coloured texels spared by half (SKIN_SPARE).
    let wa = select(${f(PAINT_WASH)}, (tw - bits) * (1.0 - ${f(SKIN_SPARE)} * skinLike(own)), tw - bits > 0.004);
    base = mix(own, min(team * k, vec3<f32>(1.0)), vec3<f32>(wa));
  }
  if (bits - 2.0 * floor(bits * 0.5) > 0.5) { base = team * base; }
  return base;
}`;
}

/**
 * The figures' fragment shader in GLSL ES 3.0: the scene's distance fade, the feature lines. `skin`: the variant that
 * draws a mesh with its atlas (`figures/skinLayout.ts`): the texel where a vertex has a place in it, cut-outs, and the
 * light per pixel (the colour is only known here).
 */
export function figureGlslFs(skin = false, surface = false): string {
  const surf = skin && surface;
  return `#version 300 es
precision highp float;
in vec4 vColor;
in vec3 vWorld;
in vec3 vEdge;
flat in float vSolid;
${
  skin
    ? `in vec3 vNormal;
in float vGloss;
in vec2 vUv;
// Whether the triangle is in the atlas, its cut-out threshold, its tint word; the team's colour.
flat in vec3 vSkin;
flat in vec3 vTeam;
uniform sampler2D uSkin;`
    : ''
}${
  surf
    ? `
// The figure's position from its origin, turned into the world (the tangent frame's derivatives); the surface atlas.
in vec3 vLocal;
uniform sampler2D uSurface;`
    : ''
}
uniform vec3  uCameraPos;
uniform float uFadeStart;
uniform float uFadeEnd;
// 0 every part, 1 the solid parts only, 2 the see-through ones only (SEE_THROUGH_BELOW).
uniform float uAlphaPass;
layout(location = 0) out vec4 outColor;
// Who stands between the follow camera and the unit it follows is cut like the level (\`followCut.ts\` figureCutFor).
${FOLLOW_CUT_GLSL}${glslEdgeShade()}${skin ? `${glslShade()}${glslLook()}` : ''}${surf ? glslShadeSurface() : ''}
void main() {
${
  skin
    ? `  vec4 tex = texture(uSkin, vUv);
  float k = edgeShade(vEdge);${
      surf
        ? `
  vec2 duv1 = dFdx(vUv);
  vec2 duv2 = dFdy(vUv);
  vec3 dp1 = dFdx(vLocal);
  vec3 dp2 = dFdy(vLocal);`
        : ''
    }
  if (uAlphaPass > 0.5 && (uAlphaPass < 1.5) != (vSolid > 0.5)) discard;
  if (followAway(vWorld)) discard;
  bool inAtlas = vSkin.x > 0.5;
  if (inAtlas && tex.a < vSkin.y) discard;
  vec3 own = inAtlas ? tex.rgb : vColor.rgb;
  vec3 base = lookColour(own, vTeam, vSkin.z);
  if (vTeam.r < 0.0) base = -vTeam * (${f(WRECK_BASE)} + ${f(WRECK_GAIN)} * dot(own, vec3(0.299, 0.587, 0.114)));
  float nl = length(vNormal);
  vec3 lit = shadeFigure(base, nl > 1e-6 ? vNormal / nl : vec3(0.0), vGloss);${
      surf
        ? `
  // Surface maps where the figure is near enough to show them (SURFACE_FOOT), faded in: no read past that.
  vec2 ts = vec2(textureSize(uSurface, 0));
  float foot = max(length(duv1 * ts), length(duv2 * ts));
  float w = inAtlas && nl > 1e-6 ? 1.0 - smoothstep(${f(SURFACE_FOOT[0])}, ${f(SURFACE_FOOT[1])}, foot) : 0.0;
  if (w > 0.0) {
    vec4 sm = textureGrad(uSurface, vUv, duv1, duv2);
    vec3 n0 = vNormal / nl;
    vec3 nn = surfaceNormal(n0, dp1, dp2, duv1, duv2, sm.xy, 1.0);
    lit = mix(lit, shadeSurface(base, nn, normalize(uCameraPos - vWorld), sm, vGloss), w);
  }`
        : ''
    }
  float a = vColor.a * (inAtlas && vSolid < 0.5 ? tex.a : 1.0);`
    : `  if (uAlphaPass > 0.5 && (uAlphaPass < 1.5) != (vSolid > 0.5)) discard;
  if (followAway(vWorld)) discard;
  float k = edgeShade(vEdge);
  vec3 lit = vColor.rgb;
  float a = vColor.a;`
}
  float d = distance(vWorld, uCameraPos);
  float fade = 1.0 - smoothstep(uFadeStart, uFadeEnd, d);
  if (fade <= 0.001) discard;
  outColor = vec4(lit * k, a * fade);
}
`;
}

/**
 * A figures' fragment shader (`figureGlslFs`) with the globe's logarithmic depth (`globe/glCommon.ts` DEPTH_GLSL): there
 * one picture reaches from a street to the horizon of the whole earth, and the ground's depth is written the same way.
 */
export function withLogDepth(fs: string): string {
  const end = '  outColor = vec4(lit * k, a * fade);\n}';
  return fs.replace('void main() {', 'uniform float uLogC;\nvoid main() {').replace(end, `${end.slice(0, -1)}  gl_FragDepth = log2(1.0 + 1.0 / gl_FragCoord.w) * uLogC;\n}`);
}

/** A person's limb (`personRig.ts` `personArticulate`): the gait word A (yaw slot), the pose word B (elevation slot), the stance word C (the up axis's x). GLSL ES 3.0. */
function glslPerson(): string {
  return `
// The leg of personRig.ts legAt: the foot's way and height, the hip's height, the foot's own turn.
vec4 personLegAt(float psi, float beta, float S, float lift, float R, float L, float run) {
  float half0 = beta * S * 0.5;
  float back = min(${f(BEHIND)} * L, 0.3 * half0);
  float fore = half0 - back;
  float aft = half0 + back;
  float over = sqrt(max(R * R - fore * fore, 0.0));
  float heel = min(${f(HEEL)} * L, R - over);
  float low = over + heel;
  float toe = low - sqrt(max(R * R - aft * aft, 0.0));
  float foot = ${f(ANKLE)} * L;
  if (psi < beta) {
    float xf = fore - S * psi;
    float z = sqrt(max(R * R - xf * xf, 0.0));
    float hip = min(low + (0.4 - 0.7 * run) * max(0.0, z - low), R);
    float e = max(0.0, hip - z);
    return vec4(xf, e, hip + foot, xf > 0.0 ? e / (0.1 * L) : -e / (0.16 * L));
  }
  float q = (psi - beta) / (1.0 - beta);
  float m = -S * (1.0 - beta);
  float q2 = q * q;
  float q3 = q2 * q;
  float way = 3.0 * q2 - 2.0 * q3;
  float xs = (way - 1.0) * aft + (q3 - 2.0 * q2 + q) * m + way * fore + (q3 - q2) * m;
  float su = sin(${f(Math.PI)} * q);
  return vec4(xs, mix(toe, heel, way) + lift * su, min(low + 0.12 * L * su, R) + foot, mix(-toe / (0.16 * L), heel / (0.1 * L), way));
}
vec3 personRotZ(vec3 o, vec2 c, float a, float w, bool point) {
  if (w <= 0.0) return o;
  vec2 cc = point ? c : vec2(0.0);
  vec2 d = o.xy - cc;
  float cs = cos(a);
  float sn = sin(a);
  vec2 r = vec2(d.x * cs - d.y * sn, d.x * sn + d.y * cs) + cc;
  return vec3(mix(o.xy, r, w), o.z);
}
vec3 personRotX(vec3 o, vec2 c, float a, float w, bool point) {
  if (w <= 0.0) return o;
  vec2 cc = point ? c : vec2(0.0);
  vec2 d = o.yz - cc;
  float cs = cos(a);
  float sn = sin(a);
  vec2 r = vec2(d.x * cs - d.y * sn, d.x * sn + d.y * cs) + cc;
  return vec3(o.x, mix(o.yz, r, w));
}
// \`own\`: a textured model's corner (in the atlas): only its paint (TINT_WASH) takes the team's colour, its face,
// skin and hair keep their own colours (washed, faces turned violet). A built figure is washed all over as before.
float personTint(float tw, float B, bool own) {
  if (B < ${f(POSE_MARK - 0.5)}) return tw;
  uint t = uint(B) & 3u;
  if (t == 3u || mod(floor(tw), 2.0) > 0.5) return tw;
  if (t == 0u) return 0.0;
  if (own && mod(floor(floor(tw) * 0.5), 2.0) < 0.5) return tw;
  return 2.0 + (t == 1u ? ${f(TEAM_WASH[1])} : ${f(TEAM_WASH[2])});
}
vec3 personRotY(vec3 o, vec2 c, float a, float w, bool point) {
  if (w <= 0.0) return o;
  vec2 cc = point ? c : vec2(0.0);
  vec2 d = o.xz - cc;
  float cs = cos(a);
  float sn = sin(a);
  vec2 r = vec2(d.x * cs - d.y * sn, d.x * sn + d.y * cs) + cc;
  vec2 q = mix(o.xz, r, w);
  return vec3(q.x, o.y, q.y);
}
// The arm on a weapon (personRig.ts holdArm): two bones solved to the hand.
vec3 personTurnArc(vec3 o, vec3 c, vec3 a, vec3 b, float w) {
  vec3 v = o - c;
  vec3 k = cross(a, b);
  float cs = dot(a, b);
  return c + mix(v, v * cs + cross(k, v) + k * dot(k, v) / max(1e-3, 1.0 + cs), w);
}
vec3 personHoldArm(vec3 o, vec3 s, vec3 e, float f, float side, float ahead, float lift, float wP, float wQ, bool point) {
  vec3 fore = normalize(vec3(0.25, -1.0, 0.04 * side));
  vec3 g = personRotZ(e + f * fore, e.xy, ${f(WEAPON_ARMS[WEAPON.ready][0])}, 1.0, true);
  g = personRotZ(g, s.xy, ${f(WEAPON_ARMS[WEAPON.ready][1])}, 1.0, true);
  g = personRotY(g, s.xz, -side * ${f(WEAPON_ARMS[WEAPON.ready][2])}, 1.0, true) - s;
  float a = max(1e-3, length(e - s));
  float most = a + f - 0.004;
  vec3 t = vec3(g.x, g.y + lift, side < 0.0 ? -2.0 * s.z - g.z : g.z);
  if (side < 0.0) t.x = max(min(t.x + ahead, sqrt(max(0.0, most * most - t.y * t.y - t.z * t.z))), min(t.x, 0.0));
  float l = max(1e-3, length(t));
  float d = clamp(l, abs(a - f) + 0.004, most);
  vec3 u = t / l;
  vec3 way = vec3(${f(ELBOW_WAY[0])}, ${f(ELBOW_WAY[1])}, ${f(ELBOW_WAY[2])} * side);
  vec3 n = way - u * dot(way, u);
  float c = clamp((a * a + d * d - f * f) / (2.0 * a * d), -1.0, 1.0);
  vec3 eb = u * c + n * (sqrt(1.0 - c * c) / max(1e-3, length(n)));
  vec3 was = (e - s) / a;
  fore = personTurnArc(fore, vec3(0.0), was, eb, 1.0);
  vec3 to = (u * d - eb * a) / f;
  o = personTurnArc(o, point ? s : vec3(0.0), was, eb, wP);
  return personTurnArc(o, point ? s + eb * a : vec3(0.0), fore, to, wQ);
}
vec3 personPose(vec3 p0, float A, float B, float C, bool point) {
  // No words (a renderer pass that knows nothing of people): as built.
  if (A < ${f(GAIT_MARK - 0.5)} && B < ${f(POSE_MARK - 0.5)}) return p0;
  vec3 P = aArt0.yzw;
  vec3 Q = aArt1.xyz;
  float limb = floor(aArt1.w + 0.0005);
  if (limb < 0.5) return p0;
  float wQ = clamp((aArt1.w - limb) / 0.99, 0.0, 1.0);
  float wP = aArt2.x;
  float L = max(floor(-aArt2.y) / 1000.0, 0.05);
  float a0 = A > ${f(GAIT_MARK - 0.5)} ? A - ${f(GAIT_MARK)} : 0.0;
  float ai = floor(a0);
  float phase = a0 - ai;
  float v = mod(ai, 256.0) / ${f(SPEED_STEPS)};
  float lean = 0.0;
  float aim = 0.0;
  float pr = 0.0;
  int act = 0;
  if (B > ${f(POSE_MARK - 0.5)}) {
    uint b = uint(B) - ${POSE_MARK}u;
    lean = float((b >> 2u) & 31u) / 15.0 - 1.0;
    aim = (float((b >> 7u) & 127u) - 63.0) * ${f(AIM_STEP)};
    act = int((b >> 14u) & 7u);
    pr = float((b >> 17u) & 63u) / 63.0;
  }
  int reach = 0;
  float stance = 0.0;
  float side = 1.0;
  float legs = 0.0;
  float air = 0.0;
  if (C > ${f(STANCE_MARK - 0.5)}) {
    uint c = uint(C) - ${STANCE_MARK}u;
    stance = float(c & 255u) / ${f(LEVEL_STEPS)};
    if (((c >> 10u) & 1u) == 1u) side = -1.0;
    legs = (float((c >> 11u) & 127u) - 63.0) / 63.0 * ${f(Math.PI / 2)};
    air = float((c >> 18u) & 7u) / 7.0;
    reach = int(4u * ((c >> 8u) & 3u) + ((c >> 21u) & 3u));
  }
  float lie = clamp(stance - 1.0, 0.0, 1.0);
  float up = 1.0 - lie;
  float crouch = stance <= 1.0 ? stance : up;
  if (act == 3) crouch = max(crouch, pr * up);
  // The weapon state in whole 63rds, EMPTY_HANDS over it where the hands hold no item (personRig.ts itemAway).
  // A shot carries the state it is fired from, a reload has the weapon before the chest (firePart).
  int raw = int(floor(pr * 63.0 + 0.5));
  // A throw or a slash (personRig.ts SWING, swingTurn).
  bool swings = act == ${ACTION.fire} && raw >= ${SWING};
  float sw = (float(raw - ${SWING}) + 0.5) / ${f(64 - SWING)};
  float swing = swings ? (1.3 * smoothstep(0.0, 0.4, sw) - 1.9 * smoothstep(0.4, 0.58, sw) + 0.6 * smoothstep(0.62, 1.0, sw)) * up : 0.0;
  int wraw = act == ${ACTION.weapon} ? raw : swings ? ${WEAPON.single} : act == ${ACTION.fire} ? raw >> 3 : act == ${ACTION.reload} ? ${WEAPON.ready} : 0;
  if (act == ${ACTION.fire}) pr = swings ? 1.0 : float(raw & 7) / 7.0;
  if (act == ${ACTION.weapon} && wraw < ${WEAPON_WAY} && (wraw & 7) == ${WEAPON.cower}) crouch = max(crouch, up);
  // Killed: over backwards from standing or kneeling; who lies stays lying.
  float fall = act == 5 ? pr * up : 0.0;
  float alive = act == 5 ? 1.0 - pr : 1.0;
  float vn = v / L;
  float run = smoothstep(1.8, 3.6, vn);
  float S = v > 0.0 ? L * (1.0 + 0.43 * max(vn, 0.5)) * min(1.0, vn / 0.5) * up : 0.0;
  float beta = min(0.62 - 0.24 * run, ${f(SWEEP)} * L / max(S, 1e-4));
  float lift = L * (0.1 + 0.18 * run) * min(1.0, vn / 0.5) * up;
  float R = ${f(0.995 - ANKLE)} * L;
  vec4 fl = personLegAt(phase, beta, S, lift, R, L, run);
  vec4 fr = personLegAt(fract(phase + 0.5), beta, S, lift, R, L, run);
  // In the air one knee up, the other leg behind; crouched and still one foot before the other.
  air = air * up * alive;
  float apart = 0.2 * L * max(crouch, 0.35 * up) * (1.0 - min(1.0, vn / 0.5)) * (1.0 - air);
  fl = mix(fl, vec4(0.12, 0.3, 1.0, 0.0) * L, air) + vec4(apart, 0.0, 0.0, 0.0);
  fr = mix(fr, vec4(-0.18, 0.16, 1.0, 0.0) * L, air) - vec4(apart, 0.0, 0.0, 0.0);
  // On a ladder (personRig.ts climbArms): a hand and the other foot up in turn.
  float climb = act == ${ACTION.cuffed} && raw < 63 ? min(1.0, float(raw) / 62.0) * up : 0.0;
  float turn = sin(${f(2 * Math.PI)} * phase);
  fl = mix(fl, vec4(0.24, 0.2 + 0.2 * turn, 1.0, 0.0) * L, climb);
  fr = mix(fr, vec4(0.24, 0.2 - 0.2 * turn, 1.0, 0.0) * L, climb);
  fl.w *= 1.0 - crouch;
  fr.w *= 1.0 - crouch;
  float hipY = min(${f(0.995)} * L, min(fl.z, fr.z)) - crouch * (${f(CROUCH_DROP)} - 0.1 * min(1.0, vn / 0.5)) * L;
  aim *= alive;
  bool holds = abs(limb - 1.0) < 0.5 || (limb > 6.5 && limb < 7.5);
  float tau = (holds ? clamp(0.5 * aim, -0.6, 0.6) * up : 0.0) - crouch * 0.35 * alive + 0.012 * sin(1.9 * uSpinTime + 6.283 * phase) * alive + (side > 0.0 ? 0.3 * lie : 0.0) - 0.12 * run * up * alive;
  float roll = lean * ${f(PERSON_LEAN_MAX)} * alive;
  float hold = 0.0;
  float nod = 0.0;
  float sp = sin(${f(Math.PI)} * pr);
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
  int way = wraw - ${WEAPON_WAY};
  int wcode = way >= 0 ? ${WEAPON.ready} : min(wraw & 7, ${WEAPON_ARMS.length - 1});
  int wto = way < 0 ? 0 : way < 16 ? ${WEAPON_WAYS[0]} : way < 32 ? ${WEAPON_WAYS[1]} : ${WEAPON_WAYS[2]};
  float wm = way < 0 ? 0.0 : (float(way & 15) + 0.5) / 16.0;
  if (act == ${ACTION.weapon} || act == ${ACTION.fire}) hold += mix(${glslPick('wcode', WEAPON_HOLD.map((v) => f(v)), f(0))}, ${glslPick('wto', WEAPON_HOLD.map((v) => f(v)), f(0))}, wm) * up + swing;
  // What the eyes and the weapon turn by to stay on the aim, whatever the body under them does.
  float level = (aim - tau) * alive + side * lie * ${f(Math.PI / 2)};
  vec3 o = p0;
  if (limb > 1.5 && limb < 3.5) {
    bool left = limb < 2.5;
    vec4 f = left ? fl : fr;
    // Lying: the legs a little apart, drawn up in turn while crawling.
    float s = left ? -1.0 : 1.0;
    float crawl = lie * (0.1 + min(1.0, vn / 0.3) * (0.25 + 0.25 * sin(${f(2 * Math.PI)} * phase + (left ? 0.0 : ${f(Math.PI)}))));
    o = personRotX(o, Q.yz, s * 1.4 * (crawl - 0.1 * lie), wQ, point);
    o = personRotX(o, P.yz, -s * crawl, wP, point);
    float ty = f.y + ${f(ANKLE)} * L - hipY;
    float d = clamp(length(vec2(f.x, ty)), 0.05 * L, R);
    float la = max(0.02 * L, length(vec2(Q.x - P.x, P.y - Q.y)));
    float lb = max(0.02 * L, ${f(1 - ANKLE)} * L - (P.y - Q.y));
    float th1 = atan(f.x, -ty) + acos(clamp((la * la + d * d - lb * lb) / (2.0 * la * d), -1.0, 1.0));
    float K = acos(clamp((la * la + lb * lb - d * d) / (2.0 * la * lb), -1.0, 1.0));
    float th2 = th1 - (${f(Math.PI)} - K);
    float th1r = atan(Q.x - P.x, P.y - Q.y);
    // The foot flat on the ground as far as an ankle goes.
    if (point) o = personRotZ(o, vec2(Q.x, ${f(ANKLE)} * L), (f.w - clamp(th2, ${f(-FOOT_DOWN)}, ${f(FOOT_UP)})) * up, 1.0 - smoothstep(0.07 * L, 0.11 * L, p0.y), point);
    o = personRotZ(o, Q.xy, th2 - th1 + th1r, wQ, point);
    o = personRotZ(o, P.xy, th1 - th1r, wP, point);
    // The legs the way they walk.
    o = personRotY(o, P.xz, legs * up * alive, wP, point);
  } else if (limb > 3.5 && limb < 5.5) {
    float xo = limb < 4.5 ? fr.x + apart : fl.x - apart;
    float elbow = 0.12 + 0.9 * run * up + 0.5 * lie;
    float shoulder = 0.9 * atan(xo, L) * (1.0 - 0.5 * crouch) + 0.6 * air + (side < 0.0 ? 0.3 : 2.4) * lie;
    // Hands up, or bound behind the back (personRig.ts ARMS_UP, ARMS_BOUND).
    vec3 arms = act == ${ACTION.surrender} ? vec3(${ARMS_UP.map(f).join(', ')}) : vec3(${ARMS_BOUND.map(f).join(', ')});
    float k = act == ${ACTION.surrender} ? pr * up * alive : act == ${ACTION.cuffed} && raw > 62 ? pr * alive : 0.0;
    elbow = mix(elbow, arms.x, k);
    shoulder = mix(shoulder, arms.y, k);
    float high = 0.5 + (limb < 4.5 ? -0.5 : 0.5) * turn;
    elbow = mix(elbow, 1.2 - 0.8 * high, climb);
    shoulder = mix(shoulder, 0.9 + 1.6 * high, climb);
    // Holding the weapon (personRig.ts WEAPON_ARMS): the arms before the chest, the hands in together.
    vec3 wa = mix(${glslPick('wcode', WEAPON_ARMS.map((a) => `vec3(${a.map(f).join(', ')})`), 'vec3(0.0)')}, ${glslPick('wto', WEAPON_ARMS.map((a) => `vec3(${a.map(f).join(', ')})`), 'vec3(0.0)')}, wm);
    if (wcode == ${WEAPON.single} && limb < 4.5) wa = vec3(0.0);
    float kw = wa.x != 0.0 ? up * alive : 0.0;
    float cower = wcode == ${WEAPON.cower} ? kw : 0.0;
    vec3 held = o;
    elbow = mix(elbow, wa.x, cower);
    shoulder = mix(shoulder, wa.y, cower);
    o = personRotZ(o, Q.xy, elbow, wQ, point);
    o = personRotZ(o, P.xy, shoulder, wP, point);
    if (k > 0.0) o = personRotX(o, P.yz, (limb < 4.5 ? -1.0 : 1.0) * arms.z * k, wP, point);
    if (cower > 0.0) o = personRotY(o, P.xz, (limb < 4.5 ? 1.0 : -1.0) * wa.z * cower, wP, point);
    else if (kw > 0.0) {
      // Arms and weapon turned as one; reloading the left hand goes down for the magazine and back.
      bool leftArm = limb < 4.5;
      float lift = ${f(WEAPON_ADS_LIFT)} * (wcode == ${WEAPON.ads} ? 1.0 : wto == ${WEAPON.ads} ? wm : 0.0) - (leftArm && act == ${ACTION.reload} ? 0.2 * sp : 0.0);
      held = personHoldArm(held, P, Q, 2.0 * L * fract(-aArt2.y), leftArm ? -1.0 : 1.0, leftArm ? float(reach) * ${f(REACH_STEP)} : 0.0, lift, wP, wQ, point);
      held = personRotZ(held, P.xy, level + hold, wP, point);
      o = mix(o, held, kw);
    }
    o = personRotZ(o, vec2(0.0, 1.25 * L), tau, 1.0, point);
    o = personRotX(o, vec2(1.25 * L, 0.0), roll, 1.0, point);
  } else if (limb > 0.5) {
    // A held item the hands do not hold now: all of it at one point, drawn as nothing.
    if (limb > 7.5 && point && (act == ${ACTION.surrender} || act == ${ACTION.cuffed} || (act == ${ACTION.weapon} && wraw < ${WEAPON_WAY} && (wraw >= ${EMPTY_HANDS} || wcode == ${WEAPON.holstered} || wcode == ${WEAPON.cower})))) o = Q;
    if (limb > 7.5 && point) o.y += ${f(WEAPON_ADS_LIFT)} * (wcode == ${WEAPON.ads} ? 1.0 : wto == ${WEAPON.ads} ? wm : 0.0);
    o = personRotZ(o, Q.xy, limb > 6.5 ? level + hold : clamp(level, -0.8, 1.1) + nod, wQ, point);
    // An item leans with the arms on it.
    vec2 waist = limb > 7.5 ? vec2(0.0, 1.25 * L) : P.xy;
    o = personRotZ(o, waist, tau, wP, point);
    o = personRotX(o, vec2(waist.y, limb > 7.5 ? 0.0 : P.z), roll, wP, point);
  }
  if (point) o.y += hipY - L;
  // Lying down: over the feet onto the belly or the back, the hips staying where the person is; killed: over backwards.
  float a = -side * ${f(Math.PI / 2)} * lie + 1.45 * fall;
  if (a != 0.0) {
    o = personRotZ(o, vec2(0.0), a, 1.0, point);
    if (point) o += vec3(-side * sin(${f(Math.PI / 2)} * lie) * hipY, (0.15 * lie + 0.12 * fall) * L, 0.0);
  }
  return o;
}`;
}

/** `glslPerson` in WGSL. */
function wgslPerson(): string {
  return `
// The arm on a weapon (personRig.ts holdArm): two bones solved to the hand.
fn personTurnArc(o : vec3<f32>, c : vec3<f32>, a : vec3<f32>, b : vec3<f32>, w : f32) -> vec3<f32> {
  let v = o - c;
  let k = cross(a, b);
  let cs = dot(a, b);
  return c + mix(v, v * cs + cross(k, v) + k * dot(k, v) / max(1e-3, 1.0 + cs), w);
}
fn personHoldArm(p0 : vec3<f32>, s : vec3<f32>, e : vec3<f32>, f : f32, side : f32, ahead : f32, lift : f32, wP : f32, wQ : f32, point : bool) -> vec3<f32> {
  var fore = normalize(vec3<f32>(0.25, -1.0, 0.04 * side));
  var g = personRotZ(e + f * fore, e.xy, ${f(WEAPON_ARMS[WEAPON.ready][0])}, 1.0, true);
  g = personRotZ(g, s.xy, ${f(WEAPON_ARMS[WEAPON.ready][1])}, 1.0, true);
  g = personRotY(g, s.xz, -side * ${f(WEAPON_ARMS[WEAPON.ready][2])}, 1.0, true) - s;
  let a = max(1e-3, length(e - s));
  let most = a + f - 0.004;
  var t = vec3<f32>(g.x, g.y + lift, select(g.z, -2.0 * s.z - g.z, side < 0.0));
  if (side < 0.0) { t.x = max(min(t.x + ahead, sqrt(max(0.0, most * most - t.y * t.y - t.z * t.z))), min(t.x, 0.0)); }
  let l = max(1e-3, length(t));
  let d = clamp(l, abs(a - f) + 0.004, most);
  let u = t / l;
  let way = vec3<f32>(${f(ELBOW_WAY[0])}, ${f(ELBOW_WAY[1])}, ${f(ELBOW_WAY[2])} * side);
  let n = way - u * dot(way, u);
  let c = clamp((a * a + d * d - f * f) / (2.0 * a * d), -1.0, 1.0);
  let eb = u * c + n * (sqrt(1.0 - c * c) / max(1e-3, length(n)));
  let was = (e - s) / a;
  fore = personTurnArc(fore, vec3<f32>(0.0), was, eb, 1.0);
  let to = (u * d - eb * a) / f;
  let o = personTurnArc(p0, select(vec3<f32>(0.0), s, point), was, eb, wP);
  return personTurnArc(o, select(vec3<f32>(0.0), s + eb * a, point), fore, to, wQ);
}
// The leg of personRig.ts legAt.
fn personLegAt(psi : f32, beta : f32, S : f32, lift : f32, R : f32, L : f32, run : f32) -> vec4<f32> {
  let half0 = beta * S * 0.5;
  let back = min(${f(BEHIND)} * L, 0.3 * half0);
  let fore = half0 - back;
  let aft = half0 + back;
  let over = sqrt(max(R * R - fore * fore, 0.0));
  let heel = min(${f(HEEL)} * L, R - over);
  let low = over + heel;
  let toe = low - sqrt(max(R * R - aft * aft, 0.0));
  let foot = ${f(ANKLE)} * L;
  if (psi < beta) {
    let xf = fore - S * psi;
    let z = sqrt(max(R * R - xf * xf, 0.0));
    let hip = min(low + (0.4 - 0.7 * run) * max(0.0, z - low), R);
    let e = max(0.0, hip - z);
    return vec4<f32>(xf, e, hip + foot, select(-e / (0.16 * L), e / (0.1 * L), xf > 0.0));
  }
  let q = (psi - beta) / (1.0 - beta);
  let m = -S * (1.0 - beta);
  let q2 = q * q;
  let q3 = q2 * q;
  let way = 3.0 * q2 - 2.0 * q3;
  let xs = (way - 1.0) * aft + (q3 - 2.0 * q2 + q) * m + way * fore + (q3 - q2) * m;
  let su = sin(${f(Math.PI)} * q);
  return vec4<f32>(xs, mix(toe, heel, way) + lift * su, min(low + 0.12 * L * su, R) + foot, mix(-toe / (0.16 * L), heel / (0.1 * L), way));
}
fn personRotZ(o : vec3<f32>, c : vec2<f32>, a : f32, w : f32, point : bool) -> vec3<f32> {
  if (w <= 0.0) { return o; }
  let cc = select(vec2<f32>(0.0), c, point);
  let d = o.xy - cc;
  let cs = cos(a);
  let sn = sin(a);
  let r = vec2<f32>(d.x * cs - d.y * sn, d.x * sn + d.y * cs) + cc;
  return vec3<f32>(mix(o.xy, r, vec2<f32>(w)), o.z);
}
fn personRotX(o : vec3<f32>, c : vec2<f32>, a : f32, w : f32, point : bool) -> vec3<f32> {
  if (w <= 0.0) { return o; }
  let cc = select(vec2<f32>(0.0), c, point);
  let d = o.yz - cc;
  let cs = cos(a);
  let sn = sin(a);
  let r = vec2<f32>(d.x * cs - d.y * sn, d.x * sn + d.y * cs) + cc;
  return vec3<f32>(o.x, mix(o.yz, r, vec2<f32>(w)));
}
// \`own\`: a textured model's corner (in the atlas): only its paint (TINT_WASH) takes the team's colour (personTint, GLSL).
fn personTint(tw : f32, B : f32, own : bool) -> f32 {
  if (B < ${f(POSE_MARK - 0.5)}) { return tw; }
  let t = u32(B) & 3u;
  let bits = floor(tw);
  if (t == 3u || bits - 2.0 * floor(bits * 0.5) > 0.5) { return tw; }
  if (t == 0u) { return 0.0; }
  let hb = floor(bits * 0.5);
  if (own && hb - 2.0 * floor(hb * 0.5) < 0.5) { return tw; }
  return 2.0 + select(${f(TEAM_WASH[2])}, ${f(TEAM_WASH[1])}, t == 1u);
}
fn personRotY(o : vec3<f32>, c : vec2<f32>, a : f32, w : f32, point : bool) -> vec3<f32> {
  if (w <= 0.0) { return o; }
  var cc = vec2<f32>(0.0);
  if (point) { cc = c; }
  let d = o.xz - cc;
  let cs = cos(a);
  let sn = sin(a);
  let r = vec2<f32>(d.x * cs - d.y * sn, d.x * sn + d.y * cs) + cc;
  let q = mix(o.xz, r, w);
  return vec3<f32>(q.x, o.y, q.y);
}
fn personPose(p0 : vec3<f32>, A : f32, B : f32, C : f32, point : bool, art0 : vec4<f32>, art1 : vec4<f32>, art2 : vec4<f32>) -> vec3<f32> {
  // No words (a renderer pass that knows nothing of people): as built.
  if (A < ${f(GAIT_MARK - 0.5)} && B < ${f(POSE_MARK - 0.5)}) { return p0; }
  let P = art0.yzw;
  let Q = art1.xyz;
  let limb = floor(art1.w + 0.0005);
  if (limb < 0.5) { return p0; }
  let wQ = clamp((art1.w - limb) / 0.99, 0.0, 1.0);
  let wP = art2.x;
  let L = max(floor(-art2.y) / 1000.0, 0.05);
  let a0 = select(0.0, A - ${f(GAIT_MARK)}, A > ${f(GAIT_MARK - 0.5)});
  let ai = floor(a0);
  let phase = a0 - ai;
  let v = (ai - 256.0 * floor(ai / 256.0)) / ${f(SPEED_STEPS)};
  var lean : f32 = 0.0;
  var aim : f32 = 0.0;
  var pr : f32 = 0.0;
  var act : i32 = 0i;
  if (B > ${f(POSE_MARK - 0.5)}) {
    let b = u32(B) - ${POSE_MARK}u;
    lean = f32((b >> 2u) & 31u) / 15.0 - 1.0;
    aim = (f32((b >> 7u) & 127u) - 63.0) * ${f(AIM_STEP)};
    act = i32((b >> 14u) & 7u);
    pr = f32((b >> 17u) & 63u) / 63.0;
  }
  var reach : i32 = 0i;
  var stance : f32 = 0.0;
  var side : f32 = 1.0;
  var legs : f32 = 0.0;
  var air : f32 = 0.0;
  if (C > ${f(STANCE_MARK - 0.5)}) {
    let c = u32(C) - ${STANCE_MARK}u;
    stance = f32(c & 255u) / ${f(LEVEL_STEPS)};
    if (((c >> 10u) & 1u) == 1u) { side = -1.0; }
    legs = (f32((c >> 11u) & 127u) - 63.0) / 63.0 * ${f(Math.PI / 2)};
    air = f32((c >> 18u) & 7u) / 7.0;
    reach = i32(4u * ((c >> 8u) & 3u) + ((c >> 21u) & 3u));
  }
  let lie = clamp(stance - 1.0, 0.0, 1.0);
  let up = 1.0 - lie;
  var crouch : f32 = select(up, stance, stance <= 1.0);
  if (act == 3) { crouch = max(crouch, pr * up); }
  // The weapon state in whole 63rds, EMPTY_HANDS over it where the hands hold no item (personRig.ts itemAway).
  // A shot carries the state it is fired from, a reload has the weapon before the chest (firePart).
  let raw = i32(floor(pr * 63.0 + 0.5));
  // A throw or a slash (personRig.ts SWING, swingTurn).
  let swings = act == ${ACTION.fire} && raw >= ${SWING}i;
  let sw = (f32(raw - ${SWING}i) + 0.5) / ${f(64 - SWING)};
  let swing = select(0.0, (1.3 * smoothstep(0.0, 0.4, sw) - 1.9 * smoothstep(0.4, 0.58, sw) + 0.6 * smoothstep(0.62, 1.0, sw)) * up, swings);
  let wraw = select(select(select(0i, ${WEAPON.ready}i, act == ${ACTION.reload}), select(raw >> 3u, ${WEAPON.single}i, swings), act == ${ACTION.fire}), raw, act == ${ACTION.weapon});
  if (act == ${ACTION.fire}) { pr = select(f32(raw & 7i) / 7.0, 1.0, swings); }
  if (act == ${ACTION.weapon} && wraw < ${WEAPON_WAY}i && (wraw & 7i) == ${WEAPON.cower}i) { crouch = max(crouch, up); }
  // Killed: over backwards from standing or kneeling; who lies stays lying.
  let fall = select(0.0, pr * up, act == 5);
  let alive = select(1.0, 1.0 - pr, act == 5);
  let vn = v / L;
  let run = smoothstep(1.8, 3.6, vn);
  let S = select(0.0, L * (1.0 + 0.43 * max(vn, 0.5)) * min(1.0, vn / 0.5) * up, v > 0.0);
  let beta = min(0.62 - 0.24 * run, ${f(SWEEP)} * L / max(S, 1e-4));
  let lift = L * (0.1 + 0.18 * run) * min(1.0, vn / 0.5) * up;
  let R = ${f(0.995 - ANKLE)} * L;
  var fl : vec4<f32> = personLegAt(phase, beta, S, lift, R, L, run);
  var fr : vec4<f32> = personLegAt(fract(phase + 0.5), beta, S, lift, R, L, run);
  // In the air one knee up, the other leg behind; crouched and still one foot before the other.
  air = air * up * alive;
  let apart = 0.2 * L * max(crouch, 0.35 * up) * (1.0 - min(1.0, vn / 0.5)) * (1.0 - air);
  fl = mix(fl, vec4<f32>(0.12, 0.3, 1.0, 0.0) * L, air) + vec4<f32>(apart, 0.0, 0.0, 0.0);
  fr = mix(fr, vec4<f32>(-0.18, 0.16, 1.0, 0.0) * L, air) - vec4<f32>(apart, 0.0, 0.0, 0.0);
  // On a ladder (personRig.ts climbArms): a hand and the other foot up in turn.
  let climb = select(0.0, min(1.0, f32(raw) / 62.0) * up, act == ${ACTION.cuffed} && raw < 63i);
  let turn = sin(${f(2 * Math.PI)} * phase);
  fl = mix(fl, vec4<f32>(0.24, 0.2 + 0.2 * turn, 1.0, 0.0) * L, climb);
  fr = mix(fr, vec4<f32>(0.24, 0.2 - 0.2 * turn, 1.0, 0.0) * L, climb);
  fl.w *= 1.0 - crouch;
  fr.w *= 1.0 - crouch;
  let hipY = min(${f(0.995)} * L, min(fl.z, fr.z)) - crouch * (${f(CROUCH_DROP)} - 0.1 * min(1.0, vn / 0.5)) * L;
  aim *= alive;
  let holds = abs(limb - 1.0) < 0.5 || (limb > 6.5 && limb < 7.5);
  var tau : f32 = select(0.0, clamp(0.5 * aim, -0.6, 0.6) * up, holds) - crouch * 0.35 * alive + 0.012 * sin(1.9 * u.camera.w + 6.283 * phase) * alive + select(0.0, 0.3 * lie, side > 0.0) - 0.12 * run * up * alive;
  var roll : f32 = lean * ${f(PERSON_LEAN_MAX)} * alive;
  var hold : f32 = 0.0;
  var nod : f32 = 0.0;
  let sp = sin(${f(Math.PI)} * pr);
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
  let way = wraw - ${WEAPON_WAY}i;
  let wcode = select(min(wraw & 7i, ${WEAPON_ARMS.length - 1}i), ${WEAPON.ready}i, way >= 0i);
  let wto = select(select(select(${WEAPON_WAYS[2]}i, ${WEAPON_WAYS[1]}i, way < 32i), ${WEAPON_WAYS[0]}i, way < 16i), 0i, way < 0i);
  let wm = select((f32(way & 15i) + 0.5) / 16.0, 0.0, way < 0i);
  if (act == ${ACTION.weapon} || act == ${ACTION.fire}) { hold += mix(${wgslPick('wcode', WEAPON_HOLD.map((v) => f(v)), f(0))}, ${wgslPick('wto', WEAPON_HOLD.map((v) => f(v)), f(0))}, wm) * up + swing; }
  // What the eyes and the weapon turn by to stay on the aim, whatever the body under them does.
  let level = (aim - tau) * alive + side * lie * ${f(Math.PI / 2)};
  var o : vec3<f32> = p0;
  if (limb > 1.5 && limb < 3.5) {
    let left = limb < 2.5;
    let f = select(fr, fl, left);
    // Lying: the legs a little apart, drawn up in turn while crawling.
    let s = select(1.0, -1.0, left);
    let crawl = lie * (0.1 + min(1.0, vn / 0.3) * (0.25 + 0.25 * sin(${f(2 * Math.PI)} * phase + select(${f(Math.PI)}, 0.0, left))));
    o = personRotX(o, Q.yz, s * 1.4 * (crawl - 0.1 * lie), wQ, point);
    o = personRotX(o, P.yz, -s * crawl, wP, point);
    let ty = f.y + ${f(ANKLE)} * L - hipY;
    let d = clamp(length(vec2<f32>(f.x, ty)), 0.05 * L, R);
    let la = max(0.02 * L, length(vec2<f32>(Q.x - P.x, P.y - Q.y)));
    let lb = max(0.02 * L, ${f(1 - ANKLE)} * L - (P.y - Q.y));
    let th1 = atan2(f.x, -ty) + acos(clamp((la * la + d * d - lb * lb) / (2.0 * la * d), -1.0, 1.0));
    let K = acos(clamp((la * la + lb * lb - d * d) / (2.0 * la * lb), -1.0, 1.0));
    let th2 = th1 - (${f(Math.PI)} - K);
    let th1r = atan2(Q.x - P.x, P.y - Q.y);
    // The foot flat on the ground as far as an ankle goes.
    if (point) { o = personRotZ(o, vec2<f32>(Q.x, ${f(ANKLE)} * L), (f.w - clamp(th2, ${f(-FOOT_DOWN)}, ${f(FOOT_UP)})) * up, 1.0 - smoothstep(0.07 * L, 0.11 * L, p0.y), point); }
    o = personRotZ(o, Q.xy, th2 - th1 + th1r, wQ, point);
    o = personRotZ(o, P.xy, th1 - th1r, wP, point);
    // The legs the way they walk.
    o = personRotY(o, P.xz, legs * up * alive, wP, point);
  } else if (limb > 3.5 && limb < 5.5) {
    let xo = select(fl.x - apart, fr.x + apart, limb < 4.5);
    var elbow : f32 = 0.12 + 0.9 * run * up + 0.5 * lie;
    var shoulder : f32 = 0.9 * atan2(xo, L) * (1.0 - 0.5 * crouch) + 0.6 * air + select(2.4, 0.3, side < 0.0) * lie;
    // Hands up, or bound behind the back (personRig.ts ARMS_UP, ARMS_BOUND).
    let arms = select(vec3<f32>(${ARMS_BOUND.map(f).join(', ')}), vec3<f32>(${ARMS_UP.map(f).join(', ')}), act == ${ACTION.surrender});
    let k = select(select(0.0, pr * alive, act == ${ACTION.cuffed} && raw > 62i), pr * up * alive, act == ${ACTION.surrender});
    elbow = mix(elbow, arms.x, k);
    shoulder = mix(shoulder, arms.y, k);
    let high = 0.5 + select(0.5, -0.5, limb < 4.5) * turn;
    elbow = mix(elbow, 1.2 - 0.8 * high, climb);
    shoulder = mix(shoulder, 0.9 + 1.6 * high, climb);
    // Holding the weapon (personRig.ts WEAPON_ARMS): the arms before the chest, the hands in together.
    var wa = mix(${wgslPick('wcode', WEAPON_ARMS.map((a) => `vec3<f32>(${a.map(f).join(', ')})`), 'vec3<f32>(0.0)')}, ${wgslPick('wto', WEAPON_ARMS.map((a) => `vec3<f32>(${a.map(f).join(', ')})`), 'vec3<f32>(0.0)')}, wm);
    if (wcode == ${WEAPON.single}i && limb < 4.5) { wa = vec3<f32>(0.0); }
    let kw = select(0.0, up * alive, wa.x != 0.0);
    let cower = select(0.0, kw, wcode == ${WEAPON.cower}i);
    var held = o;
    elbow = mix(elbow, wa.x, cower);
    shoulder = mix(shoulder, wa.y, cower);
    o = personRotZ(o, Q.xy, elbow, wQ, point);
    o = personRotZ(o, P.xy, shoulder, wP, point);
    if (k > 0.0) { o = personRotX(o, P.yz, select(1.0, -1.0, limb < 4.5) * arms.z * k, wP, point); }
    if (cower > 0.0) { o = personRotY(o, P.xz, select(-1.0, 1.0, limb < 4.5) * wa.z * cower, wP, point); }
    else if (kw > 0.0) {
      // Arms and weapon turned as one; reloading the left hand goes down for the magazine and back.
      let leftArm = limb < 4.5;
      let lift = ${f(WEAPON_ADS_LIFT)} * select(select(0.0, wm, wto == ${WEAPON.ads}i), 1.0, wcode == ${WEAPON.ads}i) - select(0.0, 0.2 * sp, leftArm && act == ${ACTION.reload});
      held = personHoldArm(held, P, Q, 2.0 * L * fract(-art2.y), select(1.0, -1.0, leftArm), select(0.0, f32(reach) * ${f(REACH_STEP)}, leftArm), lift, wP, wQ, point);
      held = personRotZ(held, P.xy, level + hold, wP, point);
      o = mix(o, held, kw);
    }
    o = personRotZ(o, vec2<f32>(0.0, 1.25 * L), tau, 1.0, point);
    o = personRotX(o, vec2<f32>(1.25 * L, 0.0), roll, 1.0, point);
  } else if (limb > 0.5) {
    // A held item the hands do not hold now: all of it at one point, drawn as nothing.
    if (limb > 7.5 && point && (act == ${ACTION.surrender} || act == ${ACTION.cuffed} || (act == ${ACTION.weapon} && wraw < ${WEAPON_WAY}i && (wraw >= ${EMPTY_HANDS}i || wcode == ${WEAPON.holstered}i || wcode == ${WEAPON.cower}i)))) { o = Q; }
    if (limb > 7.5 && point) { o.y += ${f(WEAPON_ADS_LIFT)} * select(select(0.0, wm, wto == ${WEAPON.ads}), 1.0, wcode == ${WEAPON.ads}); }
    o = personRotZ(o, Q.xy, select(clamp(level, -0.8, 1.1) + nod, level + hold, limb > 6.5), wQ, point);
    // An item leans with the arms on it.
    let waist = select(P.xy, vec2<f32>(0.0, 1.25 * L), limb > 7.5);
    o = personRotZ(o, waist, tau, wP, point);
    o = personRotX(o, vec2<f32>(waist.y, select(P.z, 0.0, limb > 7.5)), roll, wP, point);
  }
  if (point) { o.y += hipY - L; }
  // Lying down: over the feet onto the belly or the back, the hips staying where the person is; killed: over backwards.
  let a = -side * ${f(Math.PI / 2)} * lie + 1.45 * fall;
  if (a != 0.0) {
    o = personRotZ(o, vec2<f32>(0.0), a, 1.0, point);
    if (point) { o += vec3<f32>(-side * sin(${f(Math.PI / 2)} * lie) * hipY, (0.15 * lie + 0.12 * fall) * L, 0.0); }
  }
  return o;
}`;
}

/** A vertex moved by its figure's clips (`figures/clipFigure.ts`, words of `clipWords.ts`): up to four joints, three poses. GLSL ES 3.0. */
function glslClip(): string {
  return `
vec4 poseRow(float joint, float row) {
  int i = int(joint);
  return texelFetch(uPoses, ivec2((i % ${POSE_ROW}) * 3 + int(row), i / ${POSE_ROW}), 0);
}
vec4 clipRow(float base, float key, float n, float j, float row) {
  float k = floor(key);
  return mix(poseRow(base + k * n + j, row), poseRow(base + (k + 1.0) * n + j, row), key - k);
}
vec3 clipJoint(vec4 q, float j, float w, vec3 up, float yaw, vec2 share, float n) {
  if (w <= 0.0) return vec3(0.0);
  float base = up.x - ${f(STANCE_MARK)};
  vec4 a = clipRow(base, yaw, n, j, 0.0);
  vec4 b = clipRow(base, yaw, n, j, 1.0);
  vec4 c = clipRow(base, yaw, n, j, 2.0);
  if (share.x > 0.0) {
    a = mix(a, clipRow(base, up.y, n, j, 0.0), share.x);
    b = mix(b, clipRow(base, up.y, n, j, 1.0), share.x);
    c = mix(c, clipRow(base, up.y, n, j, 2.0), share.x);
  }
  if (share.y > 0.0) {
    vec4 d = clipRow(base, up.z, n, j, 0.0);
    // Zeros: that clip leaves this joint alone.
    if (dot(d.xyz, d.xyz) > 0.0) {
      a = mix(a, d, share.y);
      b = mix(b, clipRow(base, up.z, n, j, 1.0), share.y);
      c = mix(c, clipRow(base, up.z, n, j, 2.0), share.y);
    }
  }
  return vec3(dot(a, q), dot(b, q), dot(c, q)) * w;
}
vec3 clipPose(vec3 v, vec3 up, float yaw, float word, bool point) {
  vec4 q = vec4(v, point ? 1.0 : 0.0);
  float s = word - ${f(POSE_MARK)};
  vec2 share = vec2(mod(floor(s / 4.0), 1024.0), floor(s / 4096.0)) / 1023.0;
  float n = aArt0.w;
  float j1 = floor(aArt0.y / 256.0);
  float j3 = floor(aArt0.z / 256.0);
  return clipJoint(q, aArt0.y - 256.0 * j1, aArt1.x, up, yaw, share, n) + clipJoint(q, j1, aArt1.y, up, yaw, share, n)
    + clipJoint(q, aArt0.z - 256.0 * j3, aArt1.z, up, yaw, share, n) + clipJoint(q, j3, aArt1.w, up, yaw, share, n);
}`;
}

/** `glslClip` in WGSL. */
function wgslClip(): string {
  return `
fn poseRow(joint : f32, row : f32) -> vec4<f32> {
  let i = u32(joint);
  return textureLoad(poses, vec2<u32>((i % ${POSE_ROW}u) * 3u + u32(row), i / ${POSE_ROW}u), 0);
}
fn clipRow(base : f32, key : f32, n : f32, j : f32, row : f32) -> vec4<f32> {
  let k = floor(key);
  return mix(poseRow(base + k * n + j, row), poseRow(base + (k + 1.0) * n + j, row), key - k);
}
fn clipJoint(q : vec4<f32>, j : f32, w : f32, up : vec3<f32>, yaw : f32, share : vec2<f32>, n : f32) -> vec3<f32> {
  if (w <= 0.0) { return vec3<f32>(0.0); }
  let base = up.x - ${f(STANCE_MARK)};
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
  return vec3<f32>(dot(a, q), dot(b, q), dot(c, q)) * w;
}
fn clipPose(v : vec3<f32>, up : vec3<f32>, yaw : f32, word : f32, point : bool, art0 : vec4<f32>, art1 : vec4<f32>) -> vec3<f32> {
  let q = vec4<f32>(v, select(0.0, 1.0, point));
  let s = word - ${f(POSE_MARK)};
  let hi = floor(s / 4096.0);
  let share = vec2<f32>(floor(s / 4.0) - 1024.0 * hi, hi) / 1023.0;
  let n = art0.w;
  let j1 = floor(art0.y / 256.0);
  let j3 = floor(art0.z / 256.0);
  return clipJoint(q, art0.y - 256.0 * j1, art1.x, up, yaw, share, n) + clipJoint(q, j1, art1.y, up, yaw, share, n)
    + clipJoint(q, art0.z - 256.0 * j3, art1.z, up, yaw, share, n) + clipJoint(q, j3, art1.w, up, yaw, share, n);
}`;
}

/** \`articulate\` in GLSL ES 3.0: a gun raised about its trunnion, then carried round with its turret. */
function glslArticulate(): string {
  return `
vec3 articulate(vec3 v, float yaw, float pitch, float stance, bool point) {
  float kind = aArt0.x;
  if (kind > 5.5) return personPose(v, yaw, pitch, stance, point);
  // Landing gear up (GEAR_UP off the slot): a gear part folds into its pivot.
  bool gearUp = pitch < ${f(GEAR_UP_BELOW)} && pitch > -999.0;
  if (gearUp) pitch += ${f(GEAR_UP)};
  if (kind > 4.5) return gearUp && point ? aArt0.yzw : v;
  if (kind > 3.5) {
    // A propeller or rotor: turned about its shaft by the clock, at the power the gun elevation slot carries.
    float power = pitch < -100.5 ? clamp((-101.0 - pitch) / 98.0, 0.0, 1.0) : 1.0;
    float a = uSpinTime * aArt1.w * power;
    vec3 k = aArt1.xyz;
    vec3 c0 = point ? aArt0.yzw : vec3(0.0);
    vec3 w = v - c0;
    return c0 + w * cos(a) + cross(k, w) * sin(a) + k * dot(k, w) * (1.0 - cos(a));
  }
  if (kind >= 1.5 && pitch > ${f(NO_PITCH_BELOW)}) {
    vec3 d = vec3(cos(aArt1.w), 0.0, sin(aArt1.w));
    vec3 tr = point ? aArt1.xyz : vec3(0.0);
    vec3 w = v - tr;
    float along = dot(w, d);
    vec3 side = w - d * along - vec3(0.0, w.y, 0.0);
    float a = pitch - aArt2.x;
    float c = cos(a);
    float s = sin(a);
    v = tr + d * (along * c - w.y * s) + vec3(0.0, along * s + w.y * c, 0.0) + side;
  }
  if (kind > 0.5 && kind < 2.5) {
    float a = yaw - aArt0.w;
    float c = cos(a);
    float s = sin(a);
    vec2 cp = point ? aArt0.yz : vec2(0.0);
    vec2 r = v.xz - cp;
    v.xz = cp + vec2(r.x * c - r.y * s, r.x * s + r.y * c);
  }
  return v;
}`;
}

/** `articulate` in WGSL. */
function wgslArticulate(): string {
  return `
fn articulate(v0 : vec3<f32>, yaw : f32, pitch0 : f32, stance : f32, point : bool, art0 : vec4<f32>, art1 : vec4<f32>, art2 : vec4<f32>) -> vec3<f32> {
  var v = v0;
  let kind = art0.x;
  if (kind > 5.5) { return personPose(v0, yaw, pitch0, stance, point, art0, art1, art2); }
  // Landing gear up (GEAR_UP off the slot): a gear part folds into its pivot.
  let gearUp = pitch0 < ${f(GEAR_UP_BELOW)} && pitch0 > -999.0;
  var pitch = pitch0;
  if (gearUp) { pitch = pitch0 + ${f(GEAR_UP)}; }
  if (kind > 4.5) {
    if (gearUp && point) { return art0.yzw; }
    return v;
  }
  if (kind > 3.5) {
    var power = 1.0;
    if (pitch < -100.5) { power = clamp((-101.0 - pitch) / 98.0, 0.0, 1.0); }
    let a = u.camera.w * art1.w * power;
    let k = art1.xyz;
    var c0 = vec3<f32>(0.0);
    if (point) { c0 = art0.yzw; }
    let w = v - c0;
    return c0 + w * cos(a) + cross(k, w) * sin(a) + k * dot(k, w) * (1.0 - cos(a));
  }
  if (kind >= 1.5 && pitch > ${f(NO_PITCH_BELOW)}) {
    let d = vec3<f32>(cos(art1.w), 0.0, sin(art1.w));
    var tr = vec3<f32>(0.0);
    if (point) { tr = art1.xyz; }
    let w = v - tr;
    let along = dot(w, d);
    let side = w - d * along - vec3<f32>(0.0, w.y, 0.0);
    let a = pitch - art2.x;
    let c = cos(a);
    let s = sin(a);
    v = tr + d * (along * c - w.y * s) + vec3<f32>(0.0, along * s + w.y * c, 0.0) + side;
  }
  if (kind > 0.5 && kind < 2.5) {
    let a = yaw - art0.w;
    let c = cos(a);
    let s = sin(a);
    var cp = vec2<f32>(0.0);
    if (point) { cp = art0.yz; }
    let r = v.xz - cp;
    let q = cp + vec2<f32>(r.x * c - r.y * s, r.x * s + r.y * c);
    v = vec3<f32>(q.x, v.y, q.y);
  }
  return v;
}`;
}

/**
 * The figures' vertex shader in GLSL ES 3.0. `skin`: the atlas variant (`figureGlslFs`), which hands the light's
 * inputs and the vertex's place in the atlas to the fragment shader instead of a lit colour.
 */
export function figureGlslVs(skin = false, surface = false): string {
  const surf = skin && surface;
  return `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aColor;
layout(location = 2) in vec4 aNormal;   // nx, ny, nz, gloss
layout(location = 3) in float aTint;    // the tint word (figures/tint.ts)
layout(location = 4) in vec4 iOrigin;   // x, y, z, scale
layout(location = 5) in vec4 iForward;  // x, y, z, alpha
layout(location = 6) in vec4 iUp;
layout(location = 7) in vec4 iTeam;     // r, g, b, gun elevation
layout(location = 8) in vec4 aArt0;     // kind, turret pivot x, z, turret built yaw
layout(location = 9) in vec4 aArt1;     // trunnion x, y, z, gun built yaw
layout(location = 10) in vec4 aArt2;    // gun built elevation, dart shape, edge code, place in the atlas
uniform mat4 uViewProj;
// Seconds on the scene's clock (wrapped), for spinning parts.
uniform float uSpinTime;
// The poses of figures moved by their own clips (figures/clipFigure.ts).
uniform highp sampler2D uPoses;
out vec4 vColor;
out vec3 vWorld;
out vec3 vEdge;
flat out float vSolid;
${
  skin
    ? `out vec3 vNormal;
out float vGloss;
out vec2 vUv;
flat out vec3 vSkin;
flat out vec3 vTeam;${surf ? '\nout vec3 vLocal;' : ''}`
    : ''
}
${skin ? '' : `${glslShade()}${glslLook()}`}
${glslEdgeOf()}
${glslPerson()}
${glslArticulate()}
${glslClip()}
void main() {
  // Not drawn: no instance here (scale 0, the WebGL2 tracks' rows that are glyphs), or a dart's vertex of another
  // domain's shape (\`symbols/darts.ts\`: the shape in aArt2.y, the domain in the word below the gun elevation).
  float dom = iTeam.w <= -999.5 ? float((uint(-iTeam.w - 999.5) >> 16u) & 15u) : 0.0;
  dom = max(dom, 1.0);  // an unknown thing's dart is the aircraft's
  if (iOrigin.w <= 0.0 || (aArt2.y > 0.5 && abs(aArt2.y - 1.0 - dom) > 0.5)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = vec4(0.0);
    vWorld = vec3(0.0);
    vEdge = vec3(1.0);
    vSolid = 1.0;${skin ? '\n    vNormal = vec3(0.0);\n    vGloss = 0.0;\n    vUv = vec2(0.0);\n    vSkin = vec3(0.0);\n    vTeam = vec3(0.0);' : ''}${surf ? '\n    vLocal = vec3(0.0);' : ''}
    return;
  }
  vec3 f = iForward.xyz;
  // A person's stance word in place of its up axis's x (figures/personRig.ts): its up is up.
  float stance = iUp.x > ${f(STANCE_MARK - 0.5)} ? iUp.x : 0.0;
  vec3 u = stance > 0.0 ? vec3(0.0, 1.0, 0.0) : iUp.xyz;
  vec3 r = cross(f, u);
  bool clip = aArt0.x > 6.5;
  vec3 p = (clip ? clipPose(aPos, iUp.xyz, iUp.w, iTeam.w, true) : articulate(aPos, iUp.w, iTeam.w, stance, true)) * iOrigin.w;
  vec3 local = f * p.x + u * p.y + r * p.z;
  vec3 world = iOrigin.xyz + local;${surf ? '\n  vLocal = local;' : ''}
  vec3 an = clip ? clipPose(aNormal.xyz, iUp.xyz, iUp.w, iTeam.w, false) : articulate(aNormal.xyz, iUp.w, iTeam.w, stance, false);
  vec3 n = f * an.x + u * an.y + r * an.z;
  float tw = mod(aTint, ${f(TINT_CUT)});
  if (aArt0.x > 5.5) tw = personTint(tw, iTeam.w, aArt2.w < -0.5);
${
  skin
    ? `  // The place in the atlas: -(1 + x * 4096 + y), 12 bits an axis (figures/skinLayout.ts packSkinUv).
  float q = max(-aArt2.w - 1.0, 0.0);
  float qx = floor(q / 4096.0);
  vUv = vec2(qx, q - qx * 4096.0) / ${f(SKIN_UV_STEPS)};
  vSkin = vec3(aArt2.w < -0.5 ? 1.0 : 0.0, floor(aTint / ${f(TINT_CUT)}) / 255.0, tw);
  vTeam = iTeam.rgb;
  vNormal = n;
  vGloss = aNormal.w;
  vColor = vec4(aColor.rgb, aColor.a * iForward.w);`
    : `  vec3 base = lookColour(aColor.rgb, iTeam.rgb, tw);
  // A wreck (\`figures/wreck.ts\`): the whole figure charred, its own shade kept as detail.
  if (iTeam.r < 0.0) base = -iTeam.rgb * (${f(WRECK_BASE)} + ${f(WRECK_GAIN)} * dot(aColor.rgb, vec3(0.299, 0.587, 0.114)));
  vColor = vec4(shadeFigure(base, n, aNormal.w), aColor.a * iForward.w);`
}
  vWorld = world;
  vEdge = edgeOf(aArt2.z);
  vSolid = aColor.a >= ${f(SEE_THROUGH_BELOW)} ? 1.0 : 0.0;
  gl_Position = uViewProj * vec4(world, 1.0);
}
`;
}

/**
 * The figures' shaders in WGSL (`vsFigure`, `fsFigure`). `skin`: the atlas variant (`figureGlslFs`), its atlas and
 * sampler in group 1. `guns`: the variant for the GPU tracks' figures whose turrets each turn by their own rows, those
 * in group 2 (`gpuTracks/guns.ts`): a turret's vertex looks its gun up at the playhead.
 */
export function figureWgsl(skin = false, surface = false, guns = false): string {
  const surf = skin && surface;
  return /* wgsl */ `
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
${followCutWgsl('u.follow', 'u.camera')}
// The poses of figures moved by their own clips (figures/clipFigure.ts).
@group(0) @binding(1) var poses : texture_2d<f32>;
${skin ? '@group(1) @binding(0) var skinTex : texture_2d<f32>;\n@group(1) @binding(1) var skinSampler : sampler;\n' : ''}${surf ? '// The surface atlas: normal x, y, roughness, metal (`figures/skinLayout.ts`).\n@group(1) @binding(2) var surfaceTex : texture_2d<f32>;\n' : ''}${guns ? `struct TracksUniforms {
  viewProj : mat4x4<f32>,
  cam      : vec4<f32>,   // w: the playhead
};
@group(2) @binding(0) var<uniform> tracksU : TracksUniforms;
@group(2) @binding(1) var<storage, read> guns : array<u32>;
${gunWgsl(NO_PITCH)}
` : ''}
struct FigureOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) colour : vec4<f32>,
  @location(1) world : vec3<f32>,
  @location(2) edge : vec3<f32>,
  @location(3) @interpolate(flat) solid : f32,${
    skin
      ? `
  @location(4) normal : vec3<f32>,
  @location(5) gloss : f32,
  @location(6) uv : vec2<f32>,
  // Whether the triangle is in the atlas, its cut-out threshold, its tint word; the team's colour.
  @location(7) @interpolate(flat) skin : vec3<f32>,
  @location(8) @interpolate(flat) team : vec3<f32>,`
      : ''
  }${
    surf
      ? `
  // The figure's position from its origin, turned into the world (the tangent frame's derivatives).
  @location(9) local : vec3<f32>,`
      : ''
  }
};
// 0 every part, 1 the solid parts only, 2 the see-through ones only (SEE_THROUGH_BELOW): a constant of the pipeline.
override alphaPass : f32 = 0.0;
${wgslShade()}
${wgslLook()}
${wgslEdgeOf()}
${wgslEdgeShade()}
${wgslPerson()}
${wgslArticulate()}
${wgslClip()}
${surf ? wgslShadeSurface() : ''}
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
  // Not drawn: a dart's vertex of another domain's shape (\`symbols/darts.ts\`).
  var dom = 0.0;
  if (team.w <= -999.5) { dom = f32((u32(-team.w - 999.5) >> 16u) & 15u); }
  dom = max(dom, 1.0);
  if (origin.w <= 0.0 || (art2.y > 0.5 && abs(art2.y - 1.0 - dom) > 0.5)) {
    out.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.colour = vec4<f32>(0.0);
    out.world = vec3<f32>(0.0);
    out.edge = vec3<f32>(1.0);
    out.solid = 1.0;${skin ? '\n    out.normal = vec3<f32>(0.0);\n    out.gloss = 0.0;\n    out.uv = vec2<f32>(0.0);\n    out.skin = vec3<f32>(0.0);\n    out.team = vec3<f32>(0.0);' : ''}${surf ? '\n    out.local = vec3<f32>(0.0);' : ''}
    return out;
  }
  let f = forward.xyz;
  // A person's stance word in place of its up axis's x (figures/personRig.ts): its up is up.
  let stance = select(0.0, upAxis.x, upAxis.x > ${f(STANCE_MARK - 0.5)});
  let up = select(upAxis.xyz, vec3<f32>(0.0, 1.0, 0.0), stance > 0.0);
  let r = cross(f, up);
  var yaw = upAxis.w;
  var elev = team.w;
  // Its turrets have rows of their own (\`gpuTracks/guns.ts\`): the slot names the track; each as built where nothing is read for it.
  if (yaw < ${f(GUN_TRACK_BELOW)}) {${guns ? `
    let gun = gunFrom(u32(${f(GUN_TRACK_BELOW)} - yaw), u32(max(0.0, -art2.y) + 0.5), tracksU.cam.w);
    yaw = art0.w + gun.x;
    if (art0.x < 3.5) { elev = gun.y; }` : `
    yaw = art0.w;`}
  }
  var p : vec3<f32>;
  var an : vec3<f32>;
  if (art0.x > 6.5) {
    p = clipPose(position, upAxis.xyz, yaw, elev, true, art0, art1) * origin.w;
    an = clipPose(normal.xyz, upAxis.xyz, yaw, elev, false, art0, art1);
  } else {
    p = articulate(position, yaw, elev, stance, true, art0, art1, art2) * origin.w;
    an = articulate(normal.xyz, yaw, elev, stance, false, art0, art1, art2);
  }
  let local = f * p.x + up * p.y + r * p.z;
  let world = origin.xyz + local;${surf ? '\n  out.local = local;' : ''}
  let n = f * an.x + up * an.y + r * an.z;
  var tw = tint - ${f(TINT_CUT)} * floor(tint / ${f(TINT_CUT)});
  if (art0.x > 5.5) { tw = personTint(tw, team.w, art2.w < -0.5); }
${
  skin
    ? `  // The place in the atlas: -(1 + x * 4096 + y), 12 bits an axis (figures/skinLayout.ts packSkinUv).
  let q = max(-art2.w - 1.0, 0.0);
  let qx = floor(q / 4096.0);
  out.uv = vec2<f32>(qx, q - qx * 4096.0) / ${f(SKIN_UV_STEPS)};
  out.skin = vec3<f32>(select(0.0, 1.0, art2.w < -0.5), floor(tint / ${f(TINT_CUT)}) / 255.0, tw);
  out.team = team.rgb;
  out.normal = n;
  out.gloss = normal.w;
  out.colour = vec4<f32>(colour.rgb, colour.a * forward.w);`
    : `  var base = lookColour(colour.rgb, team.rgb, tw);
  // A wreck (\`figures/wreck.ts\`): the whole figure charred, its own shade kept as detail.
  if (team.r < 0.0) { base = -team.rgb * (${f(WRECK_BASE)} + ${f(WRECK_GAIN)} * dot(colour.rgb, vec3<f32>(0.299, 0.587, 0.114))); }
  out.colour = vec4<f32>(shadeFigure(base, n, normal.w), colour.a * forward.w);`
}
  out.world = world;
  out.edge = edgeOf(art2.z);
  out.solid = select(0.0, 1.0, colour.a >= ${f(SEE_THROUGH_BELOW)});
  out.pos = u.viewProj * vec4<f32>(world, 1.0);
  return out;
}

@fragment
fn fsFigure(in : FigureOut) -> @location(0) vec4<f32> {
${
  skin
    ? `  // Sampled before anything is left out, in uniform control flow.
  let tex = textureSample(skinTex, skinSampler, in.uv);
  let k = edgeShade(in.edge);${
      surf
        ? `
  let duv1 = dpdx(in.uv);
  let duv2 = dpdy(in.uv);
  let dp1 = dpdx(in.local);
  let dp2 = dpdy(in.local);`
        : ''
    }
  if (alphaPass > 0.5 && (alphaPass < 1.5) != (in.solid > 0.5)) { discard; }
  if (followAway(in.world)) { discard; }
  let inAtlas = in.skin.x > 0.5;
  if (inAtlas && tex.a < in.skin.y) { discard; }
  let own = select(in.colour.rgb, tex.rgb, inAtlas);
  var base = lookColour(own, in.team, in.skin.z);
  if (in.team.r < 0.0) { base = -in.team * (${f(WRECK_BASE)} + ${f(WRECK_GAIN)} * dot(own, vec3<f32>(0.299, 0.587, 0.114))); }
  let nl = length(in.normal);
  var nn = vec3<f32>(0.0);
  if (nl > 1e-6) { nn = in.normal / nl; }
  ${surf ? 'var' : 'let'} lit = shadeFigure(base, nn, in.gloss);${
      surf
        ? `
  // Surface maps where the figure is near enough to show them (SURFACE_FOOT), faded in: no read past that.
  let ts = vec2<f32>(textureDimensions(surfaceTex));
  let foot = max(length(duv1 * ts), length(duv2 * ts));
  var w = 0.0;
  if (inAtlas && nl > 1e-6) { w = 1.0 - smoothstep(${f(SURFACE_FOOT[0])}, ${f(SURFACE_FOOT[1])}, foot); }
  if (w > 0.0) {
    let sm = textureSampleGrad(surfaceTex, skinSampler, in.uv, duv1, duv2);
    let sn = surfaceNormal(nn, dp1, dp2, duv1, duv2, sm.xy, 1.0);
    lit = mix(lit, shadeSurface(base, sn, normalize(u.camera.xyz - in.world), sm, in.gloss), vec3<f32>(w));
  }`
        : ''
    }
  let a = in.colour.a * select(1.0, tex.a, inAtlas && in.solid < 0.5);`
    : `  if (alphaPass > 0.5 && (alphaPass < 1.5) != (in.solid > 0.5)) { discard; }
  if (followAway(in.world)) { discard; }
  let k = edgeShade(in.edge);
  let lit = in.colour.rgb;
  let a = in.colour.a;`
}
  let d = distance(in.world, u.camera.xyz);
  let fade = 1.0 - smoothstep(u.cfg.x, u.cfg.y, d);
  if (fade <= 0.001) { discard; }
  return vec4<f32>(lit * k, a * fade);
}
`;
}
