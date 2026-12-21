/**
 * Draws the World map's columns: one instanced prism per cell, standing along
 * the ground's normal, lit from over the viewer's shoulder, hidden by the
 * earth and by the ground in front of it.
 *
 * Going to finer cells, each column splits: its four parts start where it
 * stood, as high and as wide as it was, and move apart into their own places
 * and heights (and the other way round to coarser). At the start and at the
 * end the picture is exactly the one cell size's, so nothing pops.
 */

import type { CameraFrame } from './camera';
import { cellSize } from './cells';
import type { CellLayout, CellValues } from './columnsMesh';
import type { LevelScale } from './data';
import { DEPTH_GLSL, inView, overHorizon, program, shoulderLight, type Gl, type Program, type Uploads } from './glCommon';
import { RAMP_GLSL, rampUniform, type RampId } from './ramps';

export type ColumnShape = 'round' | 'square' | 'hexagon';

export interface ColumnLook {
  shape: ColumnShape;
  /** Height of the full value, in cells. */
  height: number;
  /** 1: heights in proportion to the values; below 1 small ones are raised (0.5: square root). */
  curve: number;
  /** Share of the cell a column fills. */
  width: number;
  opacity: number;
  ramp: RampId;
}

const VS = `#version 300 es
layout(location=0) in vec4 aCorner;
layout(location=1) in vec2 aNormal;
layout(location=2) in vec3 aAt;
layout(location=3) in vec3 aFrom;
layout(location=4) in vec4 aNow;
layout(location=5) in vec4 aWas;
layout(location=6) in float aGround;
uniform mat3 uRot;
uniform mat4 uProj;
uniform vec3 uRun;
uniform vec3 uRunEarth;
uniform float uPixelScale;
uniform float uSize;
uniform float uSplit;
uniform float uEase;
uniform vec4 uScaleH;
uniform vec4 uScaleC;
uniform float uFull;
uniform float uCurve;
uniform float uFoot;
uniform float uWide;
uniform float uSink;
uniform int uMark;
uniform int uFirst;
out vec3 vNormal;
out vec3 vUp;
out float vT;
out float vZ;
out float vCap;
out float vW;
flat out float vMark;
// Height in cells and colour of one state, in x and y; z is 1 when there is something.
vec3 state(vec4 v) {
  vec2 own = v.x > -1e29 ? vec2(uFoot + uFull * pow(max(0.0, (v.x - uScaleH.x) * uScaleH.y), uCurve), 1.0) : vec2(0.0);
  vec2 up = v.z > -1e29 ? vec2(uFoot + uFull * pow(max(0.0, (v.z - uScaleH.z) * uScaleH.w), uCurve), 1.0) : vec2(0.0);
  float co = v.y > -1e29 ? clamp((v.y - uScaleC.x) * uScaleC.y, 0.0, 1.0) : 0.0;
  float cu = v.w > -1e29 ? clamp((v.w - uScaleC.z) * uScaleC.w, 0.0, 1.0) : co;
  // The coarser cell is twice as wide, and its heights are counted in its own size.
  return vec3(mix(up.x * 2.0, own.x, uSplit), mix(cu, co, uSplit), mix(up.y, own.y, step(0.001, uSplit)));
}
void main() {
  vec3 a = state(aWas);
  vec3 b = state(aNow);
  vec3 s = vec3(mix(a.x, b.x, uEase), a.z < 0.5 ? b.y : b.z < 0.5 ? a.y : mix(a.y, b.y, uEase), max(a.z, b.z));
  if (s.z < 0.5 || s.x <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec3 at = mix(aFrom, aAt, uSplit);
  vec3 earth = uRunEarth + at;
  vec3 up = normalize(vec3(earth.xy, earth.z * 1.0067394967));
  vec3 e = normalize(cross(vec3(0.0, 0.0, 1.0), up));
  vec3 n = cross(up, e);
  vec3 p = uRun + at;
  // Next to nothing is a small dot, so the ground stays to be seen between the tall ones.
  float r = uSize * mix(2.0, 1.0, uSplit) * uWide * mix(0.42, 1.0, smoothstep(0.0, 0.035, (s.x / mix(2.0, 1.0, uSplit) - uFoot) / uFull));
  // Never thinner than a pixel and a bit: a far column stays a line, it does not flicker in and out.
  r = max(r, 0.65 * length(p) / uPixelScale);
  p += (e * aCorner.x + n * aCorner.y) * r + up * (aGround + mix(-uSink, s.x * uSize, aCorner.z));
  vec4 c = uProj * vec4(uRot * p, 1.0);
  gl_Position = c;
  vW = c.w;
  vNormal = e * aNormal.x + n * aNormal.y;
  vUp = up;
  vT = s.y;
  vZ = aCorner.z * s.x;
  vCap = aCorner.w;
  vMark = uMark == uFirst + gl_InstanceID ? 1.0 : 0.0;
}`;

