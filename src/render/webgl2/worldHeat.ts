/**
 * Surface and volume heat on WebGL2 (render/worldHeat.ts says what they are; webgpu/worldHeat.ts is the reference).
 *
 * WebGL2 has no compute and no atomics, so every row is stamped by the rasteriser: the splat's own vertex shader -
 * the point shader, or the line shader for line heat - is derived into one that draws, per row, a quad for each
 * layer of the grid within a radius of it. The grid is a 2D atlas of its layers (layer j in tile (j % TX, j / TX),
 * nx by nz texels each); a row's quad covers its footprint, a radius round it (round its segment for line heat), in
 * that layer's tile, and the fragment evaluates the per-cell sum of the WGSL `worldAdd` - the distance to the layer,
 * the wedge from the heading, the segment with its caps and per-end fades, the team colour sums or the rate map's
 * three sums - and adds it by blending. So the filters, groups, sides, value weights, lifetimes, the slice and the
 * volumes are the splat's code, as on WebGPU; only the folds are not needed (every kind is stamped).
 *
 * The sums build up in an accumulation atlas over frames; when the planner publishes, it is copied (clamped to the
 * half-float range) into the atlas shown, which keeps its own grid: a field of old settings stays shown while one of
 * new settings builds. The paint reads it at every visible surface into the heat target; the cloud ray-marches it
 * into a colour target and a meter of its own, laid over the picture in the composite.
 */

import { CURVE_U0, CURVE_U1 } from '../../state/curve';
import { invert4 } from '../volumeContours';
import { CUT_LANES, cutFrom, hardCut } from '../../cut/draw';
import type { FrameParams } from '../types';
import { cloudDepth, type WorldGrid, type WorldHeatDraw, type WorldLook } from '../worldHeat';
import { MARCH_STEPS, STAMP_MAX_CELLS } from '../webgpu/worldHeat';
import { compileProgram, UniformCache, warmPrograms, type FloatTargetSupport } from './glutil';
import { COMPOSITE_FS, FULLSCREEN_VS, HEAT_VS, LINE_HEAT_VS } from './shaders';
import { BARS_COLUMN_FS, BARS_FOLD_FS, BARS_FS, BARS_HALO_FS, BARS_VS, GlBars, type DepthFormat } from './worldBars';

/** Layers a row may stamp at most: past it (a steep long segment) the row adds to its own cell, as past `STAMP_MAX_CELLS`. */
export const MAX_ROW_LAYERS = 32;
/** The layer edges a uniform array holds (13 vec4s): more than a painted grid's 49; the cloud's layers are even. */
const EDGE_VEC4S = 13;
/** Fragments a frame's stamping may cost, and vertices: a few milliseconds of a mid-range GPU. */
const FRAGMENTS_PER_FRAME = 64 * 1024 * 1024;
const VERTICES_PER_FRAME = 48 * 1024 * 1024;

/** Bits of `uWDims.w`. */
const W_TEAM = 1;
const W_PROJECT = 2;
const W_LINES = 4;
const W_RATE = 8;
/** Bars: every row adds its mass to its own cell (`uWMass`), as the WebGPU bin and its one-tap fold do. */
const W_CELL = 16;

function swapOnce(src: string, from: string, to: string, what: string): string {
  const at = src.indexOf(from);
  if (at < 0 || src.indexOf(from, at + 1) >= 0) throw new Error(`world heat shader: ${what} not found once`);
  return src.slice(0, at) + to + src.slice(at + from.length);
}

/** Shared by the splat's two stages: the grid and its layers. */
const GRID_GLSL = `
uniform vec4  uWOrigin;      // grid corner x, bottom y, corner z, the sprite radius
uniform vec4  uWCell;        // cell width, 1 / cell, a layer's thickness (even layers), 1 when the layers are even
uniform ivec4 uWDims;        // cells across x, layers, cells across z, flags (1 team, 2 project down, 4 lines, 8 rate)
uniform vec4  uWEdges[${EDGE_VEC4S}];  // the layers' edges, uneven layers only
uniform float uWMass;        // W_CELL: a row's heat in its own cell (its spot's mass over the cell's area)
float wEdge(int i) { return uWEdges[i >> 2][i & 3]; }
`;

