/**
 * Bars on WebGL2 (render/worldBars.ts says what they are; webgpu/worldBars.ts is the reference).
 *
 * No compute, no indirect draw: the fold of the field shown into bars is a fragment pass over a target a texel a
 * bar (the field's mean over the bar's footprint, and the meter's value and the height it stands at), run when a new
 * field is shown. The draw runs every bar's vertices, instanced, and an empty bar drops its triangles outside the
 * clip volume, so WebGL2 holds fewer bars (`BARS_MAX_GL`). The bars go into a colour target of the
 * scene's size, depth-tested against the scene's depth (blitted in), laid over the picture where the cloud is.
 */

import type { FrameParams } from '../types';
import type { WorldGrid, WorldHeatDraw } from '../worldHeat';
import { barLayout, barLogRange, barTallest, barVerts, BARS_MAX_GL, COLUMN_GAP, HALO_SCALE, type BarLayout } from '../worldBars';
import { BAR_LEAST_PX } from '../webgpu/worldBars';
import type { UniformCache } from './glutil';
import { COMPOSITE_FS } from './shaders';

const EDGE_VEC4S = 13;

/**
 * The field shown, a column at a time (a texel a field cell): its hottest layer's channels, and that layer's heat
 * and the height its heat stands at. The bars' fold then reads these, not every layer for every bar.
 */
export const BARS_COLUMN_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uField;
uniform ivec4 uDims;   // field cells across x, layers, cells across z, the atlas's tiles across
uniform vec4  uYs;     // the ground's height (unused here), the most a bar sinks, a layer's thickness, 1 when even
uniform vec4  uEdges[${EDGE_VEC4S}];  // the layers' edges relative to the bottom, uneven layers only
layout(location = 0) out vec4 outTop;
layout(location = 1) out vec4 outAt;

float edge(int i) { return uYs.w > 0.5 ? float(i) * uYs.z : uEdges[i >> 2][i & 3]; }
vec4 cellAt(int x, int j, int z) {
  return texelFetch(uField, ivec2((j % uDims.w) * uDims.x + x, (j / uDims.w) * uDims.z + z), 0);
}

