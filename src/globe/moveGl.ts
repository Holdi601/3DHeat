/**
 * The replay's movers: every aircraft, ship or vehicle under way at a moment
 * as a small arrowhead pointing where it goes, placed between its two nearest
 * positions by the graphics card. Never smaller than a few pixels, hidden by
 * the earth, coloured by height.
 */

import type { CameraFrame } from './camera';
import { program, setFrame, type Gl, type Program, type Uploads } from './glCommon';
import { RAMP_GLSL, rampUniform } from './ramps';
import { BEHIND_GLSL, setEyeBall } from './tracksGl';
import { GROUND, NO_HEIGHT } from './traces';
import type { TrackFilter } from './tracks';

export const PIECE_BYTES = 64;

const VS = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
layout(location=0) in vec2 aCorner;
layout(location=1) in vec3 aHi;
layout(location=2) in vec3 aLo;
layout(location=3) in vec3 bHi;
layout(location=4) in vec3 bLo;
layout(location=5) in uvec4 aMore;
uniform vec3 uEyeHi;
uniform vec3 uEyeLo;
uniform mat3 uRot;
uniform mat4 uProj;
uniform vec2 uView;
// Tenths of a second since the data's start, whole and the rest: exact after a hundred days too.
uniform int uNow;
uniform float uRest;
uniform float uHeight;
uniform float uGapMax;
uniform float uSize;
uniform vec4 uBand;
uniform float uGround;
uniform usampler2D uMask;
out vec2 vAt;
out vec3 vP;
flat out float vTall;
float altOf(uint u) { return float(u & 0xffffu) - 32768.0; }
vec3 up(vec3 p) { return normalize(vec3(p.xy, p.z * 1.0067394967)); }
void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vAt = vec2(0.0); vP = vec3(0.0); vTall = 0.0;
  float since = float(uNow - int(aMore.y)) * 0.1 + uRest;
  float lasts = float(aMore.z >> 12) * 0.1;
  if (since < 0.0 || since >= lasts || float(aMore.z & 4095u) * 10.0 > uGapMax + 9.0) return;
  uint leg = aMore.w;
  if (texelFetch(uMask, ivec2(int(leg & 4095u), int(leg >> 12)), 0).r == 0u) return;
  float ha = altOf(aMore.x >> 16);
  float hb = altOf(aMore.x);
  bool grounded = ha == ${GROUND.toFixed(1)} && hb == ${GROUND.toFixed(1)};
  if (grounded && uGround < 0.5) return;
  float k = since / max(lasts, 0.05);
  float za = ha <= ${GROUND.toFixed(1)} ? (ha == ${NO_HEIGHT.toFixed(1)} && hb > ${GROUND.toFixed(1)} ? hb : 0.0) : ha;
  float zb = hb <= ${GROUND.toFixed(1)} ? (hb == ${NO_HEIGHT.toFixed(1)} && ha > ${GROUND.toFixed(1)} ? ha : 0.0) : hb;
  float h = mix(za, zb, k);
  if (uBand.z > 0.5 && (h < uBand.x || h > uBand.y)) return;
  vec3 a = (aHi - uEyeHi) + (aLo - uEyeLo) + up(aHi) * za * uHeight;
  vec3 b = (bHi - uEyeHi) + (bLo - uEyeLo) + up(bHi) * zb * uHeight;
  vec3 p = mix(a, b, k);
  vec3 go = b - a;
  float far = length(go);
  vec4 c = uProj * vec4(uRot * p, 1.0);
  if (c.w < 1.0) return;
  // Which way it goes on the screen, from a step along its way.
  vec4 e = uProj * vec4(uRot * (p + go / max(far, 0.01) * c.w * 0.02), 1.0);
  vec2 d = far > 0.5 && e.w > 0.5 ? (e.xy / e.w - c.xy / c.w) * uView : vec2(0.0, 1.0);
  float l = length(d);
  d = l > 1e-4 ? d / l : vec2(0.0, 1.0);
  vec2 off = (d * aCorner.y + vec2(d.y, -d.x) * aCorner.x) * uSize;
  gl_Position = vec4(c.xy + off / (uView * 0.5) * c.w, 0.0, c.w);
  vAt = aCorner;
  vP = p;
  vTall = grounded ? -1.0 : clamp(h / 13000.0, 0.0, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
in vec2 vAt;
in vec3 vP;
flat in float vTall;
uniform float uSize;
${BEHIND_GLSL}
${RAMP_GLSL}
out vec4 outColour;
float side(vec2 p, vec2 a, vec2 b) { vec2 d = normalize(b - a); return dot(p - a, vec2(d.y, -d.x)); }
void main() {
  if (behindEarth(vP)) discard;
  // An arrowhead with a notched tail; one half, mirrored. Distances are inside > 0.
  vec2 p = vec2(abs(vAt.x), vAt.y);
  float d = min(side(p, vec2(0.0, 0.85), vec2(0.62, -0.7)), -side(p, vec2(0.0, -0.35), vec2(0.62, -0.7))) * -uSize;
  float edge = smoothstep(1.4, 0.2, d);
  if (edge <= 0.0) discard;
  float fill = smoothstep(0.2, -0.9, d);
  vec3 k = vTall < 0.0 ? vec3(0.55, 0.58, 0.62) : ramp(0.35 + 0.65 * vTall);
  outColour = vec4(mix(vec3(0.02, 0.03, 0.05), k, fill), edge * mix(0.75, 1.0, fill));
}`;

interface Piece {
  from: number;
  to: number;
  count: number;
  buffer: WebGLBuffer;
  ready: boolean;
  data: ArrayBuffer;
}

export class MoveGl {
  private readonly prog: Program;
  private readonly vao: WebGLVertexArrayObject;
  private readonly corners: WebGLBuffer;
  private spans: Piece[] = [];

  constructor(
    private readonly gl: Gl,
    private readonly uploads: Uploads,
  ) {
    this.prog = program(gl, VS, FS);
    this.vao = gl.createVertexArray()!;
    this.corners = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.bufferData(gl.ARRAY_BUFFER, Float32Array.of(-1, -1, 1, -1, -1, 1, 1, 1), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    for (let k = 1; k < 6; k++) {
      gl.enableVertexAttribArray(k);
      gl.vertexAttribDivisor(k, 1);
    }
    gl.bindVertexArray(null);
  }

  /** The pieces under way from one time to another, seconds from the data's start. Answers with the spans let go (start times 10,000 plus length). */
  set(from: number, to: number, count: number, data: ArrayBuffer): number[] {
    const s: Piece = { from, to, count, data, buffer: null!, ready: count === 0 };
    s.buffer = this.uploads.add(this.gl.ARRAY_BUFFER, new Uint32Array(data), () => (s.ready = true));
    this.spans.push(s);
    // The span shown and its neighbours are enough.
    const gone: number[] = [];
    while (this.spans.length > 4) {
      const far = this.spans.reduce((a, b) => (Math.abs(b.from - from) > Math.abs(a.from - from) ? b : a));
      gone.push(far.from * 10_000 + (far.to - far.from));
      this.drop(far);
    }
    return gone;
  }

  private at(now: number): Piece | undefined {
    return this.spans.find((s) => s.ready && now >= s.from && now < s.to);
  }

  ready(now: number): boolean {
    return !!this.at(now);
  }

  private drop(s: Piece): void {
    this.uploads.drop(s.buffer);
    this.gl.deleteBuffer(s.buffer);
    this.spans = this.spans.filter((x) => x !== s);
  }

  clear(): void {
    for (const s of [...this.spans]) this.drop(s);
  }

  /** `size`: pixels from the middle to the tip. */
  draw(f: CameraFrame, now: number, look: { height: number; gap: number; size: number }, filter: TrackFilter, mask: WebGLTexture | null): void {
    const s = this.at(now);
    if (!s?.count || !mask) return;
    const gl = this.gl;
    const u = this.prog.u;
    gl.useProgram(this.prog.p);
    setFrame(gl, u, f);
    gl.uniform2f(u.uView, f.width, f.height);
    gl.uniform1i(u.uNow, Math.floor(now * 10));
    gl.uniform1f(u.uRest, now - Math.floor(now * 10) / 10);
    gl.uniform1f(u.uHeight, look.height);
    gl.uniform1f(u.uGapMax, look.gap);
    gl.uniform1f(u.uSize, look.size);
    gl.uniform4f(u.uBand, filter.alt?.[0] ?? 0, filter.alt?.[1] ?? 0, filter.alt ? 1 : 0, 0);
    gl.uniform1f(u.uGround, filter.ground ? 1 : 0);
    gl.uniform3fv(u.uRamp, rampUniform('ice'));
    setEyeBall(gl, u, f);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, mask);
    gl.uniform1i(u.uMask, 0);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.buffer);
    for (let k = 0; k < 4; k++) gl.vertexAttribPointer(k + 1, 3, gl.FLOAT, false, PIECE_BYTES, k * 12);
    gl.vertexAttribIPointer(5, 4, gl.UNSIGNED_INT, PIECE_BYTES, 48);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, s.count);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /** The leg of the mover nearest to a pixel (from the top left), at most `reach` pixels off; -1 none. */
  hit(f: CameraFrame, now: number, x: number, y: number, reach: number, look: { height: number; gap: number }, filter: TrackFilter, mask: Uint8Array | null): number {
    const s = this.at(now);
    return s ? moverAt(s.data, s.count, f, now, x, y, reach, look, filter, mask) : -1;
  }

  dispose(): void {
    this.clear();
    this.gl.deleteBuffer(this.corners);
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteProgram(this.prog.p);
  }
}

/** The shader's placing again, for the pointer. */
export function moverAt(data: ArrayBuffer, count: number, f: CameraFrame, now: number, x: number, y: number, reach: number, look: { height: number; gap: number }, filter: TrackFilter, mask: Uint8Array | null): number {
  const v = new Float32Array(data);
  const u = new Uint32Array(data);
  const R = f.rotation;
  const P = f.proj;
  let best = reach * reach;
  let leg = -1;
  const a = 6_378_137 - 4000;
  const squash = 1.0033640898;
  const e = f.eye;
  const ez = e[2] * squash;
  for (let i = 0; i < count; i++) {
    const o = i * 16;
    const ta = u[o + 13] / 10;
    const tb = ta + (u[o + 14] >>> 12) / 10;
    if (now < ta || now >= tb || (u[o + 14] & 4095) * 10 > look.gap + 9 || (mask && !mask[u[o + 15]])) continue;
    const ha = (u[o + 12] >>> 16) - 32_768;
    const hb = (u[o + 12] & 65_535) - 32_768;
    if (ha === GROUND && hb === GROUND && !filter.ground) continue;
    const k = (now - ta) / Math.max(tb - ta, 0.05);
    const za = ha <= GROUND ? (ha === NO_HEIGHT && hb > GROUND ? hb : 0) : ha;
    const zb = hb <= GROUND ? (hb === NO_HEIGHT && ha > GROUND ? ha : 0) : hb;
    const h = za + (zb - za) * k;
    if (filter.alt && (h < filter.alt[0] || h > filter.alt[1])) continue;
    let px = v[o] + v[o + 3] + (v[o + 6] + v[o + 9] - v[o] - v[o + 3]) * k;
    let py = v[o + 1] + v[o + 4] + (v[o + 7] + v[o + 10] - v[o + 1] - v[o + 4]) * k;
    let pz = v[o + 2] + v[o + 5] + (v[o + 8] + v[o + 11] - v[o + 2] - v[o + 5]) * k;
    const r = Math.hypot(px, py, pz);
    const up = 1 + (h * look.height) / r;
    px = px * up - e[0];
    py = py * up - e[1];
    pz = pz * up - e[2];
    const cx = R[0] * px + R[4] * py + R[8] * pz;
    const cy = R[1] * px + R[5] * py + R[9] * pz;
    const cz = R[2] * px + R[6] * py + R[10] * pz;
    const w = P[3] * cx + P[7] * cy + P[11] * cz + P[15];
    if (w < 1) continue;
    const sx = ((P[0] * cx + P[4] * cy + P[8] * cz + P[12]) / w + 1) * 0.5 * f.width - x;
    const sy = (1 - (P[1] * cx + P[5] * cy + P[9] * cz + P[13]) / w) * 0.5 * f.height - y;
    const d = sx * sx + sy * sy;
    if (d >= best) continue;
    const dz = pz * squash;
    const dd = px * px + py * py + dz * dz;
    const t = -(e[0] * px + e[1] * py + ez * dz) / dd;
    if (t > 0 && t < 1 && (e[0] + px * t) ** 2 + (e[1] + py * t) ** 2 + (ez + dz * t) ** 2 < a * a) continue;
    best = d;
    leg = u[o + 15];
  }
  return leg;
}