const SPLAT_VS_HEAD = `
${GRID_GLSL}
uniform int   uWVerts;       // vertices a row: six a layer it may stamp
uniform ivec4 uWAtlas;       // tiles across, atlas width, atlas height, layers a row may stamp
uniform float uWeight;
flat out vec3  wA;
flat out vec3  wB;
flat out vec2  wW;           // the weight at each end
flat out vec3  wTeam;
flat out vec2  wHeading;
flat out ivec4 wCell;        // layer, mode (1 own cell only, 2 wedge, 4 route start capped, 8 end capped), tile origin

int wLayer(float y) {
  int ny = uWDims.y;
  if ((uWDims.w & ${W_PROJECT}) != 0 || ny <= 1) return 0;
  if (uWCell.w > 0.5) return clamp(int(floor((y - uWOrigin.y) / uWCell.z)), 0, ny - 1);
  int lo = 0;
  int hi = ny;
  while (hi - lo > 1) {
    int m = (lo + hi) / 2;
    if (wEdge(m) <= y) lo = m; else hi = m;
  }
  return lo;
}

// What rides with a row's heat: its group colour, or for the rate map its side and the pass weight.
vec3 worldTeam(vec3 teamAB, float sgn) {
  if ((uWDims.w & ${W_RATE}) != 0) return vec3(sgn > 0.0 ? 1.0 : 0.0, uWeight, 0.0);
  return teamAB;
}

// One row into the grid: the segment a..b (a point when they agree), its weight at each end, the route's caps
// (2 start, 4 end), its heading byte (255 none). This vertex's quad covers the row's footprint in one layer.
void worldEmit(vec3 a, vec3 b, float wa, float wb, uint caps, uint dirQ, vec3 team, int corner) {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  int nx = uWDims.x;
  int nz = uWDims.z;
  float inv = uWCell.y;
  float r = uWOrigin.w;
  vec3 lo = min(a, b) - vec3(r);
  vec3 hi = max(a, b) + vec3(r);
  vec2 lim = vec2(float(nx), float(nz));
  ivec2 c0 = max(ivec2(clamp(floor((lo.xz - uWOrigin.xz) * inv), vec2(-1.0), lim)), ivec2(0));
  ivec2 c1 = min(ivec2(clamp(floor((hi.xz - uWOrigin.xz) * inv), vec2(-1.0), lim)), ivec2(nx - 1, nz - 1));
  if (c1.x < c0.x || c1.y < c0.y) return;
  int j0 = wLayer(lo.y);
  int j1 = wLayer(hi.y);
  int quad = corner / 6;
  int j = j0 + quad;
  int mode = 0;
  ivec2 span = c1 - c0 + ivec2(1);
  if ((uWDims.w & ${W_CELL}) != 0 || span.x * span.y * (j1 - j0 + 1) > ${STAMP_MAX_CELLS} || j1 - j0 + 1 > uWAtlas.w) {
    // Too large to stamp: its own cell only, as the WGSL does.
    if (quad != 0) return;
    ivec2 g = clamp(ivec2(clamp(floor((b.xz - uWOrigin.xz) * inv), vec2(-1.0), lim)), ivec2(0), ivec2(nx - 1, nz - 1));
    c0 = g;
    c1 = g;
    j = wLayer(b.y);
    mode = 1;
  } else if (j > j1) {
    return;
  }
  vec2 heading = vec2(0.0);
  if (dirQ != 255u && uWedge.x < 3.14159) {
    float br = float(dirQ) * (6.28318530718 / 255.0);
    heading = vec2(sin(br), -cos(br));
    mode |= 2;
  }
  if ((caps & 2u) != 0u) mode |= 4;
  if ((caps & 4u) != 0u) mode |= 8;
  ivec2 tile = ivec2(j % uWAtlas.x, j / uWAtlas.x) * ivec2(nx, nz);
  vec2 cv = CORNERS[corner - quad * 6] * 0.5 + 0.5;
  vec2 px = vec2(tile + c0) + cv * vec2(c1 - c0 + ivec2(1));
  gl_Position = vec4(px / vec2(uWAtlas.yz) * 2.0 - 1.0, 0.0, 1.0);
  wA = a;
  wB = b;
  wW = vec2(wa, wb);
  wTeam = team;
  wHeading = heading;
  wCell = ivec4(j, mode, tile);
}
`;

/** The shared edits: the world head before main, the vertex split by the layers a row may stamp. */
function deriveHead(src: string, perRow: number): string {
  let s = swapOnce(src, '\nvoid main() {', `${SPLAT_VS_HEAD}\nvoid main() {`, 'main');
  s = swapOnce(s, `int sprite = vid / ${perRow};\n  int corner = vid - sprite * ${perRow};`, 'int sprite = vid / uWVerts;\n  int corner = vid - sprite * uWVerts;', 'vertex split');
  return s;
}

/** Rows into the grid, as points: each its spot or wedge. No distance cull: its uniform is set off (it moves with the camera). */
export function worldPointVs(): string {
  const s = deriveHead(HEAT_VS, 3);
  const tailFrom = s.indexOf('  vec4 clip = uViewProj * vec4(p - uOrigin, 1.0);');
  if (tailFrom < 0) throw new Error('world heat shader: splat tail not found');
  return (
    s.slice(0, tailFrom) +
    `  float visible = 1.0;
  if (cutAway(p)) visible *= uCutLo.w;
  if (reject || fade <= 0.0 || visible <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float w = sgn * fade * visible * uWeight;
  worldEmit(p, p, w, w, 0u, dirQ, worldTeam(vTeamAB, sgn), corner);
}
`
  );
}

/** Line heat into the grid: each row's segment from the route's previous sample. */
export function worldLineVs(): string {
  const s = deriveHead(LINE_HEAT_VS, 18);
  const tailFrom = s.indexOf('  vec4 clipA = uViewProj * vec4(a - uOrigin, 1.0);');
  if (tailFrom < 0) throw new Error('world heat shader: line tail not found');
  return (
    s.slice(0, tailFrom) +
    `  if (reject || fade <= 0.0 || visible <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float w = sgn * fade * visible * uWeight;
  worldEmit(a, p, w * fadeA, w * fadeB, lineFlags, 255u, worldTeam(vTeamAB, sgn), corner);
}
`
  );
}

/** A cell of a row's quad: the WGSL `worldAdd`'s loop body at this cell's centre. */
export const WORLD_SPLAT_FS = `#version 300 es
precision highp float;
precision highp int;
${GRID_GLSL}
flat in vec3  wA;
flat in vec3  wB;
flat in vec2  wW;
flat in vec3  wTeam;
flat in vec2  wHeading;
flat in ivec4 wCell;
uniform vec2  uWedge;
uniform float uWedgeNorm;
uniform float uCenter;
uniform float uEdge;
uniform float uFalloff;
uniform int   uSmooth;
uniform int   uUseCurve;
uniform sampler2D uCurveTex;
layout(location = 0) out vec4 outHeat;

float wRamp(float d) {
  float t;
  if (uUseCurve == 1) {
    t = textureLod(uCurveTex, vec2(mix(${CURVE_U0}, ${CURVE_U1}, d), 0.5), 0.0).r;
  } else {
    t = pow(max(0.0, 1.0 - d), uFalloff);
    if (uSmooth == 1) t = smoothstep(0.0, 1.0, t);
  }
  return mix(uEdge, uCenter, t);
}

void main() {
  int j = wCell.x;
  int mode = wCell.y;
  ivec2 cell = ivec2(gl_FragCoord.xy) - wCell.zw;
  vec2 cxz = uWOrigin.xz + (vec2(cell) + 0.5) * uWCell.x;
  vec3 a = wA;
  vec3 b = wB;
  float v;
  if ((mode & 1) != 0) {
    v = wW.y * ((uWDims.w & ${W_CELL}) != 0 ? uWMass : uCenter);
  } else {
    float r = uWOrigin.w;
    float e0;
    float e1;
    if (uWCell.w > 0.5) {
      e0 = uWOrigin.y + float(j) * uWCell.z;
      e1 = e0 + uWCell.z;
    } else {
      e0 = wEdge(j);
      e1 = wEdge(j + 1);
    }
    bool flatY = (uWDims.w & ${W_PROJECT}) != 0;
    vec3 ab = b - a;
    float len2 = dot(ab, ab);
    float d;
    float t = 1.0;
    if ((uWDims.w & ${W_LINES}) != 0 && len2 > 1e-12) {
      // Height: the segment's middle within this layer, so a thick layer counts as near as its nearest part.
      float mid = mix(a.y, b.y, 0.5);
      vec3 c = vec3(cxz.x, flatY ? mid : clamp(mid, e0, e1), cxz.y);
      t = dot(c - a, ab) / len2;
      if (t < 0.0) {
        if ((mode & 4) == 0) discard;
        d = distance(c, a);
      } else if (t > 1.0) {
        if ((mode & 8) == 0) discard;
        d = distance(c, b);
      } else {
        d = distance(c, a + ab * t);
      }
    } else {
      float dy = flatY ? 0.0 : b.y - clamp(b.y, e0, e1);
      d = length(vec3(cxz.x - b.x, dy, cxz.y - b.z));
    }
    float du = d / r;
    if (du > 1.0) discard;
    v = wRamp(du) * mix(wW.x, wW.y, clamp(t, 0.0, 1.0));
    if ((mode & 2) != 0) {
      vec2 o = cxz - b.xz;
      float dl = length(o);
      if (dl > r * 1e-4) {
        float off = acos(clamp(dot(o / dl, wHeading), -1.0, 1.0));
        float sw = max(uWedge.y, 0.02);
        float e = clamp((off - (uWedge.x - sw)) / (2.0 * sw), 0.0, 1.0);
        v = v * (1.0 - e * e * (3.0 - 2.0 * e)) * uWedgeNorm;
      }
    }
  }
  if ((uWDims.w & ${W_RATE}) != 0) {
    // The rate map's sums, as the splat writes them (HEAT_FS): the heat, the + side's heat, the square over the pass weight.
    float av = abs(v);
    outHeat = vec4(av, av * wTeam.x, av * av / max(wTeam.y, 1e-20), 0.0);
    return;
  }
  outHeat = vec4(v, v * wTeam.x, v * wTeam.y, v * wTeam.z);
}
`;