void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  float m = 0.0;
  int mj = 0;
  vec4 mv = vec4(0.0);
  for (int j = 0; j < uDims.y; j++) {
    vec4 f = cellAt(c.x, j, c.y);
    if (abs(f.r) > m) { m = abs(f.r); mj = j; mv = f; }
  }
  // Where its heat stands: the hottest layer's middle, pulled towards the neighbour holding more, down to its floor.
  float ws = 0.0;
  float ys = 0.0;
  for (int j = max(0, mj - 1); j <= min(uDims.y - 1, mj + 1); j++) {
    float a = abs(cellAt(c.x, j, c.y).r);
    ws += a;
    ys += a * 0.5 * (edge(j) + edge(j + 1));
  }
  float base = ys / max(ws, 1e-20) - min(0.5 * (edge(mj + 1) - edge(mj)), uYs.y);
  outTop = mv;
  outAt = vec4(m, base, 0.0, 0.0);
}
`;

/** The fold into bars: a texel a bar, from the columns (`BARS_COLUMN_FS`). */
export const BARS_FOLD_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uTop;
uniform sampler2D uColAt;
uniform ivec4 uDims;   // field cells across x, layers, cells across z
uniform ivec4 uBars;   // bars across x, bars across z, field cells a bar is across, 1 to stand on the ground
uniform vec4  uYs;     // the ground's height (relative to the grid's bottom)
uniform int   uHex;    // 1: hexagons (pointy-topped, k across the flats, odd rows half a hexagon right)
layout(location = 0) out vec4 outBar;
layout(location = 1) out vec4 outAt;

// The hexagon a point lies in, held to the grid (render/worldBars.ts hexOf; the WGSL copy rounds half to even too).
ivec2 hexOf(float px, float pz, float k) {
  float R = k / 1.7320508;
  float q = (0.57735027 * px - pz / 3.0) / R;
  float r = (0.66666667 * pz) / R;
  float s = -q - r;
  float rq = roundEven(q);
  float rr = roundEven(r);
  float rs = roundEven(s);
  float dq = abs(rq - q);
  float dr = abs(rr - r);
  float ds = abs(rs - s);
  if (dq > dr && dq > ds) rq = -rr - rs; else if (dr > ds) rr = -rq - rs;
  int ir = int(rr);
  int col = int(rq) + (ir - (ir & 1)) / 2;
  return ivec2(clamp(col, 0, uBars.x - 1), clamp(ir, 0, uBars.y - 1));
}

void main() {
  ivec2 b = ivec2(gl_FragCoord.xy);
  int k = uBars.z;
  int x0 = b.x * k;
  int z0 = b.y * k;
  int x1 = min(x0 + k, uDims.x);
  int z1 = min(z0 + k, uDims.z);
  float kf = float(k);
  if (uHex == 1) {
    // The field cells whose middles lie in this hexagon, from the box round it.
    float cx = kf * (float(b.x) + 0.5 * float(b.y & 1));
    float cz = 1.5 * kf / 1.7320508 * float(b.y);
    float rz = kf / 1.7320508;
    x0 = int(max(0.0, floor(cx - kf * 0.5 - 1.0)));
    x1 = int(clamp(ceil(cx + kf * 0.5 + 1.0), 0.0, float(uDims.x)));
    z0 = int(max(0.0, floor(cz - rz - 1.0)));
    z1 = int(clamp(ceil(cz + rz + 1.0), 0.0, float(uDims.z)));
  }
  vec4 sum = vec4(0.0);
  float n = 0.0;
  float best = -1.0;
  float base = uYs.x;
  // Every cell under the bar once, its hottest layer, as on WebGPU.
  for (int z = z0; z < z1; z++) {
    for (int x = x0; x < x1; x++) {
      if (uHex == 1 && hexOf(float(x) + 0.5, float(z) + 0.5, kf) != b) continue;
      sum += texelFetch(uTop, ivec2(x, z), 0);
      n += 1.0;
      vec2 at = texelFetch(uColAt, ivec2(x, z), 0).xy;
      if (at.x > best) {
        best = at.x;
        if (uBars.w == 0) base = at.y;
      }
    }
  }
  vec4 v = sum / max(n, 1.0);
  outBar = v;
  outAt = vec4(v.r, base, 0.0, 0.0);
}
`;
/** The Oklab conversion the composite colours team heat with, taken from its source so the two never differ. */
const OKLAB_GLSL = (() => {
  const a = COMPOSITE_FS.indexOf('vec3 oklabToSrgb(');
  const b = COMPOSITE_FS.indexOf('\n}\n', a);
  if (a < 0 || b < 0) throw new Error('bars shader: oklabToSrgb not found');
  return COMPOSITE_FS.slice(a, b + 3);
})();

const BARS_HEAD = `#version 300 es
precision highp float;
precision highp int;
uniform mat4 uViewProj;  // world to clip, relative to the camera's origin
uniform vec4 uOrigin;    // grid corner x, bottom y, corner z (origin-relative), a bar's width
uniform vec4 uLook;      // 1 / frame gain, saturation, signed, response
uniform vec4 uLook2;     // floor, team colours, team boost, how far the bars have risen
uniform vec4 uShape;     // 1 hexagons (0 squares), the tallest bar's height, 0, bars across x
uniform vec4 uPx;        // a pixel's size in the world per clip w, the least width in pixels, 1 when the depth is reversed
uniform vec4 uGlow;      // the scale's place the glow starts from, its strength, 1 for a log height, the log's span
uniform sampler2D uBars;
uniform sampler2D uAt;
uniform sampler2D uLut;
`;

