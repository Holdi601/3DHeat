/**
 * Heat tiles into the heat target, WebGL2 (the WebGPU pass's twin,
 * `webgpu/heatTilesPass.ts`): a quad per tile, counts as density, added
 * one/one into the bound heat framebuffer; tiles in an R32F texture array,
 * at most UPLOADS_PER_FRAME new layers a frame. With the draw's `kernel`
 * the cells are drawn as the rows' sprites, and team colours come from a
 * second RGBA16F array, as the WebGPU pass describes; tiles with heights are
 * a grid of quads lifted to them, from an R32F array beside each bank's.
 */

import { CUT_GLSL, NO_CUT } from '../../cut/draw';
import { TEAM_LIGHTNESS } from '../colors';
import { holeTexels, KERNEL_MIN_CELLS, type HeatTileDraw } from '../heatTiles/source';
import { HEIGHT, TILE } from '../heatTiles/tileFormat';
import { KERNEL_STRETCH, KERNEL_TAPS } from '../webgpu/heatTilesPass';
import { CURVE_LUT_SIZE } from '../../state/curve';

const LAYERS = 192;
/** Half-float RGBA layers, made the first time team colours draw. */
const LAYERS_RGBA = 160;
const UPLOADS_PER_FRAME = 6;
// The camera's forward and how far a camera-facing sprite reaches along the ground over its radius (as the WebGPU pass).
const VIEW_GLSL = `
vec3 forward() { return normalize(vec3(uViewProj[0][2], uViewProj[1][2], uViewProj[2][2])); }
vec2 stretch() {
  vec3 d = forward();
  float dy2 = max(d.y * d.y, ${1 / (KERNEL_STRETCH * KERNEL_STRETCH)});
  return min(sqrt(vec2(1.0 + d.x * d.x / dy2, 1.0 + d.z * d.z / dy2)), vec2(${KERNEL_STRETCH}.0));
}`;