/** The sums into the field shown, held to the half-float range. */
const COPY_FS = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
layout(location = 0) out vec4 outColor;
void main() { outColor = clamp(texelFetch(uSrc, ivec2(gl_FragCoord.xy), 0), vec4(-65000.0), vec4(65000.0)); }
`;

/** What the paint and the cloud share: the view, the scene's depth and the field's atlas. */
const VIEW_GLSL = `#version 300 es
precision highp float;
precision highp int;
uniform mat4  uVInv;         // clip to world, relative to the camera's origin (FrameParams.viewProjRel)
uniform vec4  uVOrigin;      // grid corner x, bottom y, corner z (origin-relative), 1 when the layers are even
uniform vec4  uVSize;        // grid size x, height, size z, layers
uniform vec4  uVScreen;      // the heat target's size, scene pixels per heat texel, the shortest cell side
uniform vec4  uVLook;        // the cloud: 1 / frame gain, saturation, signed, response
uniform vec4  uVLook2;       // floor, team colours, team boost, opacity
uniform vec4  uVBand;        // altitude band low, high (origin-relative; low > high: none), unused, steps
uniform vec4  uVSlab;        // unused xy, the ground's height, 1 to paint it where nothing is drawn
uniform vec4  uVCut[3];      // the data's cut (cut/draw.ts), origin-relative
uniform vec4  uVMarch;       // the cloud's depth unit (worldHeat.ts cloudDepth), unused yzw
uniform vec4  uVEdges[${EDGE_VEC4S}];  // the layers' edges relative to the bottom, uneven layers only
uniform ivec4 uVDims;        // cells across x, layers, cells across z, tiles across
uniform vec2  uVAtlas;       // 1 / the atlas's size
uniform sampler2D uField;
uniform sampler2D uDepth;

#ifdef REVERSE_Z
const float Z_NEAR = 1.0;
const float Z_MID = 0.5;
const float Z_FAR = 1e-7;
bool isSky(float d) { return d <= 0.0; }
float depthNdc(float d) { return d; }
#else
const float Z_NEAR = -1.0;
const float Z_MID = 0.0;
const float Z_FAR = 1.0;
bool isSky(float d) { return d >= 0.999999; }
float depthNdc(float d) { return d * 2.0 - 1.0; }
#endif

float vEdge(int i) { return uVEdges[i >> 2][i & 3]; }

// Height to the layer coordinate: layer centres at (j + 0.5) / ny.
float heightV(float y) {
  int ny = uVDims.y;
  float ly = y - uVOrigin.y;
  if (uVOrigin.w > 0.5) return ly / max(1e-9, uVSize.y);
  if (ly <= vEdge(0)) return 0.0;
  if (ly >= vEdge(ny)) return 1.0;
  int lo = 0;
  int hi = ny;
  while (hi - lo > 1) {
    int m = (lo + hi) / 2;
    if (vEdge(m) <= ly) lo = m; else hi = m;
  }
  return (float(lo) + (ly - vEdge(lo)) / max(1e-9, vEdge(lo + 1) - vEdge(lo))) / float(ny);
}

vec3 unproject(vec3 ndc) {
  vec4 h = uVInv * vec4(ndc, 1.0);
  return h.xyz / h.w;
}

vec2 tileOf(int j) {
  return vec2(float((j % uVDims.w) * uVDims.x), float((j / uVDims.w) * uVDims.z));
}

// The field at a point: bilinear within the two nearest layers' tiles, mixed between them (a 3D texture's
// trilinear read with clamp-to-edge, as on WebGPU).
vec4 fieldAt(vec3 p) {
  vec3 uvw = vec3((p.x - uVOrigin.x) / uVSize.x, heightV(p.y), (p.z - uVOrigin.z) / uVSize.z);
  if (any(lessThan(uvw, vec3(0.0))) || any(greaterThan(uvw, vec3(1.0)))) return vec4(0.0);
  int ny = uVDims.y;
  float fy = uvw.y * uVSize.w - 0.5;
  float fl = floor(fy);
  int ja = clamp(int(fl), 0, ny - 1);
  int jb = clamp(int(fl) + 1, 0, ny - 1);
  vec2 n = vec2(float(uVDims.x), float(uVDims.z));
  vec2 tx = clamp(uvw.xz * n, vec2(0.5), n - 0.5);
  vec4 fa = textureLod(uField, (tileOf(ja) + tx) * uVAtlas, 0.0);
  vec4 fb = textureLod(uField, (tileOf(jb) + tx) * uVAtlas, 0.0);
  return mix(fa, fb, fy - fl);
}

