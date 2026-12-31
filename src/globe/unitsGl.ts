/**
 * Draws the trails (`trails.ts`) and the dots of a loaded recording on the
 * globe: a trail as a ribbon a few pixels wide at the height it was flown,
 * hidden by hills and by the earth, fading towards its end; the time shown is
 * cut in the shader, so playing on uploads nothing.
 */

import type { CameraFrame } from './camera';
import { DOT_STRIDE } from './earthUnits';
import { DEPTH_GLSL, EYE_GLSL, program, setFrame, type Gl, type Program } from './glCommon';
import { ON_GROUND, PIECE_BEGINS, TRAIL_STRIDE } from './trails';

const VS = `#version 300 es
precision highp float;
precision highp int;
layout(location=0) in vec2 aCorner;
layout(location=1) in vec3 aHi;
layout(location=2) in vec3 aLo;
layout(location=3) in vec2 aMore;
layout(location=4) in vec3 bHi;
layout(location=5) in vec3 bLo;
layout(location=6) in vec2 bMore;
layout(location=7) in uint bWord;
${EYE_GLSL}
uniform vec2 uView;
uniform vec2 uSpan;
uniform float uWide;
uniform float uNear;
out vec4 vColour;
out float vW;
out float vSide;
void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vColour = vec4(0.0); vW = 1.0; vSide = 0.0;
  // A new piece begins at its second point, or it is not of the time shown.
  if ((bWord & ${PIECE_BEGINS}u) != 0u || bMore.x > uSpan.y || bMore.x < uSpan.x) return;
  vec3 a = uRot * (fromEye(aHi, aLo) + upAt(aHi) * aMore.y);
  vec3 b = uRot * (fromEye(bHi, bLo) + upAt(bHi) * bMore.y);
  float ta = aMore.x;
  // The part before the time shown, and the part behind the eye, are cut off.
  if (ta < uSpan.x) { float k = (uSpan.x - ta) / max(bMore.x - ta, 1e-6); a = mix(a, b, k); ta = uSpan.x; }
  float tb = bMore.x;
  if (-a.z < uNear && -b.z < uNear) return;
  if (-a.z < uNear) { float k = (-uNear - a.z) / (b.z - a.z); a = mix(a, b, k); ta = mix(ta, tb, k); }
  if (-b.z < uNear) { float k = (-uNear - b.z) / (a.z - b.z); b = mix(b, a, k); tb = mix(tb, ta, k); }
  vec4 ca = uProj * vec4(a, 1.0);
  vec4 cb = uProj * vec4(b, 1.0);
  vec2 d = (cb.xy / cb.w - ca.xy / ca.w) * uView;
  float l = length(d);
  d = l > 1e-4 ? d / l : vec2(1.0, 0.0);
  vec4 c = aCorner.x < 0.5 ? ca : cb;
  float side = aCorner.y * 2.0 - 1.0;
  float half_ = uWide * 0.5 + 1.0;
  vec2 off = vec2(-d.y, d.x) * side * half_ + d * (aCorner.x * 2.0 - 1.0) * uWide * 0.25;
  gl_Position = vec4(c.xy + off / (uView * 0.5) * c.w, 0.0, c.w);
  float t = aCorner.x < 0.5 ? ta : tb;
  float age = uSpan.y > uSpan.x ? clamp((t - uSpan.x) / (uSpan.y - uSpan.x), 0.0, 1.0) : 1.0;
  vColour = vec4(vec3((uvec3(bWord) >> uvec3(16u, 8u, 0u)) & 255u) / 255.0, smoothstep(0.0, 0.35, age) * 0.85);
  // On the ground it lies over its small bumps: taken a little nearer.
  vW = (bWord & ${ON_GROUND}u) != 0u ? max(uNear, c.w * 0.996 - 0.6) : c.w;
  vSide = side * half_;
}`;

const FS = `#version 300 es
precision highp float;
in vec4 vColour;
in float vW;
in float vSide;
uniform float uWide;
${DEPTH_GLSL}
out vec4 outColour;
void main() {
  float edge = clamp(uWide * 0.5 + 0.5 - abs(vSide), 0.0, 1.0);
  if (edge * vColour.a <= 0.004) discard;
  outColour = vec4(vColour.rgb, vColour.a * edge);
  gl_FragDepth = logDepth(vW);
}`;