/** The bars: every bar's vertices, instanced; an empty bar's outside the clip volume. */
export const BARS_VS =
  BARS_HEAD +
  OKLAB_GLSL +
  `
out vec4 vTeam;
out vec4 vNormal;
out vec4 vFace;
const float GAP = ${COLUMN_GAP};

// A bar's height, 0..1 of the tallest (see the WGSL copy).
float heightOf(float v) {
  float k = abs(v * uLook.x) / max(uLook.y, 1e-6);
  float lr = max(uGlow.w, 1.0);
  return uGlow.z > 0.5 ? clamp(log(1.0 + k * lr) / log(1.0 + lr), 0.0, 1.0) : clamp(k, 0.0, 1.0);
}
float heightAt(ivec2 p) {
  ivec2 d = textureSize(uBars, 0);
  if (p.x < 0 || p.y < 0 || p.x >= d.x || p.y >= d.y) return 0.0;
  return heightOf(texelFetch(uBars, p, 0).r);
}
// The mean height of a bar and its ring: six round a hexagon (odd rows half a bar right), eight round a square.
float ringHeight(ivec2 b, float own) {
  float sum = own + heightAt(b + ivec2(-1, 0)) + heightAt(b + ivec2(1, 0));
  if (uShape.x > 0.5) {
    int o = (b.y & 1) == 1 ? 0 : -1;
    sum += heightAt(b + ivec2(o, -1)) + heightAt(b + ivec2(o + 1, -1)) + heightAt(b + ivec2(o, 1)) + heightAt(b + ivec2(o + 1, 1));
    return sum / 7.0;
  }
  sum += heightAt(b + ivec2(-1, -1)) + heightAt(b + ivec2(0, -1)) + heightAt(b + ivec2(1, -1)) + heightAt(b + ivec2(-1, 1)) + heightAt(b + ivec2(0, 1)) + heightAt(b + ivec2(1, 1));
  return sum / 9.0;
}

vec3 rampColour(vec4 hv, float t) {
  float row = (uLook.z > 0.5 && hv.r < 0.0) ? 0.75 : 0.25;
  vec3 rgb = textureLod(uLut, vec2(t, row), 0.0).rgb;
  if (uLook2.y > 0.5) {
    float w = max(abs(hv.r), 1e-6);
    vec2 ab = vec2(hv.g, hv.b) / w * max(0.0, uLook2.z);
    rgb = oklabToSrgb(clamp(abs(hv.a) / w, 0.0, 1.0), ab.x, ab.y);
  }
  return rgb;
}

void main() {
  int nx = max(1, int(uShape.w));
  ivec2 bc = ivec2(gl_InstanceID % nx, gl_InstanceID / nx);
  vec4 hv = texelFetch(uBars, bc, 0);
  float foot = uOrigin.y + texelFetch(uAt, bc, 0).y;
  // Height and colour on one scale (see the WGSL copy): straight from the heat or on a log scale of it.
  float k = abs(hv.r * uLook.x) / max(uLook.y, 1e-6);
  float hf = heightOf(hv.r);
  vec2 c0 = uOrigin.xz + (vec2(bc) + 0.5) * uOrigin.w;
  // From 6 pixels across down to 2.5 a bar takes on its ring's mean height (see the WGSL copy).
  float bpx = uOrigin.w / max(max((uViewProj * vec4(c0.x, foot, c0.y, 1.0)).w, 0.0) * uPx.x, 1e-9);
  float lod = 1.0 - smoothstep(2.5, 6.0, bpx);
  if (lod > 0.0) hf = mix(hf, ringHeight(bc, hf), lod);
  float t = (uLook2.x > 0.0 && k > 1e-4) ? mix(uLook2.x, 1.0, hf) : hf;
  float h = hf * uShape.y * uLook2.w;
  // A pixel at the bar's distance: no bar thinner than the least width (see the WGSL copy).
  float cw = max((uViewProj * vec4(c0.x, foot + 0.5 * h, c0.y, 1.0)).w, 0.0);
  float least = 0.5 * cw * uPx.x * uPx.y;
  // The gap between bars closes as it gets under two pixels: a gap a pixel wide falls between the samples one frame
  // and on them the next, and over a field of small glowing bars that shimmers as the camera moves (2026-12-06).
  float gap = GAP * smoothstep(0.75, 2.0, uOrigin.w * GAP / max(cw * uPx.x, 1e-9));
  float alpha = textureLod(uLut, vec2(t, (uLook.z > 0.5 && hv.r < 0.0) ? 0.75 : 0.25), 0.0).a;
  vTeam = vec4(0.0);
  vNormal = vec4(0.0, 1.0, 0.0, 0.25);
  vFace = vec4(0.0);
  if (!(h > 0.0) || !(abs(hv.r) > 0.0) || alpha < 0.01) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    return;
  }
  float w = uOrigin.w;
  vec2 c = uShape.x > 0.5 ? uOrigin.xz + vec2(w * (float(bc.x) + 0.5 * float(bc.y & 1)), 0.8660254 * w * float(bc.y)) : uOrigin.xz + (vec2(bc) + 0.5) * w;
  vec3 local = vec3(0.0);
  vec3 n = vec3(0.0, 1.0, 0.0);
  vec2 face = vec2(0.5);
  float s = 1.0;
  int vid = gl_VertexID;
  if (uShape.x < 0.5) {
    int f = vid / 6;
    int q = vid % 6;
    float a = (q == 1 || q == 2 || q == 4) ? 1.0 : 0.0;
    float e = (q == 2 || q == 4 || q == 5) ? 1.0 : 0.0;
    float hw = max(0.5 * w * (1.0 - gap), least);
    float u = (a * 2.0 - 1.0) * hw;
    face = vec2(a, e);
    if (f == 0) local = vec3(u, 1.0, (e * 2.0 - 1.0) * hw);
    else if (f == 1) { local = vec3(hw, e, u); n = vec3(1.0, 0.0, 0.0); }
    else if (f == 2) { local = vec3(-hw, e, u); n = vec3(-1.0, 0.0, 0.0); }
    else if (f == 3) { local = vec3(u, e, hw); n = vec3(0.0, 0.0, 1.0); }
    else { local = vec3(u, e, -hw); n = vec3(0.0, 0.0, -1.0); }
    s = local.y;
  } else {
    // A hexagon: the top as six triangles from its middle, then six sides of two (see the WGSL copy).
    float rc = max(0.5 * w * (1.0 - gap), least) * 1.1547005;
    if (vid < 18) {
      int tri = vid / 3;
      int corner = vid % 3;
      if (corner == 0) {
        local = vec3(0.0, 1.0, 0.0);
        face = vec2(0.5, 0.5);
      } else {
        float a = (float(tri + corner - 1) * 60.0 + 30.0) * 0.017453293;
        local = vec3(cos(a) * rc, 1.0, sin(a) * rc);
        face = vec2(0.5, 1.0);
      }
    } else {
      int v = vid - 18;
      int f = v / 6;
      int q = v % 6;
      float a = (q == 1 || q == 2 || q == 4) ? 1.0 : 0.0;
      float e = (q == 2 || q == 4 || q == 5) ? 1.0 : 0.0;
      float ar = ((float(f) + a) * 60.0 + 30.0) * 0.017453293;
      local = vec3(cos(ar) * rc, e, sin(ar) * rc);
      float mid = (float(f) * 60.0 + 60.0) * 0.017453293;
      n = vec3(cos(mid), 0.0, sin(mid));
      face = vec2(a, e);
    }
    s = local.y;
  }  vec3 p = vec3(c.x + local.x, foot + local.y * h, c.y + local.z);
  gl_Position = uViewProj * vec4(p, 1.0);
  vTeam = vec4(rampColour(hv, 1.0), alpha);
  vNormal = vec4(n, (uLook.z > 0.5 && hv.r < 0.0) ? 0.75 : 0.25);
  vFace = vec4(face, s, t);
}
`;