vec2 ndcOf(vec2 px) {
  return px / uVScreen.xy * 2.0 - 1.0;
}
float sceneDepth(vec2 px) {
  ivec2 dims = textureSize(uDepth, 0);
  ivec2 dc = clamp(ivec2(px * uVScreen.z), ivec2(0), dims - ivec2(1));
  return texelFetch(uDepth, dc, 0).r;
}
`;

/** The paint: the field at every visible surface, into the heat target. */
export const WORLD_PAINT_FS =
  VIEW_GLSL +
  `
layout(location = 0) out vec4 outHeat;
void main() {
  vec2 px = gl_FragCoord.xy;
  float d = sceneDepth(px);
  vec2 ndc = ndcOf(px);
  // The surface point under this texel. With no level loaded the ground is a plane at the ground height.
  vec3 p = vec3(0.0);
  bool hit = !isSky(d);
  if (hit) {
    p = unproject(vec3(ndc, depthNdc(d)));
  } else if (uVSlab.w > 0.5) {
    vec3 a = unproject(vec3(ndc, Z_NEAR));
    vec3 dir = unproject(vec3(ndc, Z_MID)) - a;
    if (abs(dir.y) > 1e-12) {
      float t = (uVSlab.z - a.y) / dir.y;
      hit = t >= 0.0;
      p = a + dir * t;
    }
  }
  // The texel's footprint on the surface, from its neighbours, held to a few cells: see the WGSL copy.
  float reach = uVScreen.w * 4.0;
  vec3 fx = dFdx(p) * 0.5;
  vec3 fy = dFdy(p) * 0.5;
  if (length(fx) > reach) fx = normalize(fx) * reach;
  if (length(fy) > reach) fy = normalize(fy) * reach;
  if (!hit) {
    outHeat = vec4(0.0);
    return;
  }
  outHeat = 0.25 * (fieldAt(p + 0.5 * (fx + fy)) + fieldAt(p + 0.5 * (fx - fy)) + fieldAt(p - 0.5 * (fx + fy)) + fieldAt(p - 0.5 * (fx - fy)));
}
`;

/** The Oklab conversion the composite colours team heat with, taken from its source so the two never differ. */
const OKLAB_GLSL = (() => {
  const a = COMPOSITE_FS.indexOf('vec3 oklabToSrgb(');
  const b = COMPOSITE_FS.indexOf('\n}\n', a);
  if (a < 0 || b < 0) throw new Error('world heat shader: oklabToSrgb not found');
  return COMPOSITE_FS.slice(a, b + 3);
})();

/** The cloud: a ray through the field, coloured as the composite colours heat. */
export const WORLD_MARCH_FS =
  VIEW_GLSL +
  OKLAB_GLSL +
  `
uniform sampler2D uLut;
layout(location = 0) out vec4 outColour;
layout(location = 1) out vec4 outMeter;

// The composite's mapping (COMPOSITE_FS, the plain and team paths): density to ramp, colour and alpha.
vec4 heatColour(vec4 hv) {
  float h = hv.r * uVLook.x;
  float k = abs(h) / max(uVLook.y, 1e-6);
  float t = k;
  if (uVLook.w > 1.5) t = log2(1.0 + k * 7.0) / 3.0; else if (uVLook.w > 0.5) t = 1.0 - exp(-k);
  t = clamp(t, 0.0, 1.0);
  if (uVLook2.x > 0.0 && k > 1e-4) t = mix(uVLook2.x, 1.0, t);
  float row = (uVLook.z > 0.5 && h < 0.0) ? 0.75 : 0.25;
  vec4 c = textureLod(uLut, vec2(t, row), 0.0);
  vec3 rgb = c.rgb;
  if (uVLook2.y > 0.5) {
    float w = max(abs(hv.r), 1e-6);
    vec2 ab = vec2(hv.g, hv.b) / w * max(0.0, uVLook2.z);
    rgb = oklabToSrgb(clamp(abs(hv.a) / w, 0.0, 1.0), ab.x, ab.y);
  }
  return vec4(rgb, c.a);
}

// Where a ray enters and leaves a slab, or (1, 0) when it misses.
vec2 slabSpan(float o, float d, float lo, float hi, vec2 span) {
  if (abs(d) < 1e-12) {
    if (o < lo || o > hi) return vec2(1.0, 0.0);
    return span;
  }
  float a = (lo - o) / d;
  float b = (hi - o) / d;
  return vec2(max(span.x, min(a, b)), min(span.y, max(a, b)));
}

