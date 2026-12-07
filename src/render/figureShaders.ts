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

import { GEAR_UP, GEAR_UP_BELOW, MESH_STRIDE, NO_PITCH_BELOW } from '../figures/instances';
import { WRECK_BASE, WRECK_GAIN } from '../figures/wreck';
import { AMBIENT, GROUND_COLOR, KNEE, SHEEN_BASE, SHEEN_COLOR, SHEEN_UP, SKY_COLOR, SUN_COLOR, SUN_DIR, UNLIT } from '../figures/light';
import { SKIN_UV_STEPS } from '../figures/skinLayout';
import { PAINT_WASH, TINT_CUT, WASH_GAIN, WASH_RANGE } from '../figures/tint';
import { surfaceLightGlsl, surfaceLightWgsl } from './surfaceLight';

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
  return `
vec3 lookColour(vec3 own, vec3 team, float tw) {
  vec3 base = own;
  if (tw > 1.5) {
    float k = clamp(dot(own, vec3(0.299, 0.587, 0.114)) * ${f(WASH_GAIN)}, ${f(WASH_RANGE[0])}, ${f(WASH_RANGE[1])});
    base = mix(own, min(team * k, vec3(1.0)), ${f(PAINT_WASH)});
  }
  if (mod(tw, 2.0) > 0.5) base = team * base;
  return base;
}`;
}

function wgslLook(): string {
  return `
fn lookColour(own : vec3<f32>, team : vec3<f32>, tw : f32) -> vec3<f32> {
  var base = own;
  if (tw > 1.5) {
    let k = clamp(dot(own, vec3<f32>(0.299, 0.587, 0.114)) * ${f(WASH_GAIN)}, ${f(WASH_RANGE[0])}, ${f(WASH_RANGE[1])});
    base = mix(own, min(team * k, vec3<f32>(1.0)), vec3<f32>(${f(PAINT_WASH)}));
  }
  if (tw - 2.0 * floor(tw * 0.5) > 0.5) { base = team * base; }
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
${glslEdgeShade()}${skin ? `${glslShade()}${glslLook()}` : ''}${surf ? glslShadeSurface() : ''}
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

/** \`articulate\` in GLSL ES 3.0: a gun raised about its trunnion, then carried round with its turret. */
function glslArticulate(): string {
  return `
vec3 articulate(vec3 v, float yaw, float pitch, bool point) {
  float kind = aArt0.x;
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
fn articulate(v0 : vec3<f32>, yaw : f32, pitch0 : f32, point : bool, art0 : vec4<f32>, art1 : vec4<f32>, art2 : vec4<f32>) -> vec3<f32> {
  var v = v0;
  let kind = art0.x;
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
${glslArticulate()}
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
  vec3 u = iUp.xyz;
  vec3 r = cross(f, u);
  vec3 p = articulate(aPos, iUp.w, iTeam.w, true) * iOrigin.w;
  vec3 local = f * p.x + u * p.y + r * p.z;
  vec3 world = iOrigin.xyz + local;${surf ? '\n  vLocal = local;' : ''}
  vec3 an = articulate(aNormal.xyz, iUp.w, iTeam.w, false);
  vec3 n = f * an.x + u * an.y + r * an.z;
  float tw = mod(aTint, ${f(TINT_CUT)});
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
 * sampler in group 1.
 */
export function figureWgsl(skin = false, surface = false): string {
  const surf = skin && surface;
  return /* wgsl */ `
struct SceneUniforms {
  viewProj : mat4x4<f32>,
  camera   : vec4<f32>,
  cfg      : vec4<f32>,
};
@group(0) @binding(0) var<uniform> u : SceneUniforms;
${skin ? '@group(1) @binding(0) var skinTex : texture_2d<f32>;\n@group(1) @binding(1) var skinSampler : sampler;\n' : ''}${surf ? '// The surface atlas: normal x, y, roughness, metal (`figures/skinLayout.ts`).\n@group(1) @binding(2) var surfaceTex : texture_2d<f32>;\n' : ''}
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
${wgslArticulate()}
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
  let up = upAxis.xyz;
  let r = cross(f, up);
  let p = articulate(position, upAxis.w, team.w, true, art0, art1, art2) * origin.w;
  let local = f * p.x + up * p.y + r * p.z;
  let world = origin.xyz + local;${surf ? '\n  out.local = local;' : ''}
  let an = articulate(normal.xyz, upAxis.w, team.w, false, art0, art1, art2);
  let n = f * an.x + up * an.y + r * an.z;
  let tw = tint - ${f(TINT_CUT)} * floor(tint / ${f(TINT_CUT)});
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