const DOT_VS = `#version 300 es
precision highp float;
layout(location=0) in vec4 aAt;
layout(location=1) in vec4 aColour;
uniform mat4 uViewProj;
uniform float uDpr;
out vec4 vColour;
out float vW;
void main() {
  gl_Position = uViewProj * vec4(aAt.xyz, 1.0);
  gl_Position.z = 0.0;
  vW = gl_Position.w;
  if (vW < 0.1) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  gl_PointSize = aAt.w * uDpr + 2.0;
  vColour = aColour;
}`;

const DOT_FS = `#version 300 es
precision highp float;
in vec4 vColour;
in float vW;
${DEPTH_GLSL}
out vec4 outColour;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float a = smoothstep(1.0, 0.8, r);
  if (a <= 0.01) discard;
  outColour = vec4(mix(vColour.rgb, vec3(0.04, 0.05, 0.08), smoothstep(0.62, 0.78, r)), vColour.a * a);
  gl_FragDepth = logDepth(vW);
}`;

const SHOT_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aAt;
layout(location=1) in vec4 aColour;
uniform mat4 uViewProj;
out vec4 vColour;
out float vW;
void main() {
  gl_Position = uViewProj * vec4(aAt, 1.0);
  vW = gl_Position.w;
  vColour = aColour;
}`;

const SHOT_FS = `#version 300 es
precision highp float;
in vec4 vColour;
in float vW;
${DEPTH_GLSL}
out vec4 outColour;
void main() {
  outColour = vColour;
  gl_FragDepth = logDepth(vW);
}`;

interface Points {
  buffer: WebGLBuffer;
  /** Bytes it holds. */
  size: number;
}

export class UnitsGl {
  private readonly trail: Program;
  private readonly dot: Program;
  private readonly corners: WebGLBuffer;
  private readonly vao: WebGLVertexArrayObject;
  private readonly dotVao: WebGLVertexArrayObject;
  private way: Points;
  /** Where the next trails are written while those before are still drawn. */
  private nextWay: Points;
  private readonly tips: Points;
  private readonly dots: Points;
  private readonly shot: Program;
  private readonly shotVao: WebGLVertexArrayObject;
  private readonly shots: Points;
  private wayCount = 0;

  constructor(private readonly gl: Gl) {
    this.trail = program(gl, VS, FS);
    this.dot = program(gl, DOT_VS, DOT_FS);
    this.shot = program(gl, SHOT_VS, SHOT_FS);
    this.shotVao = gl.createVertexArray()!;
    this.corners = gl.createBuffer()!;
    this.vao = gl.createVertexArray()!;
    this.dotVao = gl.createVertexArray()!;
    const make = (): Points => ({ buffer: gl.createBuffer()!, size: 0 });
    this.way = make();
    this.nextWay = make();
    this.tips = make();
    this.dots = make();
    this.shots = make();
    gl.bindVertexArray(this.shotVao);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.bufferData(gl.ARRAY_BUFFER, Float32Array.of(0, 0, 1, 0, 0, 1, 1, 1), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    for (let k = 1; k < 8; k++) {
      gl.enableVertexAttribArray(k);
      gl.vertexAttribDivisor(k, 1);
    }
    gl.bindVertexArray(this.dotVao);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.bindVertexArray(null);
  }

  private write(p: Points, data: Float32Array, floats: number): void {
    const gl = this.gl;
    const need = floats * 4;
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, p.buffer);
    if (p.size < need || p.size > need * 8 + 4096) p.size = Math.ceil(need * 1.25);
    // New storage before the write, so it does not wait for the frame before.
    gl.bufferData(gl.ARRAY_BUFFER, p.size, gl.DYNAMIC_DRAW);
    if (need) gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, floats);
  }

  /** Room for `count` points of trails, written with `putTrails` and drawn from `showTrails` on: those shown now stay until then. */
  newTrails(count: number): void {
    const gl = this.gl;
    const p = this.nextWay;
    const need = count * TRAIL_STRIDE * 4;
    if (p.size < need || p.size > need * 8 + 4096) p.size = Math.ceil(need * 1.25);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, p.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, p.size, gl.DYNAMIC_DRAW);
  }

  /** Points (`Trails.packed`) from place `at` on; `shown`: into the trails that are drawn. */
  putTrails(at: number, data: Float32Array, shown = false): void {
    const gl = this.gl;
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, (shown ? this.way : this.nextWay).buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, at * TRAIL_STRIDE * 4, data);
  }

  showTrails(count: number): void {
    const gl = this.gl;
    [this.way, this.nextWay] = [this.nextWay, this.way];
    this.wayCount = count;
    // Long trails are not kept twice.
    if (this.nextWay.size > 4e6) {
      this.nextWay.size = 0;
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.nextWay.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, 0, gl.DYNAMIC_DRAW);
    }
  }

  noTrails(): void {
    this.wayCount = 0;
  }

  get trailPoints(): number {
    return this.wayCount;
  }

  private ribbons(p: Points, step: number, count: number): void {
    const gl = this.gl;
    const S = TRAIL_STRIDE * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, p.buffer);
    for (let e = 0; e < 2; e++) {
      gl.vertexAttribPointer(1 + e * 3, 3, gl.FLOAT, false, step * S, e * S);
      gl.vertexAttribPointer(2 + e * 3, 3, gl.FLOAT, false, step * S, e * S + 12);
      gl.vertexAttribPointer(3 + e * 3, 2, gl.FLOAT, false, step * S, e * S + 24);
    }
    gl.vertexAttribIPointer(7, 1, gl.UNSIGNED_INT, step * S, S + 32);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
  }

  /**
   * The trails between two moments (seconds, `span`), and `tips`: pairs of
   * points of the same layout, the last piece up to each unit where it is now.
   */
  drawTrails(f: CameraFrame, span: [number, number], tips: { data: Float32Array; count: number }, wide: number): void {
    if (this.wayCount < 2 && !tips.count) return;
    const gl = this.gl;
    const u = this.trail.u;
    gl.useProgram(this.trail.p);
    setFrame(gl, u, f);
    gl.uniform2f(u.uView, f.width, f.height);
    gl.uniform2f(u.uSpan, span[0], span[1]);
    gl.uniform1f(u.uWide, wide);
    gl.uniform1f(u.uNear, f.near * 1.01);
    this.state();
    if (tips.count) this.write(this.tips, tips.data, tips.count * 2 * TRAIL_STRIDE);
    gl.bindVertexArray(this.vao);
    if (this.wayCount > 1) this.ribbons(this.way, 1, this.wayCount - 1);
    if (tips.count) this.ribbons(this.tips, 2, tips.count);
    this.done();
  }

  drawDots(f: CameraFrame, viewProj: Float32Array, dots: { data: Float32Array; count: number }, dpr: number): void {
    if (!dots.count) return;
    const gl = this.gl;
    const u = this.dot.u;
    this.write(this.dots, dots.data, dots.count * DOT_STRIDE);
    gl.useProgram(this.dot.p);
    gl.uniformMatrix4fv(u.uViewProj, false, viewProj);
    gl.uniform1f(u.uDpr, dpr);
    gl.uniform1f(u.uLogC, 1 / Math.log2(f.far + 1));
    this.state();
    gl.bindVertexArray(this.dotVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dots.buffer);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, DOT_STRIDE * 4, 0);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, DOT_STRIDE * 4, 16);
    gl.drawArrays(gl.POINTS, 0, dots.count);
    this.done();
  }

  /** Tracers, smoke behind missiles and the like: triangles from the eye, seven floats a vertex. */
  drawShots(f: CameraFrame, viewProj: Float32Array, tris: { data: Float32Array; count: number }): void {
    if (!tris.count) return;
    const gl = this.gl;
    const u = this.shot.u;
    this.write(this.shots, tris.data, tris.count * 7);
    gl.useProgram(this.shot.p);
    gl.uniformMatrix4fv(u.uViewProj, false, viewProj);
    gl.uniform1f(u.uLogC, 1 / Math.log2(f.far + 1));
    this.state();
    gl.bindVertexArray(this.shotVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.shots.buffer);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    gl.drawArrays(gl.TRIANGLES, 0, tris.count);
    this.done();
  }

  private state(): void {
    const gl = this.gl;
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  private done(): void {
    const gl = this.gl;
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.gl;
    for (const b of [this.corners, this.way.buffer, this.tips.buffer, this.dots.buffer, this.shots.buffer]) gl.deleteBuffer(b);
    gl.deleteVertexArray(this.vao);
    gl.deleteVertexArray(this.dotVao);
    gl.deleteVertexArray(this.shotVao);
    gl.deleteProgram(this.trail.p);
    gl.deleteProgram(this.dot.p);
    gl.deleteProgram(this.shot.p);
  }
}