void main() {
  outColour = vec4(0.0);
  outMeter = vec4(0.0);
  vec2 px = gl_FragCoord.xy;
  vec2 ndc = ndcOf(px);
  vec3 p0 = unproject(vec3(ndc, Z_NEAR));
  float d = sceneDepth(px);
  vec3 p1 = isSky(d) ? unproject(vec3(ndc, Z_FAR)) : unproject(vec3(ndc, depthNdc(d)));
  vec3 dir = p1 - p0;
  vec2 span = vec2(0.0, 1.0);
  span = slabSpan(p0.x, dir.x, uVOrigin.x, uVOrigin.x + uVSize.x, span);
  span = slabSpan(p0.y, dir.y, uVOrigin.y, uVOrigin.y + uVSize.y, span);
  span = slabSpan(p0.z, dir.z, uVOrigin.z, uVOrigin.z + uVSize.z, span);
  if (uVBand.x <= uVBand.y) span = slabSpan(p0.y, dir.y, uVBand.x, uVBand.y, span);
  for (int k = 0; k < 3; k++) span = slabSpan(p0[k], dir[k], uVCut[0][k], uVCut[1][k], span);
  if (uVCut[1].w > 0.5) span = slabSpan(dot(p0.xz, uVCut[2].xy), dot(dir.xz, uVCut[2].xy), uVCut[2].z, uVCut[2].w, span);
  if (span.y <= span.x) return;
  // Samples on planes fixed in the world across the ray's steepest axis, each a slice cut to the span, opacity per
  // the kernel's depth unit: as on WebGPU (worldHeat.ts WORLD_MARCH_WGSL), which says why.
  vec3 ad = abs(dir);
  int ax = 0;
  if (ad.y >= ad.x && ad.y >= ad.z) ax = 1; else if (ad.z >= ad.x) ax = 2;
  float da = dir[ax];
  float base = uVOrigin[ax];
  float e0 = p0[ax] + da * span.x - base;
  float e1 = p0[ax] + da * span.y - base;
  float lo = min(e0, e1);
  float hi = max(e0, e1);
  float s = uVScreen.w * 0.5;
  float need = (hi - lo) / s + 1.0;
  if (need > uVBand.w) s *= exp2(ceil(log2(need / uVBand.w)));
  float kLo = floor(lo / s + 0.5);
  float kHi = floor(hi / s + 0.5);
  float n = min(kHi - kLo + 1.0, uVBand.w + 2.0);
  float slice = s * length(dir) / max(abs(da), 1e-12);
  float per = slice / max(uVMarch.x, 1e-9);
  // Thickness adds up along the ray, the colour is the hottest heat's (WORLD_MARCH_WGSL, which says why).
  float alpha = 0.0;
  vec3 tint = vec3(0.0);
  float heavy = 0.0;
  float peak = 0.0;
  float peakSigned = 0.0;
  for (int i = 0; i < ${MARCH_STEPS} + 2; i++) {
    if (float(i) >= n) break;
    float k = da < 0.0 ? kHi - float(i) : kLo + float(i);
    float c0 = k * s;
    float part = clamp((min(c0 + 0.5 * s, hi) - max(c0 - 0.5 * s, lo)) / s, 0.0, 1.0);
    if (part <= 0.0) continue;
    float at = clamp(c0, lo, hi) + base;
    vec3 p = p0 + dir * ((at - p0[ax]) / da);
    vec4 hv = fieldAt(p);
    if (abs(hv.r) > peak) {
      peak = abs(hv.r);
      peakSigned = hv.r;
    }
    if (abs(hv.r) * uVLook.x <= 1e-4 * uVLook.y) continue;
    vec4 c = heatColour(hv);
    float al = 1.0 - pow(1.0 - clamp(c.a * uVLook2.w, 0.0, 0.995), per * part);
    float q = hv.r * uVLook.x / max(uVLook.y, 1e-6);
    float w = q * q * q * q * part * (1.0 - alpha);
    tint += c.rgb * w;
    heavy += w;
    alpha += al * (1.0 - alpha);
    if (alpha > 0.995) break;
  }
  outColour = heavy > 0.0 ? vec4(tint / heavy * alpha, alpha) : vec4(0.0);
  outMeter = vec4(peakSigned, 0.0, 0.0, 0.0);
}
`;

/** The cloud over the picture: premultiplied, times how far it has faded in. */
const BLIT_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uCloud;
uniform float uFade;
// The bars' halo (worldBars.ts): strength (0: none), a halo texel; blurred over thirteen taps and added, as on WebGPU.
uniform vec4 uHaloK;
uniform sampler2D uHalo;
layout(location = 0) out vec4 outColor;
void main() {
  vec4 c = texture(uCloud, vUv) * uFade;
  if (uHaloK.x > 0.0) {
    vec3 sum = texture(uHalo, vUv).rgb * 0.2;
    for (int i = 0; i < 6; i++) {
      float a = float(i) * 1.0471976 + 0.5;
      vec2 d = vec2(cos(a), sin(a)) * uHaloK.yz;
      sum += texture(uHalo, vUv + d * 1.5).rgb * 0.08;
      sum += texture(uHalo, vUv + d * 3.5).rgb * 0.0533;
    }
    c.rgb += sum * (0.35 * uHaloK.x * uFade);
  }
  outColor = c;
}
`;

interface Prog {
  prog: WebGLProgram;
  u: UniformCache;
}

/** A program being compiled off the frame (KHR_parallel_shader_compile where there is one). */
interface Making {
  vs: string;
  fs: string;
  started: WebGLProgram | null;
}

interface Atlas {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
  /** Tiles across, the atlas's width and height. */
  tx: number;
  w: number;
  h: number;
}

/** How a grid's layers lie in a 2D atlas of at most `max` texels a side; null when they do not fit. */
export function atlasLayout(g: Pick<WorldGrid, 'nx' | 'ny' | 'nz'>, max: number): { tx: number; w: number; h: number } | null {
  if (g.nx > max || g.nz > max) return null;
  const tx = Math.max(1, Math.min(g.ny, Math.floor(max / g.nx)));
  const h = Math.ceil(g.ny / tx) * g.nz;
  return h <= max ? { tx, w: tx * g.nx, h } : null;
}

/**
 * The most layers a row's quads may cover: a span of `reach` anywhere in the grid's height. Even layers count by
 * their thickness, uneven ones by sliding the span up the edges.
 */
export function rowLayers(g: WorldGrid, reach: number): number {
  if (g.projectDown || g.ny <= 1) return 1;
  const e = g.yEdges;
  // Even layers: one under the span's start, and those its length reaches (a hair over, for the edges' rounding).
  if (g.uniformY) return Math.min(MAX_ROW_LAYERS, g.ny, Math.ceil(reach / Math.max(1e-9, (e[g.ny] - e[0]) / g.ny) + 1e-3) + 1);
  let most = 1;
  let j1 = 0;
  for (let j0 = 0; j0 < g.ny; j0++) {
    // A span starting just under the top of layer j0 reaches up to edges[j0 + 1] + reach.
    const top = e[j0 + 1] + reach;
    if (j1 < j0) j1 = j0;
    while (j1 + 1 < g.ny && e[j1 + 1] < top) j1++;
    most = Math.max(most, j1 - j0 + 1);
  }
  return Math.min(MAX_ROW_LAYERS, most);
}

/** Uniform arrays of the layers' edges, relative to `base`, for uneven layers. */
function edgeArray(g: WorldGrid, base: number, out: Float32Array): Float32Array {
  out.fill(0);
  if (!g.uniformY) for (let i = 0; i <= g.ny && i < out.length; i++) out[i] = g.yEdges[i] - base;
  return out;
}