const VS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
uniform mat4 uViewProj;
uniform vec3 uOrigin;
uniform float uGround;
uniform vec4 uRect;
uniform vec4 uUv;
uniform float uReach;
// (has heights, the vertical scale, quads each way): heights times the scale, else flat at uGround.
uniform vec3 uLift;
uniform int uLayer;
uniform sampler2DArray uHeights;
out vec2 vUv;
out float vDepth;
out vec3 vWorld;
out vec3 vNear;
${VIEW_GLSL}
float heightAt(vec2 uv) {
  vec2 p = clamp(uv, 0.0, 1.0) * ${HEIGHT}.0 - 0.5;
  vec2 b = floor(p);
  vec2 f = p - b;
  ivec2 q = ivec2(b);
  ivec2 h = ivec2(${HEIGHT - 1});
  float a00 = texelFetch(uHeights, ivec3(clamp(q, ivec2(0), h), uLayer), 0).r;
  float a10 = texelFetch(uHeights, ivec3(clamp(q + ivec2(1, 0), ivec2(0), h), uLayer), 0).r;
  float a01 = texelFetch(uHeights, ivec3(clamp(q + ivec2(0, 1), ivec2(0), h), uLayer), 0).r;
  float a11 = texelFetch(uHeights, ivec3(clamp(q + ivec2(1, 1), ivec2(0), h), uLayer), 0).r;
  return mix(mix(a00, a10, f.x), mix(a01, a11, f.x), f.y);
}
void main() {
  int corner = gl_VertexID % 6;
  int quad = gl_VertexID / 6;
  int g = max(int(uLift.z), 1);
  vec2 c = (vec2(float(quad % g), float(quad / g)) + vec2(float(corner == 1 || corner == 4 || corner == 5), float(corner == 2 || corner == 3 || corner == 5))) / float(g);
  // The quad grown by the sprite's reach (further along the view); the texture coordinates run on past the tile's edge.
  vec2 reach = uReach * stretch();
  vec2 w = mix(uRect.xy - reach, uRect.zw + reach, c);
  vec2 n = mix((uRect.xy - uOrigin.xz) - reach, (uRect.zw - uOrigin.xz) + reach, c);
  vec2 f = (w - uRect.xy) / max(uRect.zw - uRect.xy, vec2(1e-20));
  vUv = mix(uUv.xy, uUv.zw, f);
  float y = uLift.x > 0.5 ? heightAt(vUv) * uLift.y : uGround;
  vNear = vec3(n.x, y - uOrigin.y, n.y);
  gl_Position = uViewProj * vec4(vNear, 1.0);
  vDepth = gl_Position.w;
  vWorld = vec3(w.x, y, w.y);
}`;

const FS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
uniform sampler2DArray uTiles;
uniform int uLayer;
uniform float uK;
uniform vec4 uUv;
uniform float uCell;
uniform float uKernelOn, uPersp, uRadius, uMinPx, uMaxPx, uPpu, uCentre, uEdge, uFalloff, uSmooth, uKeepMass, uNeutralL;
uniform int uFour;
// The ramp's curve as the rows' splat reads it (centre at 0, rim at the end), linear between entries.
uniform float uUseCurve;
uniform sampler2D uCurve;
// The cells (texel units, min / max) where rows draw instead, weighing uHoleW.
uniform vec4 uHole;
uniform float uHoleW;
in vec2 vUv;
in float vDepth;
in vec3 vWorld;
in vec3 vNear;
uniform mat4 uViewProj;
uniform vec4 uRect;
uniform vec3 uLift;
uniform sampler2DArray uHeights;
${VIEW_GLSL}
${CUT_GLSL}
// What is left of the heat at a place of a tile. Tiles without heights lie flat, wherever their rows were: never cut by height.
float cutLeft() {
  float y = uLift.x > 0.5 ? vWorld.y : clamp(0.0, uCutLo.y, uCutHi.y);
  return cutAway(vec3(vWorld.x, y, vWorld.z)) ? uCutLo.w : 1.0;
}
// The heights' slope at a tile's texture coordinates: their change per texel along u and v (as the WebGPU pass).
vec2 slopeAt(vec2 uv) {
  vec2 p = clamp(uv, 0.0, 1.0) * ${HEIGHT}.0 - 0.5;
  vec2 b = floor(p);
  vec2 f = p - b;
  ivec2 q = ivec2(b);
  ivec2 h = ivec2(${HEIGHT - 1});
  float a00 = texelFetch(uHeights, ivec3(clamp(q, ivec2(0), h), uLayer), 0).r;
  float a10 = texelFetch(uHeights, ivec3(clamp(q + ivec2(1, 0), ivec2(0), h), uLayer), 0).r;
  float a01 = texelFetch(uHeights, ivec3(clamp(q + ivec2(0, 1), ivec2(0), h), uLayer), 0).r;
  float a11 = texelFetch(uHeights, ivec3(clamp(q + ivec2(1, 1), ivec2(0), h), uLayer), 0).r;
  return vec2(mix(a10 - a00, a11 - a01, f.y), mix(a01 - a00, a11 - a10, f.x)) / ${TILE / HEIGHT}.0;
}
// Drawn as density (no kernel), as the WebGPU pass: times the ground a pixel covers over the camera-facing area it covers.
float slant() {
  vec3 dx = dFdx(vNear);
  vec3 dy = dFdy(vNear);
  vec3 d = forward();
  vec3 sx = dx - dot(dx, d) * d;
  vec3 sy = dy - dot(dy, d) * d;
  float facing = length(cross(sx, sy));
  float ground = abs(dx.x * dy.z - dx.z * dy.x);
  return facing > 0.0 ? clamp(ground / facing, 0.1, 10.0) : 1.0;
}
out vec4 outColor;
vec4 cell(ivec2 p) {
  vec4 v = texelFetch(uTiles, ivec3(clamp(p, ivec2(0), ivec2(${TILE - 1})), uLayer), 0);
  vec2 c = vec2(p) + 0.5;
  float w = all(greaterThanEqual(c, uHole.xy)) && all(lessThan(c, uHole.zw)) ? uHoleW : 1.0;
  return uFour == 1 ? v * w : vec4(v.r * w, 0.0, 0.0, 0.0);
}
// Heat alone: neutral in a team colour target (uNeutralL is 0 for a one-channel one).
vec4 shade(vec4 v) { return uFour == 1 ? v : vec4(v.r, 0.0, 0.0, v.r * uNeutralL); }
float ramp(float d) {
  float t;
  if (uUseCurve > 0.5) {
    float f = clamp(d, 0.0, 1.0) * ${CURVE_LUT_SIZE - 1}.0;
    int i = int(floor(f));
    t = mix(texelFetch(uCurve, ivec2(i, 0), 0).r, texelFetch(uCurve, ivec2(min(i + 1, ${CURVE_LUT_SIZE - 1}), 0), 0).r, f - floor(f));
  } else {
    t = pow(1.0 - d, uFalloff);
    if (uSmooth > 0.5) t = smoothstep(0.0, 1.0, t);
  }
  return mix(uEdge, uCentre, t);
}
void main() {
  vec2 p = vUv * ${TILE}.0;
  float tilt = slant();
  float left = cutLeft();
  if (left <= 0.0) discard;
  if (uKernelOn < 0.5) {
    vec2 pb = p - 0.5;
    vec2 b = floor(pb);
    vec2 f = pb - b;
    ivec2 q = ivec2(b);
    vec4 v = mix(mix(cell(q), cell(q + ivec2(1, 0)), f.x), mix(cell(q + ivec2(0, 1)), cell(q + ivec2(1, 1)), f.x), f.y);
    outColor = shade(v * uK * tilt * left);
    return;
  }
  float w = uPersp > 0.5 ? max(vDepth, 1e-6) : 1.0;
  float px = uRadius * uPpu / w;
  px = max(uMinPx, uMaxPx > 0.0 ? min(px, uMaxPx) : px);
  float rW = px * w / max(uPpu, 1e-20);
  float rEff = max(rW, ${KERNEL_MIN_CELLS} * uCell);
  float kept = (uKeepMass > 0.5 ? uRadius : rW) / rEff;
  // A cell's distance across the view: its offset (on the ground, and up the heights' slope where the tiles
  // lie on them) less the part along the view (seen from above, none).
  vec2 wpt = (uRect.zw - uRect.xy) / ((uUv.zw - uUv.xy) * ${TILE}.0);
  vec3 fw = forward();
  vec2 rise = uLift.x > 0.5 ? slopeAt(vUv) * uLift.y / wpt : vec2(0.0);
  ivec2 n = min(ivec2(ceil(rEff * stretch() / max(abs(wpt), vec2(1e-20)))), ivec2(${KERNEL_TAPS}));
  ivec2 lo = ivec2(round(min(uUv.xy, uUv.zw) * ${TILE}.0));
  ivec2 hi = ivec2(round(max(uUv.xy, uUv.zw) * ${TILE}.0));
  ivec2 base = ivec2(floor(p));
  vec4 acc = vec4(0.0);
  for (int dy = -n.y; dy <= n.y; dy++) {
    for (int dx = -n.x; dx <= n.x; dx++) {
      ivec2 q = base + ivec2(dx, dy);
      if (q.x < lo.x || q.y < lo.y || q.x >= hi.x || q.y >= hi.y) continue;
      vec2 g = (vec2(q) + 0.5 - p) * wpt;
      vec3 o3 = vec3(g.x, dot(rise, g), g.y);
      float ga = dot(o3, fw);
      float d = sqrt(max(dot(o3, o3) - ga * ga, 0.0)) / rEff;
      if (d >= 1.0) continue;
      float r = ramp(d);
      vec4 v = cell(q);
      // The rate map's sums (uNeutralL < 0): R and P by the kernel, S by its square (render/rateMap.ts).
      acc += uNeutralL < 0.0 ? vec4(v.r * r, v.g * r, v.b * r * r, 0.0) : v * r;
    }
  }
  float kk = uK * kept * kept * left;
  // S = sum of v^2 / w per row: v = ramp * scale * kept^2, w = scale (uK = amp * scale).
  outColor = uFour == 1 && uNeutralL < 0.0 ? vec4(acc.r * kk, acc.g * kk, acc.b * kk * kept * kept, 0.0) : shade(acc * kk);
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`heat tiles shader: ${gl.getShaderInfoLog(s)}`);
  return s;
}

/** One texture array of tile layers: heat (R32F) or team colours (RGBA16F), and each layer's heights (R32F). */
interface Bank {
  tex: WebGLTexture;
  heights: WebGLTexture;
  four: boolean;
  layerOf: Map<string, { layer: number; used: number; data: ArrayBufferView }>;
  free: number[];
}

export class GlHeatTiles {
  private readonly prog: WebGLProgram;
  private readonly heat: Bank;
  private rgba: Bank | null = null;
  private readonly vao: WebGLVertexArrayObject;
  private readonly loc: Record<string, WebGLUniformLocation | null>;
  private frame = 0;

  constructor(private readonly gl: WebGL2RenderingContext) {
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`heat tiles program: ${gl.getProgramInfoLog(p)}`);
    this.prog = p;
    this.loc = Object.fromEntries(['uViewProj', 'uOrigin', 'uGround', 'uRect', 'uUv', 'uTiles', 'uLayer', 'uK', 'uReach', 'uCell', 'uKernelOn', 'uPersp', 'uRadius', 'uMinPx', 'uMaxPx', 'uPpu', 'uCentre', 'uEdge', 'uFalloff', 'uSmooth', 'uKeepMass', 'uNeutralL', 'uFour', 'uUseCurve', 'uCurve', 'uHole', 'uHoleW', 'uLift', 'uHeights', 'uCutLo', 'uCutHi', 'uCutSlab'].map((n) => [n, gl.getUniformLocation(p, n)]));
    this.heat = this.bank(false, LAYERS);
    this.vao = gl.createVertexArray()!;
    this.curve = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.curve);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, CURVE_LUT_SIZE, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  private readonly curve: WebGLTexture;
  private curveKey = '';

  private bank(four: boolean, layers: number): Bank {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, four ? gl.RGBA16F : gl.R32F, TILE, TILE, layers);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const heights = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, heights);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R32F, HEIGHT, HEIGHT, layers);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    const free: number[] = [];
    for (let i = layers - 1; i >= 0; i--) free.push(i);
    return { tex, heights, four, layerOf: new Map(), free };
  }

  private layerFor(b: Bank, key: string, data: ArrayBufferView, budget: { left: number; stale?: boolean }, height: Float32Array | null = null): number | null {
    const gl = this.gl;
    const hit = b.layerOf.get(key);
    if (hit && hit.data === data) {
      hit.used = this.frame;
      return hit.layer;
    }
    if (budget.left <= 0) {
      // Over this frame's uploads: a tile drawn before (another pyramid's, other weights) keeps its old texels a frame more, never a hole.
      if (!hit) return null;
      hit.used = this.frame;
      budget.stale = true;
      return hit.layer;
    }
    let layer: number;
    if (hit) layer = hit.layer;
    else if (b.free.length > 0) layer = b.free.pop()!;
    else {
      let oldK = '';
      let old = Infinity;
      for (const [k, v] of b.layerOf) if (v.used < old && v.used < this.frame) [oldK, old] = [k, v.used];
      if (!oldK) return null;
      layer = b.layerOf.get(oldK)!.layer;
      b.layerOf.delete(oldK);
    }
    budget.left--;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, b.tex);
    if (b.four) gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, TILE, TILE, 1, gl.RGBA, gl.HALF_FLOAT, data);
    else gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, TILE, TILE, 1, gl.RED, gl.FLOAT, data);
    if (height) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, b.heights);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, HEIGHT, HEIGHT, 1, gl.RED, gl.FLOAT, height);
    }
    b.layerOf.set(key, { layer, used: this.frame, data });
    return layer;
  }

  /** Draws into the bound framebuffer (viewport set; `fourTarget` when it holds team colours); leaves blending off. */
  draw(d: HeatTileDraw & { uploadsPending?: boolean }, viewProjRel: Float32Array, origin: ArrayLike<number>, fourTarget: boolean, cut: Float32Array | null = null): void {
    const gl = this.gl;
    this.frame++;
    d.uploadsPending = false;
    if (d.tiles.length === 0 || d.scale === 0) return;
    const budget: { left: number; stale?: boolean } = { left: UPLOADS_PER_FRAME };
    const four = d.components === 4;
    const bank = four ? (this.rgba ??= this.bank(true, LAYERS_RGBA)) : this.heat;
    gl.useProgram(this.prog);
    gl.uniform1i(this.loc.uFour, four ? 1 : 0);
    // Negative: the rate map's sums (see the shader).
    gl.uniform1f(this.loc.uNeutralL, d.rate ? -1 : fourTarget ? TEAM_LIGHTNESS : 0);
    gl.bindVertexArray(this.vao);
    gl.uniformMatrix4fv(this.loc.uViewProj, false, viewProjRel);
    gl.uniform3f(this.loc.uOrigin, origin[0], origin[1], origin[2]);
    gl.uniform1f(this.loc.uGround, d.ground);
    const c = cut ?? NO_CUT;
    gl.uniform4f(this.loc.uCutLo, c[0], c[1], c[2], c[3]);
    gl.uniform4f(this.loc.uCutHi, c[4], c[5], c[6], c[7]);
    gl.uniform4f(this.loc.uCutSlab, c[8], c[9], c[10], c[11]);
    const k = d.kernel;
    gl.uniform1f(this.loc.uKernelOn, k ? 1 : 0);
    if (k) {
      gl.uniform1f(this.loc.uPersp, k.perspective ? 1 : 0);
      gl.uniform1f(this.loc.uRadius, k.radius);
      gl.uniform1f(this.loc.uMinPx, k.minPx);
      gl.uniform1f(this.loc.uMaxPx, k.maxPx);
      gl.uniform1f(this.loc.uPpu, k.pxPerUnit);
      gl.uniform1f(this.loc.uCentre, k.centre);
      gl.uniform1f(this.loc.uEdge, k.edge);
      gl.uniform1f(this.loc.uFalloff, Math.max(0.01, k.falloff));
      gl.uniform1f(this.loc.uSmooth, k.smoothRamp ? 1 : 0);
      gl.uniform1f(this.loc.uKeepMass, k.keepMass ? 1 : 0);
    }
    const curve = !!k?.curve && k.curve.length === CURVE_LUT_SIZE;
    gl.uniform1f(this.loc.uUseCurve, curve ? 1 : 0);
    gl.activeTexture(gl.TEXTURE1);
    // Put back after: the renderer's own passes may count on what unit 1 holds (a state query, no GPU wait).
    const unit1 = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
    gl.bindTexture(gl.TEXTURE_2D, this.curve);
    if (curve && k!.curveKey !== this.curveKey) {
      this.curveKey = k!.curveKey ?? '';
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, CURVE_LUT_SIZE, 1, gl.RED, gl.FLOAT, k!.curve!);
    }
    gl.uniform1i(this.loc.uCurve, 1);
    gl.uniform1f(this.loc.uHoleW, d.hole ? d.holeWeight : 1);
    // The heights on unit 2 (put back after, as unit 1).
    gl.activeTexture(gl.TEXTURE2);
    const unit2 = gl.getParameter(gl.TEXTURE_BINDING_2D_ARRAY) as WebGLTexture | null;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, bank.heights);
    gl.uniform1i(this.loc.uHeights, 2);
    const grid = d.sv !== 0 && d.tiles.some((t) => t.height) ? HEIGHT : 1;
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.loc.uTiles, 0);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    for (const t of d.tiles) {
      const texels = four ? t.rgba : t.counts;
      if (!texels) continue;
      const layer = this.layerFor(bank, t.key, texels, budget, t.height);
      if (layer === null) {
        d.uploadsPending = true;
        continue;
      }
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, bank.tex);
      gl.uniform4fv(this.loc.uRect, t.rect);
      gl.uniform4fv(this.loc.uUv, t.uv);
      gl.uniform1i(this.loc.uLayer, layer);
      // With the kernel a cell's count is its rows' heat; without, density. Team colour layers are scaled to 1.
      gl.uniform1f(this.loc.uK, (k ? 1 : t.perCount) * (four ? t.amp : 1) * d.scale);
      gl.uniform1f(this.loc.uCell, t.cell);
      gl.uniform1f(this.loc.uReach, k ? t.reach : 0);
      gl.uniform4fv(this.loc.uHole, holeTexels(t, d.hole));
      gl.uniform3f(this.loc.uLift, t.height && d.sv !== 0 ? 1 : 0, d.sv, grid);
      gl.drawArrays(gl.TRIANGLES, 0, 6 * grid * grid);
    }
    if (budget.stale) d.uploadsPending = true;
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, unit1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, unit2);
    gl.activeTexture(gl.TEXTURE0);
  }

  dispose(): void {
    this.gl.deleteTexture(this.heat.tex);
    this.gl.deleteTexture(this.heat.heights);
    if (this.rgba) {
      this.gl.deleteTexture(this.rgba.tex);
      this.gl.deleteTexture(this.rgba.heights);
    }
    this.gl.deleteProgram(this.prog);
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteTexture(this.curve);
  }
}