/**
 * What glows, a quarter the size: each texel a tent over the 8 x 8 pixels round it (sixteen bilinear reads, each
 * two pixels in the tent's ratio). Neighbouring tents overlap by half, so a glowing pixel sliding across the picture
 * hands its light from one texel to the next a little at a time; a 4 x 4 mean dropped it into the next texel whole,
 * and the halo jumped by a texel as the camera moved (2026-12-06).
 */
export const BARS_HALO_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uGlowTex;
layout(location = 0) out vec4 outColor;
void main() {
  vec2 t = 1.0 / vec2(textureSize(uGlowTex, 0));
  // Pixels 0.5/1.5 out weigh 3.5:2.5, 2.5/3.5 out 1.5:0.5: one read between each pair, weighted by the pair's sum.
  vec4 o = vec4(-2.75, -0.9166667, 0.9166667, 2.75);
  vec4 w = vec4(0.125, 0.375, 0.375, 0.125);
  vec4 s = vec4(0.0);
  for (int j = 0; j < 4; j++) {
    for (int i = 0; i < 4; i++) s += w[i] * w[j] * texture(uGlowTex, vUv + vec2(o[i], o[j]) * t);
  }
  outColor = s;
}
`;

export const BARS_FS = `#version 300 es
precision highp float;
uniform vec4 uShape;
uniform vec4 uPx;
uniform vec4 uGlow;
uniform vec4 uLook2;
uniform highp sampler2D uDepth;
uniform sampler2D uLut;
in vec4 vTeam;
in vec4 vNormal;
in vec4 vFace;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outGlow;
void main() {
  float sd = texelFetch(uDepth, ivec2(gl_FragCoord.xy), 0).r;
  bool behind = uPx.z > 0.5 ? gl_FragCoord.z < sd * (1.0 - 1e-5) : gl_FragCoord.z > sd + 2e-6;
  vec3 n = normalize(vNormal.xyz);
  vec3 l = normalize(vec3(-0.35, 0.85, 0.4));
  float lit = 0.58 + 0.42 * max(dot(n, l), 0.0);
  // Up the scale from its cold end at the foot to the bar's own value at the tip; the top of the scale glows.
  float tc = clamp(vFace.w * vFace.z, 0.0, 1.0);
  vec3 base = textureLod(uLut, vec2(tc, vNormal.w), 0.0).rgb;
  if (uLook2.y > 0.5) base = vTeam.rgb * (0.45 + 0.55 * tc);
  float g = uGlow.y * smoothstep(uGlow.x, max(uGlow.x + 1e-3, 1.0), tc);
  vec3 rgb = base * lit;
  {
    vec2 fw = fwidth(vFace.xy);
    vec2 d = min(vFace.xy, vec2(1.0) - vFace.xy) / max(fw, vec2(1e-6));
    float line = 1.0 - smoothstep(0.5, 1.5, min(d.x, d.y));
    // Faded out from faces of 12 pixels down to 5, never cut at once: a cut flickers on faces the camera brings to it.
    float far = 1.0 - smoothstep(0.08, 0.2, max(fw.x, fw.y));
    rgb *= 1.0 - 0.3 * line * far;
  }
  // The glow after the lines: what lights itself has no dark rim, so a glowing top reads as one even light.
  rgb += base * 0.6 * g;
  if (behind) discard;
  outColor = vec4(rgb * vTeam.a, vTeam.a);
  outGlow = vec4(base * g * vTeam.a, 0.0);
}
`;

interface Prog {
  prog: WebGLProgram;
  u: UniformCache;
}

/** The depth targets' format (the scene's), so its depth can be blitted in. */
export interface DepthFormat {
  internalFormat: number;
  format: number;
  type: number;
}

export class GlBars {
  private foldFbo: WebGLFramebuffer | null = null;
  /** The field a column at a time (`BARS_COLUMN_FS`), at the field's size. */
  private colTop: WebGLTexture | null = null;
  private colAt: WebGLTexture | null = null;
  private colFbo: WebGLFramebuffer | null = null;
  private colW = 0;
  private colH = 0;
  private barTex: WebGLTexture | null = null;
  private atTex: WebGLTexture | null = null;
  /** The bars' meter values (and heights) alone, for reading back (`readHeatField`). */
  meterFbo: WebGLFramebuffer | null = null;
  meterW = 0;
  meterH = 0;
  /** The resolved colour (laid over the picture), its framebuffer, and the multisampled one drawn into. */
  private colour: WebGLTexture | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private msColour: WebGLRenderbuffer | null = null;
  private msDepth: WebGLRenderbuffer | null = null;
  private msFbo: WebGLFramebuffer | null = null;
  /** What glows (multisampled, resolved), and its quarter-size copy the blit blurs into a halo. */
  private msGlow: WebGLRenderbuffer | null = null;
  private glowTex: WebGLTexture | null = null;
  private glowFbo: WebGLFramebuffer | null = null;
  private haloTex: WebGLTexture | null = null;
  private haloFbo: WebGLFramebuffer | null = null;
  /** The halo for the blit: its texture, size and strength; null with no glow asked. */
  halo: { tex: WebGLTexture; w: number; h: number; strength: number } | null = null;
  private w = 0;
  private h = 0;
  private key = '';
  private readonly edges = new Float32Array(EDGE_VEC4S * 4);
  layout: BarLayout | null = null;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly vao: WebGLVertexArrayObject,
    private readonly reverseZ: boolean,
    private readonly depthFormat: DepthFormat,
  ) {}

  /** The bars' colour target, laid over the picture by the cloud's blit. */
  get colourTex(): WebGLTexture | null {
    return this.colour;
  }

  private tex(w: number, h: number, format: number, filter: number): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  private ensureColumns(w: number, h: number): boolean {
    if (this.colFbo && this.colW === w && this.colH === h) return true;
    const gl = this.gl;
    this.freeColumns();
    this.colTop = this.tex(w, h, gl.RGBA32F, gl.NEAREST);
    this.colAt = this.tex(w, h, gl.RG32F, gl.NEAREST);
    this.colFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.colFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.colTop, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, this.colAt, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) {
      this.freeColumns();
      return false;
    }
    this.colW = w;
    this.colH = h;
    return true;
  }

  private freeColumns(): void {
    const gl = this.gl;
    if (this.colTop) gl.deleteTexture(this.colTop);
    if (this.colAt) gl.deleteTexture(this.colAt);
    if (this.colFbo) gl.deleteFramebuffer(this.colFbo);
    this.colTop = this.colAt = null;
    this.colFbo = null;
    this.colW = this.colH = 0;
  }

  private ensureFold(lay: BarLayout): boolean {
    if (this.foldFbo && this.meterW === lay.nx && this.meterH === lay.nz) return true;
    const gl = this.gl;
    this.freeFold();
    this.barTex = this.tex(lay.nx, lay.nz, gl.RGBA32F, gl.NEAREST);
    this.atTex = this.tex(lay.nx, lay.nz, gl.RG32F, gl.NEAREST);
    this.foldFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.foldFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.barTex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, this.atTex, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    this.meterFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.meterFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.atTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) {
      this.freeFold();
      return false;
    }
    this.meterW = lay.nx;
    this.meterH = lay.nz;
    this.key = '';
    return true;
  }

  /** Samples a pixel: up to four, as many as both the colour and the depth formats take here. */
  private samples(): number {
    const gl = this.gl;
    const most = (format: number) => {
      const s = gl.getInternalformatParameter(gl.RENDERBUFFER, format, gl.SAMPLES) as Int32Array | null;
      return s && s.length ? Math.max(...s) : 0;
    };
    return Math.max(0, Math.min(4, most(gl.RGBA8), most(this.depthFormat.internalFormat)));
  }

  private ensureTarget(w: number, h: number): boolean {
    if (this.fbo && this.w === w && this.h === h) return true;
    const gl = this.gl;
    this.freeTarget();
    // 8 bits a channel: float targets are not multisampled everywhere, and the bars' colours are the ramp's.
    this.colour = this.tex(w, h, gl.RGBA8, gl.LINEAR);
    this.fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.colour, 0);
    let ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    const n = this.samples();
    this.msColour = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.msColour);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, gl.RGBA8, w, h);
    this.msGlow = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.msGlow);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, gl.RGBA8, w, h);
    this.msDepth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.msDepth);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, this.depthFormat.internalFormat, w, h);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    this.msFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.msFbo);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, this.msColour);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.RENDERBUFFER, this.msGlow);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.msDepth);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    ok = ok && gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    const one = (tex: WebGLTexture) => {
      const f = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      ok = ok && gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      return f;
    };
    this.glowTex = this.tex(w, h, gl.RGBA8, gl.LINEAR);
    this.glowFbo = one(this.glowTex);
    this.haloTex = this.tex(Math.max(1, Math.ceil(w / HALO_SCALE)), Math.max(1, Math.ceil(h / HALO_SCALE)), gl.RGBA8, gl.LINEAR);
    this.haloFbo = one(this.haloTex);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) {
      this.freeTarget();
      return false;
    }
    this.w = w;
    this.h = h;
    return true;
  }
  /** This frame's bars into their target: folded again from the field shown when it is new, then drawn. */
  render(
    params: FrameParams,
    d: WorldHeatDraw,
    field: { tex: WebGLTexture; grid: WorldGrid; tx: number; id: number },
    sceneDepth: WebGLTexture,
    lut: WebGLTexture,
    width: number,
    height: number,
    column: Prog,
    fold: Prog,
    draw: Prog,
    haloProg: Prog,
  ): boolean {
    const gl = this.gl;
    const g = field.grid;
    const lay = barLayout(g, d.radius, BARS_MAX_GL, (d.bars?.style ?? 'hexagons') === 'hexagons');
    this.layout = lay;
    if (!this.ensureFold(lay) || !this.ensureTarget(width, height)) return false;
    const ground = d.bars?.ground ?? null;
    const key = [field.id, lay.k, lay.nx, lay.nz, lay.hex ? 'h' : 's', ground ?? '', d.radius].join('|');
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    gl.bindVertexArray(this.vao);
    if (key !== this.key) {
      this.key = key;
      if (!this.ensureColumns(g.nx, g.nz)) return false;
      gl.disable(gl.DEPTH_TEST);
      // The columns: each field cell's hottest layer and where its heat stands.
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.colFbo);
      gl.viewport(0, 0, g.nx, g.nz);
      gl.useProgram(column.prog);
      const c = column.u;
      const cd = c.loc('uDims');
      if (cd) gl.uniform4i(cd, g.nx, g.ny, g.nz, field.tx);
      const thick = g.ny > 0 ? (g.yEdges[g.ny] - g.yEdges[0]) / g.ny : 1;
      c.f4('uYs', 0, d.radius * 0.5, thick, g.uniformY ? 1 : 0);
      this.edges.fill(0);
      if (!g.uniformY) for (let i = 0; i <= g.ny && i < this.edges.length; i++) this.edges[i] = g.yEdges[i] - g.yEdges[0];
      const e = c.loc('uEdges[0]') ?? c.loc('uEdges');
      if (e) gl.uniform4fv(e, this.edges);
      c.i1('uField', 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, field.tex);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      // The bars, from the columns.
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.foldFbo);
      gl.viewport(0, 0, lay.nx, lay.nz);
      gl.useProgram(fold.prog);
      const u = fold.u;
      const dims = u.loc('uDims');
      if (dims) gl.uniform4i(dims, g.nx, g.ny, g.nz, field.tx);
      const bars = u.loc('uBars');
      if (bars) gl.uniform4i(bars, lay.nx, lay.nz, lay.k, ground !== null ? 1 : 0);
      const hexLoc = u.loc('uHex');
      if (hexLoc) gl.uniform1i(hexLoc, lay.hex ? 1 : 0);
      u.f4('uYs', ground !== null ? ground - g.yEdges[0] : 0, 0, 0, 0);
      u.i1('uTop', 0);
      u.i1('uColAt', 1);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.colTop);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.colAt);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } // Several samples a pixel, the level's depth read a pixel at a time (the fragment shader cuts what it hides).
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.msFbo);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(this.reverseZ ? 0 : 1);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.depthFunc(this.reverseZ ? gl.GEQUAL : gl.LEQUAL);
    gl.disable(gl.CULL_FACE);
    gl.useProgram(draw.prog);
    const u = draw.u;
    const o = params.origin;
    u.mat4('uViewProj', params.viewProjRel);
    u.f4('uOrigin', g.minX - o[0], g.yEdges[0] - o[1], g.minZ - o[2], lay.width);
    const h = params.heat;
    u.f4('uLook', 1 / Math.max(1e-9, params.heatGain), h.saturation, params.mode === 'heat-difference' || h.signed ? 1 : 0, h.response);
    u.f4('uLook2', h.floor, h.teamColors ? 1 : 0, h.teamBoost, d.sprites ? Math.max(0, Math.min(1, d.fade ?? 1)) : 1);
    const style = d.bars?.style ?? 'hexagons';
    u.f4('uShape', style === 'hexagons' ? 1 : 0, barTallest(g, d.bars?.height ?? 1, d.bars?.span ?? 0), 0, lay.nx);
    u.i1('uBars', 0);
    u.i1('uAt', 1);
    u.i1('uLut', 2);
    u.i1('uDepth', 3);
    const pv = params.proj[5] || 1;
    u.f4('uPx', 2 / Math.max(1e-9, Math.max(1, height) * Math.abs(pv)), BAR_LEAST_PX, this.reverseZ ? 1 : 0, 0);
    const strength = Math.max(0, d.bars?.glow ?? 1);
    u.f4('uGlow', Math.max(0, Math.min(1, d.bars?.glowFrom ?? 0.9)), strength, d.bars?.log ? 1 : 0, d.bars?.log ? barLogRange(h.saturation, d.bars.oneRow ?? 0) : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.barTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.atTex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, lut);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, sceneDepth);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, barVerts(style), lay.nx * lay.nz);
    gl.bindVertexArray(null);
    // The samples into the colour laid over the picture, and into what glows.
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.msFbo);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.fbo);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.readBuffer(gl.COLOR_ATTACHMENT1);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.glowFbo);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    // What glows, a quarter the size: the blit blurs it into the halo.
    const hw = Math.max(1, Math.ceil(width / HALO_SCALE));
    const hh = Math.max(1, Math.ceil(height / HALO_SCALE));
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.haloFbo);
    gl.viewport(0, 0, hw, hh);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(haloProg.prog);
    haloProg.u.i1('uGlowTex', 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.glowTex);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    this.halo = strength > 0 ? { tex: this.haloTex!, w: hw, h: hh, strength } : null;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE0);
    return true;
  }

  private freeFold(): void {
    const gl = this.gl;
    if (this.barTex) gl.deleteTexture(this.barTex);
    if (this.atTex) gl.deleteTexture(this.atTex);
    if (this.foldFbo) gl.deleteFramebuffer(this.foldFbo);
    if (this.meterFbo) gl.deleteFramebuffer(this.meterFbo);
    this.barTex = this.atTex = null;
    this.foldFbo = this.meterFbo = null;
    this.meterW = this.meterH = 0;
    this.key = '';
  }

  private freeTarget(): void {
    const gl = this.gl;
    if (this.colour) gl.deleteTexture(this.colour);
    if (this.fbo) gl.deleteFramebuffer(this.fbo);
    if (this.msColour) gl.deleteRenderbuffer(this.msColour);
    if (this.msDepth) gl.deleteRenderbuffer(this.msDepth);
    if (this.msFbo) gl.deleteFramebuffer(this.msFbo);
    if (this.msGlow) gl.deleteRenderbuffer(this.msGlow);
    if (this.glowTex) gl.deleteTexture(this.glowTex);
    if (this.glowFbo) gl.deleteFramebuffer(this.glowFbo);
    if (this.haloTex) gl.deleteTexture(this.haloTex);
    if (this.haloFbo) gl.deleteFramebuffer(this.haloFbo);
    this.msGlow = null;
    this.glowTex = this.haloTex = null;
    this.glowFbo = this.haloFbo = null;
    this.halo = null;
    this.colour = null;
    this.fbo = this.msFbo = null;
    this.msColour = this.msDepth = null;
    this.w = this.h = 0;
  }

  /** A new field must be folded again (the one listed is gone). */
  forget(): void {
    this.key = '';
  }

  dispose(): void {
    this.freeColumns();
    this.freeFold();
    this.freeTarget();
  }
}