export class GlWorldHeat {
  /** A program failed to compile: world heat stays off on this context. */
  failed = false;
  /** Fields shown so far: goes up at each publish. */
  swaps = 0;
  /** The cloud was drawn this frame or is kept from one: the composite lays it over the picture. */
  cloudShown = false;
  /** How far the cloud has faded in over the sprites, 0..1. */
  cloudFade = 1;
  /** Bars (worldBars.ts): drawn into a target of their own, laid over the picture as the cloud is. */
  bars: GlBars | null = null;
  barsShown = false;

  private readonly progs = new Map<string, Prog>();
  private readonly making = new Map<string, Making>();
  private readonly parallel: { COMPLETION_STATUS_KHR: number } | null;
  private readonly maxSide: number;
  private readonly accFormat: number;

  // The grid being built: its sums.
  private gridKey = '';
  private grid: WorldGrid | null = null;
  private acc: Atlas | null = null;
  /** The field shown, with the grid it was built on. */
  private front: (Atlas & { grid: WorldGrid; look: WorldLook }) | null = null;
  /** The look the field shown was folded for (`withWorldLook`), null before there is one. */
  get frontLook(): WorldLook | null {
    return this.front?.look ?? null;
  }

  // The cloud's targets, at the heat target's size.
  private cloud: WebGLTexture | null = null;
  meter: WebGLTexture | null = null;
  meterFbo: WebGLFramebuffer | null = null;
  private cloudFbo: WebGLFramebuffer | null = null;
  private targetW = 0;
  private targetH = 0;

  private readonly edges = new Float32Array(EDGE_VEC4S * 4);
  private readonly inv = new Float32Array(16);
  private readonly cutLanes = new Float32Array(CUT_LANES);

  constructor(
    private readonly gl: WebGL2RenderingContext,
    float: FloatTargetSupport,
    private readonly vao: WebGLVertexArrayObject,
  ) {
    this.parallel = gl.getExtension('KHR_parallel_shader_compile') as { COMPLETION_STATUS_KHR: number } | null;
    const tex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const rb = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number;
    const vp = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
    this.maxSide = Math.max(256, Math.min(tex, rb, vp[0], vp[1]));
    // 32-bit sums where they can be blended, else half floats.
    this.accFormat = float.blendF32 ? gl.RGBA32F : gl.RGBA16F;
  }

  /** Whether a context can hold world heat at all: float targets to add into. */
  static supported(float: FloatTargetSupport): boolean {
    return float.renderF32 && float.renderF16;
  }

  /**
   * The limits the grid is sized within (`maxCellsFor`, `chooseWorldGrid`). Any grid within them packs into an
   * atlas of `maxSide`: at most a quarter of its area, and half its side a layer.
   */
  get limits(): { maxBinding: number; max3D: number } {
    const m = this.maxSide;
    return { maxBinding: (m * m * 8) / 4, max3D: Math.floor(m / 2) };
  }

  /** Bytes held: the sums of the grid being built and the field shown. */
  get bytes(): number {
    const per = this.accFormat === this.gl.RGBA32F ? 16 : 8;
    const a = this.acc ? this.acc.w * this.acc.h * per : 0;
    const f = this.front ? this.front.w * this.front.h * 8 : 0;
    return a + f;
  }

  get published(): boolean {
    return this.front !== null;
  }

  private make(key: string, vs: () => string, fs: string): boolean {
    if (this.progs.has(key)) return true;
    if (this.failed) return false;
    const gl = this.gl;
    let m = this.making.get(key);
    if (!m) {
      try {
        m = { vs: vs(), fs, started: null };
      } catch (e) {
        this.failed = true;
        console.warn(`world heat: ${key} could not be derived`, e);
        return false;
      }
      const job = m;
      warmPrograms(gl, () => {
        job.started = compileProgram(gl, job.vs, job.fs, `world heat ${key}`);
      });
      this.making.set(key, m);
      if (this.parallel) return false;
    }
    if (this.parallel && m.started && !gl.getProgramParameter(m.started, this.parallel.COMPLETION_STATUS_KHR)) return false;
    this.making.delete(key);
    try {
      const prog = compileProgram(gl, m.vs, m.fs, `world heat ${key}`);
      this.progs.set(key, { prog, u: new UniformCache(gl, prog) });
      return true;
    } catch (e) {
      this.failed = true;
      console.warn(`world heat: ${key} failed to compile`, e);
      return false;
    }
  }

  /** Start compiling what a frame of this kind needs; true once all of it is there. */
  prepare(kind: WorldHeatDraw['kind'], lines: boolean): boolean {
    let ok = this.make(lines ? 'lines' : 'points', lines ? worldLineVs : worldPointVs, WORLD_SPLAT_FS);
    ok = this.make('copy', () => FULLSCREEN_VS, COPY_FS) && ok;
    if (kind === 'surface') ok = this.make('paint', () => FULLSCREEN_VS, WORLD_PAINT_FS) && ok;
    else if (kind === 'bars') {
      ok = this.make('barsColumn', () => FULLSCREEN_VS, BARS_COLUMN_FS) && ok;
      ok = this.make('barsFold', () => FULLSCREEN_VS, BARS_FOLD_FS) && ok;
      ok = this.make('bars', () => BARS_VS, BARS_FS) && ok;
      ok = this.make('barsHalo', () => FULLSCREEN_VS, BARS_HALO_FS) && ok;
      ok = this.make('blit', () => FULLSCREEN_VS, BLIT_FS) && ok;
    } else {
      ok = this.make('march', () => FULLSCREEN_VS, WORLD_MARCH_FS) && ok;
      ok = this.make('blit', () => FULLSCREEN_VS, BLIT_FS) && ok;
    }
    return ok;
  }

  /** The splat program for this frame's rows. */
  splatProg(lines: boolean): Prog | null {
    return this.progs.get(lines ? 'lines' : 'points') ?? null;
  }

