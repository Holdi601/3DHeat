/**
 * Draws paths into the density picture (`densityGl.ts`): every piece of path
 * a thin ribbon lying on the ground (or at its height), a set width in
 * metres. Where that is less than a pixel it is drawn just over one pixel
 * wide and that much fainter, so a path never breaks into dots, never
 * flickers, and never weighs more than it should.
 */

import type { CameraFrame } from './camera';
import { WGS84 } from './geodesy';
import { inView, overHorizon, program, type Gl, type Program, type Uploads } from './glCommon';
import { POINT_BYTES, type TrackFilter, type TrackLevel } from './tracks';
import { GROUND, NO_HEIGHT } from './traces';

export interface TrackLook {
  /** Metres a path is wide on the ground. */
  width: number;
  /** 0: on the ground; 1: at the real height; more: heights stretched. */
  height: number;
  /** Seconds without a position a path is still drawn over. */
  gap: number;
}

const VS = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
layout(location=0) in vec2 aCorner;
layout(location=1) in vec3 aA;
layout(location=2) in uvec3 aAu;
layout(location=3) in vec3 aB;
layout(location=4) in uvec3 aBu;
uniform mat3 uRot;
uniform mat4 uProj;
uniform vec3 uRun;
uniform vec3 uRunEarth;
uniform vec2 uView;
uniform float uWide;
uniform float uHeight;
uniform float uGapMax;
uniform vec3 uBand;
uniform float uGround;
uniform vec3 uHours;
uniform vec2 uSpan;
uniform usampler2D uMask;
out float vSide;
out vec3 vP;
flat out float vValue;
const float NONE = ${NO_HEIGHT.toFixed(1)};
const float GROUNDED = ${GROUND.toFixed(1)};
float altOf(uint u) { return float(u >> 16) - 32768.0; }
vec3 up(vec3 p) { return normalize(vec3(p.xy, p.z * 1.0067394967)); }
vec2 px(vec4 c) { return c.xy / c.w * uView * 0.5; }
void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vSide = 0.0; vP = vec3(0.0); vValue = 0.0;
  if (aAu.z >= 0x80000000u || float(aBu.x & 0xffffu) > uGapMax) return;
  if (texelFetch(uMask, ivec2(int(aAu.z & 4095u), int(aAu.z >> 12)), 0).r == 0u) return;
  float ha = altOf(aAu.x);
  float hb = altOf(aBu.x);
  bool low = ha <= GROUNDED && hb <= GROUNDED;
  if (low && uGround < 0.5 && ha == GROUNDED && hb == GROUNDED) return;
  float h = low ? (ha == GROUNDED || hb == GROUNDED ? 0.0 : NONE) : ha == NONE ? max(hb, 0.0) : hb == NONE ? max(ha, 0.0) : 0.5 * (max(ha, ha == GROUNDED ? 0.0 : ha) + max(hb, hb == GROUNDED ? 0.0 : hb));
  if (uBand.z > 0.5 && (h == NONE || h < uBand.x || h > uBand.y)) return;
  float ta = float(aAu.y) * 0.1;
  float tb = float(aBu.y) * 0.1;
  if (uHours.z >= 0.0) {
    float hour = mod(uHours.z + 0.5 * (ta + tb), 86400.0) / 3600.0;
    if (uHours.x <= uHours.y ? hour < uHours.x || hour >= uHours.y : hour < uHours.x && hour >= uHours.y) return;
  }
  // The part of the piece within the span of time shown.
  float k0 = 0.0;
  float k1 = 1.0;
  if (uSpan.y > uSpan.x) {
    if (tb <= uSpan.x || ta >= uSpan.y) return;
    float d = max(tb - ta, 0.05);
    k0 = clamp((uSpan.x - ta) / d, 0.0, 1.0);
    k1 = clamp((uSpan.y - ta) / d, 0.0, 1.0);
  }
  float za = ha <= GROUNDED ? (hb <= GROUNDED ? 0.0 : ha == NONE ? hb : 0.0) : ha;
  float zb = hb <= GROUNDED ? (ha <= GROUNDED ? 0.0 : hb == NONE ? ha : 0.0) : hb;
  vec3 ua = up(uRunEarth + aA);
  vec3 ub = up(uRunEarth + aB);
  vec3 a = uRun + aA + ua * za * uHeight;
  vec3 b = uRun + aB + ub * zb * uHeight;
  vec3 a1 = mix(a, b, k0);
  b = mix(a, b, k1);
  a = a1;
  vec4 ca = uProj * vec4(uRot * a, 1.0);
  vec4 cb = uProj * vec4(uRot * b, 1.0);
  const float NEAR = 0.5;
  if (ca.w < NEAR && cb.w < NEAR) return;
  if (ca.w < NEAR) { float t = (NEAR - ca.w) / (cb.w - ca.w); ca = mix(ca, cb, t); a = mix(a, b, t); }
  else if (cb.w < NEAR) { float t = (NEAR - cb.w) / (ca.w - cb.w); cb = mix(cb, ca, t); b = mix(b, a, t); }
  vec2 sa = px(ca);
  vec2 sb = px(cb);
  bool end = aCorner.x > 0.5;
  vec3 p = end ? b : a;
  vec4 c = end ? cb : ca;
  vec3 along = b - a;
  float metres = length(along);
  vec3 sideways = metres > 0.01 ? normalize(cross(end ? ub : ua, along)) : normalize(cross(ua, vec3(0.0, 0.0, 1.0)));
  // Which way and how far half the width reaches on the screen, from the slope there.
  vec4 cs = uProj * vec4(uRot * (p + sideways * uWide * 0.5), 1.0);
  vec2 off = (cs.w > NEAR * 0.5 ? px(cs) : px(c)) - (end ? sb : sa);
  vec2 run = sb - sa;
  float long_ = length(run);
  vec2 dir = long_ > 1e-3 ? run / long_ : vec2(1.0, 0.0);
  vec2 n = vec2(-dir.y, dir.x);
  float w = length(off);
  float k = 1.0;
  if (w < 0.75) {
    // Seen edge-on or from afar: just over a pixel, across the path on the screen.
    k = 0.75 / max(w, 1e-5);
    off = n * 0.75 * (dot(off, n) < 0.0 ? -1.0 : 1.0);
  }
  float weight = 1.0;
  vec2 grow = vec2(0.0);
  if (long_ < 1.0) {
    weight = max(long_, 1e-4);
    grow = dir * (end ? 0.5 : -0.5) * (1.0 - long_);
  }
  c.xy += (off * aCorner.y + grow) / (uView * 0.5) * c.w;
  gl_Position = vec4(c.xy, 0.0, c.w);
  vSide = aCorner.y;
  vP = p;
  // Kilometres of path per square kilometre: one path is one over its width.
  vValue = weight * 1000.0 / (uWide * k);
}`;

/** Discards what the earth hides: the line of sight passes under the ground. */
export const BEHIND_GLSL = `
uniform vec3 uEyeBall;
bool behindEarth(vec3 p) {
  // On the ball the ellipsoid becomes when its axis is stretched, a little smaller than sea level so paths on the ground stay whole at the rim.
  vec3 d = vec3(p.xy, p.z * ${(WGS84.a / WGS84.b).toFixed(10)});
  float dd = dot(d, d);
  float t = -dot(uEyeBall, d) / dd;
  if (t <= 0.0 || t >= 1.0) return false;
  vec3 q = uEyeBall + d * t;
  return dot(q, q) < ${((WGS84.a - 4000) / 1e6).toFixed(6)}e6 * ${((WGS84.a - 4000) / 1e6).toFixed(6)}e6;
}`;

const FS = `#version 300 es
precision highp float;
in float vSide;
in vec3 vP;
flat in float vValue;
${BEHIND_GLSL}
out vec4 outSum;
void main() {
  if (behindEarth(vP)) discard;
  outSum = vec4(vValue * (1.0 + cos(3.14159265 * clamp(vSide, -1.0, 1.0))), 0.0, 0.0, 1.0);
}`;

export const setEyeBall = (gl: Gl, u: Program['u'], f: CameraFrame): void => gl.uniform3f(u.uEyeBall, f.eye[0], f.eye[1], (f.eye[2] * WGS84.a) / WGS84.b);

interface GpuTracks {
  level: TrackLevel;
  buffer: WebGLBuffer;
  ready: boolean;
}

const WIDE = 4096;

export class TracksGl {
  private readonly prog: Program;
  private readonly vao: WebGLVertexArrayObject;
  private readonly corners: WebGLBuffer;
  private mask: { tex: WebGLTexture; rows: number } | null = null;
  private readonly levels = new Map<number, GpuTracks>();
  drawn = { pieces: 0, groups: 0, level: -1 };

  constructor(
    private readonly gl: Gl,
    private readonly uploads: Uploads,
  ) {
    this.prog = program(gl, VS, FS);
    this.vao = gl.createVertexArray()!;
    this.corners = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.bufferData(gl.ARRAY_BUFFER, Float32Array.of(0, -1, 1, -1, 0, 1, 1, 1), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    for (let k = 1; k < 5; k++) {
      gl.enableVertexAttribArray(k);
      gl.vertexAttribDivisor(k, 1);
    }
    gl.bindVertexArray(null);
  }

  has(level: number): boolean {
    return this.levels.has(level);
  }
  ready(level: number): boolean {
    return !!this.levels.get(level)?.ready;
  }

  set(l: TrackLevel): void {
    const t: GpuTracks = { level: l, buffer: null!, ready: l.count === 0 };
    t.buffer = this.uploads.add(this.gl.ARRAY_BUFFER, new Uint32Array(l.points), () => {
      t.ready = true;
      // The page keeps no second copy.
      l.points = new ArrayBuffer(0);
    });
    this.levels.set(l.level, t);
  }

  clear(): void {
    for (const t of this.levels.values()) {
      this.uploads.drop(t.buffer);
      this.gl.deleteBuffer(t.buffer);
    }
    this.levels.clear();
  }

  /** Which legs are drawn. */
  setMask(m: Uint8Array): void {
    const gl = this.gl;
    const rows = Math.max(1, Math.ceil(m.length / WIDE));
    gl.activeTexture(gl.TEXTURE0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (!this.mask || this.mask.rows !== rows) {
      if (this.mask) gl.deleteTexture(this.mask.tex);
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8UI, WIDE, rows);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      this.mask = { tex, rows };
    }
    const full = new Uint8Array(rows * WIDE);
    full.set(m);
    gl.bindTexture(gl.TEXTURE_2D, this.mask.tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, WIDE, rows, gl.RED_INTEGER, gl.UNSIGNED_BYTE, full);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  get maskTexture(): WebGLTexture | null {
    return this.mask?.tex ?? null;
  }

  /** Adds the paths of a level into the picture being summed up. `span`: only this stretch of time, seconds from the data's start. */
  draw(level: number, f: CameraFrame, look: TrackLook, filter: TrackFilter, base: number, span: [number, number] | null): void {
    const t = this.levels.get(level);
    this.drawn = { pieces: 0, groups: 0, level };
    if (!t?.ready || !this.mask) return;
    const gl = this.gl;
    const u = this.prog.u;
    gl.useProgram(this.prog.p);
    const R = f.rotation;
    gl.uniformMatrix3fv(u.uRot, false, new Float32Array([R[0], R[1], R[2], R[4], R[5], R[6], R[8], R[9], R[10]]));
    gl.uniformMatrix4fv(u.uProj, false, f.proj);
    gl.uniform2f(u.uView, f.width, f.height);
    gl.uniform1f(u.uWide, look.width);
    gl.uniform1f(u.uHeight, look.height);
    gl.uniform1f(u.uGapMax, look.gap);
    gl.uniform3f(u.uBand, filter.alt?.[0] ?? 0, filter.alt?.[1] ?? 0, filter.alt ? 1 : 0);
    gl.uniform1f(u.uGround, filter.ground ? 1 : 0);
    gl.uniform3f(u.uHours, filter.hours?.[0] ?? 0, filter.hours?.[1] ?? 0, filter.hours ? base % 86_400 : -1);
    gl.uniform2f(u.uSpan, span?.[0] ?? 0, span?.[1] ?? 0);
    setEyeBall(gl, u, f);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.mask.tex);
    gl.uniform1i(u.uMask, 0);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, t.buffer);
    gl.disable(gl.CULL_FACE);
    const high = 20_000 * look.height;
    for (const g of t.level.groups) {
      const [x, y, z] = g.centre;
      const d = Math.hypot(x, y, z);
      if (g.count < 2 || !overHorizon(f.eye, [x / d, y / d, z / d], 0, g.reach / 6_300_000, high) || !inView(f, x, y, z, g.reach + high)) continue;
      gl.uniform3f(u.uRun, x - f.eye[0], y - f.eye[1], z - f.eye[2]);
      gl.uniform3f(u.uRunEarth, x, y, z);
      const o = g.first * POINT_BYTES;
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, POINT_BYTES, o);
      gl.vertexAttribIPointer(2, 3, gl.UNSIGNED_INT, POINT_BYTES, o + 12);
      gl.vertexAttribPointer(3, 3, gl.FLOAT, false, POINT_BYTES, o + POINT_BYTES);
      gl.vertexAttribIPointer(4, 3, gl.UNSIGNED_INT, POINT_BYTES, o + POINT_BYTES + 12);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, g.count - 1);
      this.drawn.pieces += g.count - 1;
      this.drawn.groups++;
    }
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  dispose(): void {
    this.clear();
    if (this.mask) this.gl.deleteTexture(this.mask.tex);
    this.gl.deleteBuffer(this.corners);
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteProgram(this.prog.p);
  }
}