const FS = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vUp;
in float vT;
in float vZ;
in float vCap;
in float vW;
flat in float vMark;
uniform vec3 uLight;
uniform float uOpacity;
${DEPTH_GLSL}
${RAMP_GLSL}
out vec4 outColour;
void main() {
  gl_FragDepth = logDepth(vW);
  vec3 c = ramp(vT);
  float side = 0.42 + 0.58 * max(dot(vNormal / max(length(vNormal), 1e-4), uLight), 0.0);
  // Darker towards the foot: columns stand on the ground instead of floating over it.
  side *= mix(0.62, 1.0, smoothstep(0.0, 1.6, vZ));
  float top = 0.82 + 0.22 * max(dot(normalize(vUp), uLight), 0.0);
  c *= mix(side, top, vCap);
  if (vMark > 0.5) c = mix(c, vec3(1.0), 0.55);
  outColour = vec4(c, uOpacity);
}`;

/** A prism's walls and top: x, y, height 0/1, cap flag, wall normal. */
function prism(sides: number, turn: number, smooth: boolean): { v: Float32Array; i: Uint16Array } {
  const v: number[] = [];
  const i: number[] = [];
  const at = (k: number) => turn + (k * 2 * Math.PI) / sides;
  for (let k = 0; k < sides; k++) {
    const a = at(k);
    const b = at(k + 1);
    const m = (a + b) / 2;
    const base = v.length / 6;
    for (const [ang, z] of [[a, 0], [b, 0], [b, 1], [a, 1]] as const) v.push(Math.cos(ang), Math.sin(ang), z, 0, Math.cos(smooth ? ang : m), Math.sin(smooth ? ang : m));
    i.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const base = v.length / 6;
  for (let k = 0; k < sides; k++) v.push(Math.cos(at(k)), Math.sin(at(k)), 1, 1, 0, 0);
  for (let k = 1; k + 1 < sides; k++) i.push(base, base + k, base + k + 1);
  return { v: Float32Array.from(v), i: Uint16Array.from(i) };
}

/** Radius of the footprint in cells, so that neighbours just meet at full width. */
const FILL: Record<ColumnShape, number> = { round: 0.47, square: 0.63, hexagon: 0.5 };

export class GpuLevel {
  waiting = 2;
  vao!: WebGLVertexArrayObject;
  places!: WebGLBuffer;
  now!: WebGLBuffer;
  /** The values before the last change, still seen while the columns move to the new ones. */
  was: WebGLBuffer | null = null;
  next: { buffer: WebGLBuffer; v: CellValues } | null = null;
  easeFrom = 0;
  easeMs = 1;
  ground: Float32Array;
  /** No ground under a column is higher than this. */
  groundTop = 0;
  groundBuf!: WebGLBuffer;
  wasValues: CellValues;
  highest = 0;
  constructor(
    readonly layout: CellLayout,
    public values: CellValues,
  ) {
    this.ground = new Float32Array(layout.keys.length);
    this.wasValues = values;
  }
  get order(): number {
    return this.layout.order;
  }
  get ready(): boolean {
    return this.waiting === 0;
  }
  get bytes(): number {
    return this.layout.places.byteLength + this.values.values.byteLength * 2 + this.ground.byteLength;
  }
}

const top = (v: CellValues): number => {
  let m = 0;
  for (let i = 0; i < v.values.length; i += 4) if (v.values[i] > m) m = v.values[i];
  return m;
};

export class ColumnsGl {
  private readonly prog: Program;
  private readonly shapes = new Map<string, { v: WebGLBuffer; i: WebGLBuffer; n: number }>();
  drawn = { cells: 0, runs: 0, triangles: 0 };

  constructor(
    private readonly gl: Gl,
    private readonly uploads: Uploads,
  ) {
    this.prog = program(gl, VS, FS);
  }

  private shape(name: string): { v: WebGLBuffer; i: WebGLBuffer; n: number } {
    let s = this.shapes.get(name);
    if (!s) {
      const gl = this.gl;
      const m = name === 'square' ? prism(4, 0, false) : name === 'hexagon' ? prism(6, 0, false) : name === 'round' ? prism(18, 0, true) : prism(7, 0, true);
      s = { v: gl.createBuffer()!, i: gl.createBuffer()!, n: m.i.length };
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, s.v);
      gl.bufferData(gl.ARRAY_BUFFER, m.v, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, s.i);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.i, gl.STATIC_DRAW);
      this.shapes.set(name, s);
    }
    return s;
  }

  /** Takes a cell size up over the coming frames. */
  level(layout: CellLayout, values: CellValues): GpuLevel {
    const gl = this.gl;
    const l = new GpuLevel(layout, values);
    const up = () => void l.waiting--;
    l.places = this.uploads.add(gl.ARRAY_BUFFER, layout.places, up);
    l.now = this.uploads.add(gl.ARRAY_BUFFER, values.values, up);
    l.groundBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, l.groundBuf);
    gl.bufferData(gl.ARRAY_BUFFER, l.ground, gl.DYNAMIC_DRAW);
    l.vao = gl.createVertexArray()!;
    gl.bindVertexArray(l.vao);
    for (let k = 0; k < 7; k++) gl.enableVertexAttribArray(k);
    for (let k = 2; k < 7; k++) gl.vertexAttribDivisor(k, 1);
    gl.bindVertexArray(null);
    l.highest = top(values);
    return l;
  }

  /** New values for a level's cells; the columns move to them once they are up. */
  revalue(l: GpuLevel, v: CellValues): void {
    const gl = this.gl;
    if (l.next) {
      this.uploads.drop(l.next.buffer);
      gl.deleteBuffer(l.next.buffer);
      l.next = null;
    }
    const buffer = this.uploads.add(gl.ARRAY_BUFFER, v.values, () => {
      l.next = null;
      if (l.was) gl.deleteBuffer(l.was);
      l.was = l.now;
      l.now = buffer;
      l.wasValues = l.values;
      l.values = v;
      const now = performance.now();
      // A stream of changes (a dragged band, a story) is followed step by step; a single one glides.
      l.easeMs = Math.max(30, Math.min(260, now - l.easeFrom));
      l.easeFrom = now;
      l.highest = Math.max(top(v), top(l.wasValues));
    });
    l.next = { buffer, v };
  }

  /** Writes changed ground heights of some cells. */
  groundChanged(l: GpuLevel, first: number, count: number): void {
    const gl = this.gl;
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, l.groundBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, first * 4, l.ground, first, count);
  }

  free(l: GpuLevel): void {
    const gl = this.gl;
    for (const b of [l.places, l.now, l.was, l.next?.buffer ?? null, l.groundBuf]) {
      if (!b) continue;
      this.uploads.drop(b);
      gl.deleteBuffer(b);
    }
    gl.deleteVertexArray(l.vao);
  }

  /** Whether the columns are still moving to new values. */
  moving(l: GpuLevel, now: number): boolean {
    return !!l.was && now - l.easeFrom < l.easeMs;
  }

  /** Runs of a level that can be seen. */
  visibleRuns(l: GpuLevel, f: CameraFrame, look: ColumnLook, split: number): number[] {
    const out: number[] = [];
    const size = cellSize(l.order);
    const rise = this.riseOf(l, look, size * (split < 1 ? 2 : 1)) + 9000;
    const runs = l.layout.runs;
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i];
      const [x, y, z] = r.centre;
      const d = Math.hypot(x, y, z);
      if (!overHorizon(f.eye, [x / d, y / d, z / d], 0, (r.reach + size * 2) / 6_300_000, rise)) continue;
      if (!inView(f, x, y, z, r.reach + rise + size * 2)) continue;
      out.push(i);
    }
    return out;
  }

  /** The tallest column of a level, metres. */
  riseOf(l: GpuLevel, look: ColumnLook, size: number): number {
    const [lo, hi] = l.values.scale.h;
    return size * (FOOT + look.height * Math.max(1, (l.highest - lo) / (hi - lo)) ** look.curve);
  }

  draw(l: GpuLevel, f: CameraFrame, look: ColumnLook, split: number, now: number, mark: number, runs = this.visibleRuns(l, f, look, split)): void {
    this.drawn = { cells: 0, runs: runs.length, triangles: 0 };
    if (!l.ready || !runs.length) return;
    const gl = this.gl;
    const u = this.prog.u;
    const size = cellSize(l.order);
    const px = (size * look.width * f.pixelScale) / Math.max(1, Math.hypot(f.eye[0] - f.target[0], f.eye[1] - f.target[1], f.eye[2] - f.target[2]));
    const s = this.shape(look.shape === 'round' ? (px > 9 ? 'round' : 'small') : look.shape);
    gl.useProgram(this.prog.p);
    const R = f.rotation;
    gl.uniformMatrix3fv(u.uRot, false, new Float32Array([R[0], R[1], R[2], R[4], R[5], R[6], R[8], R[9], R[10]]));
    gl.uniformMatrix4fv(u.uProj, false, f.proj);
    gl.uniform1f(u.uPixelScale, f.pixelScale);
    gl.uniform1f(u.uLogC, 1 / Math.log2(f.far + 1));
    gl.uniform1f(u.uSize, size);
    gl.uniform1f(u.uSplit, split);
    gl.uniform1f(u.uEase, l.was ? Math.min(1, (now - l.easeFrom) / l.easeMs) : 1);
    const inv = (r: readonly [number, number]) => 1 / Math.max(1e-30, r[1] - r[0]);
    const sc: LevelScale = l.values.scale;
    const pa: LevelScale = l.values.parent;
    gl.uniform4f(u.uScaleH, sc.h[0], inv(sc.h), pa.h[0], inv(pa.h));
    gl.uniform4f(u.uScaleC, sc.c[0], inv(sc.c), pa.c[0], inv(pa.c));
    gl.uniform1f(u.uFull, look.height);
    gl.uniform1f(u.uFoot, FOOT);
    gl.uniform1f(u.uCurve, look.curve);
    gl.uniform1f(u.uWide, FILL[look.shape] * look.width);
    // The foot reaches into the ground: round ground and coarse tiles never show a gap under it.
    gl.uniform1f(u.uSink, Math.max(20, size * 0.5));
    gl.uniform1i(u.uMark, mark);
    gl.uniform3fv(u.uRamp, rampUniform(look.ramp));
    gl.uniform1f(u.uOpacity, look.opacity);
    const li = shoulderLight(f);
    gl.uniform3f(u.uLight, li[0], li[1], li[2]);
    gl.bindVertexArray(l.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.v);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 24, 0);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 24, 16);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, s.i);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    const pass = () => {
      for (const i of runs) {
        const r = l.layout.runs[i];
        gl.uniform3f(u.uRun, r.centre[0] - f.eye[0], r.centre[1] - f.eye[1], r.centre[2] - f.eye[2]);
        gl.uniform3f(u.uRunEarth, r.centre[0], r.centre[1], r.centre[2]);
        gl.uniform1i(u.uFirst, r.first);
        gl.bindBuffer(gl.ARRAY_BUFFER, l.places);
        gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 24, r.first * 24);
        gl.vertexAttribPointer(3, 3, gl.FLOAT, false, 24, r.first * 24 + 12);
        gl.bindBuffer(gl.ARRAY_BUFFER, l.now);
        gl.vertexAttribPointer(4, 4, gl.FLOAT, false, 16, r.first * 16);
        if (l.was) gl.bindBuffer(gl.ARRAY_BUFFER, l.was);
        gl.vertexAttribPointer(5, 4, gl.FLOAT, false, 16, r.first * 16);
        gl.bindBuffer(gl.ARRAY_BUFFER, l.groundBuf);
        gl.vertexAttribPointer(6, 1, gl.FLOAT, false, 4, r.first * 4);
        gl.drawElementsInstanced(gl.TRIANGLES, s.n, gl.UNSIGNED_SHORT, 0, r.count);
      }
    };
    if (look.opacity < 1) {
      // Depth first, then each visible face once: see-through to the ground, without the inner sides.
      gl.colorMask(false, false, false, false);
      pass();
      gl.colorMask(true, true, true, true);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }
    pass();
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    for (const i of runs) this.drawn.cells += l.layout.runs[i].count;
    this.drawn.triangles = (this.drawn.cells * s.n) / 3;
  }

  dispose(): void {
    const gl = this.gl;
    for (const s of this.shapes.values()) {
      gl.deleteBuffer(s.v);
      gl.deleteBuffer(s.i);
    }
    gl.deleteProgram(this.prog.p);
  }
}

/** The height every column with something in it has at least, in cells: a small value is a low pad, never nothing. */
export const FOOT = 0.05;