  private makeAtlas(w: number, h: number, format: number, linear: boolean): Atlas | null {
    const gl = this.gl;
    const tex = gl.createTexture();
    const fbo = gl.createFramebuffer();
    if (!tex || !fbo) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
    const f = linear ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) {
      gl.deleteTexture(tex);
      gl.deleteFramebuffer(fbo);
      return null;
    }
    return { tex, fbo, tx: 0, w, h };
  }

  private freeAtlas(a: Atlas | null): void {
    if (!a) return;
    this.gl.deleteTexture(a.tex);
    this.gl.deleteFramebuffer(a.fbo);
  }

  /** The sums' atlas for this draw, made again when the grid changes. False when it cannot be. */
  ensure(d: WorldHeatDraw): boolean {
    if (this.gridKey === d.gridKey && this.acc) return true;
    this.freeAtlas(this.acc);
    this.acc = null;
    this.gridKey = '';
    const lay = atlasLayout(d.grid, this.maxSide);
    if (!lay) return false;
    const a = this.makeAtlas(lay.w, lay.h, this.accFormat, false);
    if (!a) return false;
    a.tx = lay.tx;
    this.acc = a;
    this.grid = d.grid;
    this.gridKey = d.gridKey;
    // Made empty: the first frame's reset clears it anyway, but a grid made mid-build must not add to garbage.
    this.clearAcc();
    return true;
  }

  private clearAcc(): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.acc!.fbo);
    gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** The sums zeroed when asked: before this frame's rows. */
  begin(d: WorldHeatDraw): void {
    if (d.reset) this.clearAcc();
  }

  /** Vertices a row for this grid: six a layer it may stamp. */
  vertsPerRow(g: WorldGrid, radius: number, lines: boolean): number {
    return 6 * rowLayers(g, radius * (lines ? 4 : 2));
  }

  /** Rows a frame for this grid within the fragment and vertex budgets. */
  rowsPerFrame(g: WorldGrid, radius: number, lines: boolean): number {
    const layers = rowLayers(g, radius * (lines ? 4 : 2));
    const across = (2 * radius) / Math.max(1e-9, g.cell) + 1;
    const foot = Math.max(1, across * across) * (lines ? 2 : 1);
    // A row covers its own layer and those within the radius: the most, at worst; half of it on average.
    const frags = Math.max(1, foot * Math.max(1, layers * 0.6));
    const rows = Math.min(FRAGMENTS_PER_FRAME / frags, VERTICES_PER_FRAME / (6 * layers));
    return Math.max(16384, Math.min(2 * 1024 * 1024, Math.floor(rows / 4096) * 4096));
  }

  /** The splat's grid uniforms and target, for this frame's rows: binds the sums' atlas. */
  splatTarget(u: UniformCache, d: WorldHeatDraw, lines: boolean, radius: number): { fbo: WebGLFramebuffer; w: number; h: number; verts: number } {
    const g = d.grid;
    const a = this.acc!;
    // Bars count each row in its own cell (not stamped: wedges and line heat are): one quad a row.
    const cellOnly = !!g.bar && !d.stamp;
    const layers = cellOnly ? 1 : rowLayers(g, radius * (lines ? 4 : 2));
    const thick = g.ny > 0 ? (g.yEdges[g.ny] - g.yEdges[0]) / g.ny : 1;
    u.f4('uWOrigin', g.minX, g.yEdges[0], g.minZ, radius);
    u.f4('uWCell', g.cell, 1 / g.cell, thick, g.uniformY ? 1 : 0);
    u.f1('uWMass', cellOnly ? (d.fold.xz[0] ?? 1) : 0);
    const flags = (d.channels > 1 ? W_TEAM : 0) | (g.projectDown ? W_PROJECT : 0) | (lines ? W_LINES : 0) | (d.rate ? W_RATE : 0) | (cellOnly ? W_CELL : 0);
    const gl = this.gl;
    const dims = u.loc('uWDims');
    if (dims) gl.uniform4i(dims, g.nx, g.ny, g.nz, flags);
    const atlas = u.loc('uWAtlas');
    if (atlas) gl.uniform4i(atlas, a.tx, a.w, a.h, layers);
    const edges = u.loc('uWEdges[0]') ?? u.loc('uWEdges');
    if (edges) gl.uniform4fv(edges, edgeArray(g, 0, this.edges));
    u.i1('uWVerts', 6 * layers);
    return { fbo: a.fbo, w: a.w, h: a.h, verts: 6 * layers };
  }

  /** The sums into the field shown: from now on it is what the paint and the cloud read. */
  publish(d: WorldHeatDraw, look: WorldLook): void {
    const a = this.acc;
    const p = this.progs.get('copy');
    if (!a || !p || d.grid !== this.grid) return;
    const gl = this.gl;
    let f = this.front;
    if (!f || f.w !== a.w || f.h !== a.h) {
      const made = this.makeAtlas(a.w, a.h, gl.RGBA16F, true);
      if (!made) return;
      this.freeAtlas(f);
      f = this.front = { ...made, grid: d.grid, look };
    }
    f.tx = a.tx;
    f.grid = d.grid;
    f.look = look;
    gl.bindFramebuffer(gl.FRAMEBUFFER, f.fbo);
    gl.viewport(0, 0, f.w, f.h);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.useProgram(p.prog);
    p.u.i1('uSrc', 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, a.tex);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    this.swaps++;
  }

  /** The view uniforms of the field shown, and its textures bound (0 the field, 1 the depth). */
  private bindView(u: UniformCache, params: FrameParams, d: WorldHeatDraw, depth: WebGLTexture, heatW: number, heatH: number, sceneW: number): void {
    const gl = this.gl;
    const f = this.front!;
    const g = f.grid;
    const o = params.origin;
    u.mat4('uVInv', invert4(params.viewProjRel, this.inv));
    u.f4('uVOrigin', g.minX - o[0], g.yEdges[0] - o[1], g.minZ - o[2], g.uniformY ? 1 : 0);
    u.f4('uVSize', g.nx * g.cell, g.yEdges[g.ny] - g.yEdges[0], g.nz * g.cell, g.ny);
    u.f4('uVScreen', heatW, heatH, sceneW / Math.max(1, heatW), Math.min(g.cell, (g.yEdges[g.ny] - g.yEdges[0]) / g.ny));
    const h = params.heat;
    u.f4('uVLook', 1 / Math.max(1e-9, params.heatGain), h.saturation, params.mode === 'heat-difference' || h.signed ? 1 : 0, h.response);
    u.f4('uVLook2', h.floor, h.teamColors ? 1 : 0, h.teamBoost, d.volume.opacity);
    const band = d.volume.band;
    u.f4('uVBand', band ? band[0] - o[1] : 1, band ? band[1] - o[1] : 0, 0, MARCH_STEPS);
    u.f4('uVSlab', 0, 0, h.groundY - o[1], params.level ? 0 : 1);
    const cut = u.loc('uVCut[0]') ?? u.loc('uVCut');
    if (cut) {
      cutFrom(hardCut(params.cut?.data), o, this.cutLanes);
      gl.uniform4fv(cut, this.cutLanes);
    }
    u.f4('uVMarch', cloudDepth(d.radius), 0, 0, 0);
    const edges = u.loc('uVEdges[0]') ?? u.loc('uVEdges');
    if (edges) gl.uniform4fv(edges, edgeArray(g, g.yEdges[0], this.edges));
    const dims = u.loc('uVDims');
    if (dims) gl.uniform4i(dims, g.nx, g.ny, g.nz, f.tx);
    u.f2('uVAtlas', 1 / f.w, 1 / f.h);
    u.i1('uField', 0);
    u.i1('uDepth', 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, f.tex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, depth);
  }

  /** The field at every visible surface into the heat target; over the sprites there, mixed in by `fade`. */
  paint(params: FrameParams, d: WorldHeatDraw, target: WebGLFramebuffer, depth: WebGLTexture, heatW: number, heatH: number, sceneW: number, over: boolean, fade: number): void {
    const p = this.progs.get('paint');
    if (!p || !this.front) return;
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.viewport(0, 0, heatW, heatH);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.colorMask(true, true, true, true);
    if (over) {
      gl.enable(gl.BLEND);
      gl.blendColor(fade, fade, fade, fade);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.CONSTANT_COLOR, gl.ONE_MINUS_CONSTANT_COLOR);
    } else gl.disable(gl.BLEND);
    gl.useProgram(p.prog);
    this.bindView(p.u, params, d, depth, heatW, heatH, sceneW);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
  }

  private ensureCloud(w: number, h: number): boolean {
    if (this.cloudFbo && this.targetW === w && this.targetH === h) return true;
    const gl = this.gl;
    this.freeCloud();
    const tex = (format: number, filter: number) => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    this.cloud = tex(gl.RGBA16F, gl.LINEAR);
    this.meter = tex(gl.R32F, gl.NEAREST);
    this.cloudFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.cloudFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.cloud, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, this.meter, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    // The meter alone, for reading it back.
    this.meterFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.meterFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.meter, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) {
      this.freeCloud();
      return false;
    }
    this.targetW = w;
    this.targetH = h;
    return true;
  }

  private freeCloud(): void {
    const gl = this.gl;
    if (this.cloud) gl.deleteTexture(this.cloud);
    if (this.meter) gl.deleteTexture(this.meter);
    if (this.cloudFbo) gl.deleteFramebuffer(this.cloudFbo);
    if (this.meterFbo) gl.deleteFramebuffer(this.meterFbo);
    this.cloud = this.meter = null;
    this.cloudFbo = this.meterFbo = null;
    this.targetW = this.targetH = 0;
    this.cloudShown = false;
  }

  /** The cloud at the heat target's size, and the densest value on each ray for the exposure meter. */
  march(params: FrameParams, d: WorldHeatDraw, depth: WebGLTexture, lut: WebGLTexture, heatW: number, heatH: number, sceneW: number): void {
    const p = this.progs.get('march');
    if (!p || !this.front || !this.ensureCloud(heatW, heatH)) {
      this.cloudShown = false;
      return;
    }
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.cloudFbo);
    gl.viewport(0, 0, heatW, heatH);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.colorMask(true, true, true, true);
    gl.useProgram(p.prog);
    this.bindView(p.u, params, d, depth, heatW, heatH, sceneW);
    p.u.i1('uLut', 2);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, lut);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    this.cloudShown = true;
    this.barsShown = false;
  }

  /** The bars of the field shown (worldBars.ts) into their own target, laid over the picture as the cloud is. */
  drawBars(params: FrameParams, d: WorldHeatDraw, sceneDepth: WebGLTexture, lut: WebGLTexture, width: number, height: number, reverseZ: boolean, depth: DepthFormat): void {
    const fold = this.progs.get('barsFold');
    const draw = this.progs.get('bars');
    const halo = this.progs.get('barsHalo');
    const column = this.progs.get('barsColumn');
    const f = this.front;
    this.barsShown = false;
    if (!fold || !draw || !halo || !column || !f) return;
    this.bars ??= new GlBars(this.gl, this.vao, reverseZ, depth);
    if (!this.bars.render(params, d, { tex: f.tex, grid: f.grid, tx: f.tx, id: this.swaps }, sceneDepth, lut, width, height, column, fold, draw, halo)) return;
    this.barsShown = true;
    this.cloudShown = true;
  }

  /** What the exposure meters in place of the heat target: the cloud's densest value a ray, or every bar's. */
  get meterTarget(): { fbo: WebGLFramebuffer; w: number; h: number } | null {
    if (!this.cloudShown) return null;
    if (this.barsShown) return this.bars?.meterFbo ? { fbo: this.bars.meterFbo, w: this.bars.meterW, h: this.bars.meterH } : null;
    return this.meterFbo ? { fbo: this.meterFbo, w: this.targetW, h: this.targetH } : null;
  }

  /** The cloud over the picture, in the composite (its framebuffer and viewport bound). */
  drawCloud(): void {
    const p = this.progs.get('blit');
    const tex = this.barsShown ? (this.bars?.colourTex ?? null) : this.cloud;
    if (!this.cloudShown || !tex || !p) return;
    const gl = this.gl;
    gl.useProgram(p.prog);
    p.u.i1('uCloud', 0);
    p.u.f1('uFade', this.cloudFade);
    const halo = this.barsShown ? (this.bars?.halo ?? null) : null;
    p.u.f4('uHaloK', halo ? halo.strength : 0, halo ? 1 / halo.w : 0, halo ? 1 / halo.h : 0, 0);
    p.u.i1('uHalo', 1);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, halo ? halo.tex : tex);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }

  /** Free the grid and the field shown (the cloud's targets stay until `dispose`). */
  release(): void {
    this.freeAtlas(this.acc);
    this.freeAtlas(this.front);
    this.acc = null;
    this.front = null;
    this.grid = null;
    this.gridKey = '';
    this.cloudShown = false;
    this.barsShown = false;
    this.bars?.forget();
  }

  dispose(): void {
    this.release();
    this.freeCloud();
    this.bars?.dispose();
    this.bars = null;
    for (const p of this.progs.values()) this.gl.deleteProgram(p.prog);
    this.progs.clear();
  }
}

