/**
 * Draws countries on the globe: borders, fills and raised blocks.
 *
 * Fills and borders are laid on the ground itself, whatever its shape: each is
 * a closed body reaching from below the ground to above it, and what the
 * ground shows inside the body is coloured (the stencil counts, per pixel, the
 * body's faces behind the ground). So a fill follows every mountain, its edge
 * is as sharp as the screen at every zoom, and nothing ever fights the ground
 * for the same depth. A border is the same with a thin box along each
 * stretch of it, as wide as asked in pixels.
 */

import type { CameraFrame } from './camera';
import { DEPTH_GLSL, EYE_GLSL, inView, overHorizon, program, setFrame, shoulderLight, type Gl, type Mat3, type Program, type Uploads } from './glCommon';
import { WGS84 } from './geodesy';
import type { ShapeMesh } from './shapeMesh';

export type Rgba = readonly [number, number, number, number];

export interface FillDraw {
  region: number;
  colour: Rgba;
  /** Metres; above 0 the region stands up as a block. */
  height?: number;
}

export interface LineDraw {
  /** Regions whose borders are drawn; null: all. */
  regions: number[] | null;
  colour: Rgba;
  /** Pixels across. */
  width: number;
}

/** How far the bodies of fills reach over and under the ground, metres: over every mountain, under the coarsest tile's sag. */
const FILL_TOP = 16_000;
const FILL_BOTTOM = -14_000;
/** The earth is flattened by this much: a shape turned to another latitude lies up to this far over or under the ground there. */
const FLAT = 22_000;

const FILL_VS = `#version 300 es
layout(location=0) in vec3 aHi;
layout(location=1) in vec3 aLo;
layout(location=2) in float aAcross;
uniform float uTop;
uniform float uBottom;
uniform float uSolid;
out float vW;
out float vHigh;
out vec3 vPos;
out vec3 vUp;
${EYE_GLSL}
void main() {
  vec3 up = upAt(aHi);
  // A block no taller than its piece of land is wide twice over: a small island stays an island, not a needle in the sky.
  float top = uSolid > 0.5 ? min(uTop, 2.0 * aAcross) : uTop;
  float h = (gl_VertexID & 1) == 0 ? top : uBottom;
  vHigh = float(1 - (gl_VertexID & 1));
  vec3 p = fromEye(aHi, aLo) + up * h;
  vec4 c = uProj * vec4(uRot * p, 1.0);
  vW = c.w;
  // Depth is written per fragment: nothing is cut off at the near or far plane.
  if (uSolid < 0.5) c.z = 0.0;
  gl_Position = c;
  vPos = p;
  vUp = up;
}`;

const STENCIL_FS = `#version 300 es
precision highp float;
in float vW;
${DEPTH_GLSL}
out vec4 outColour;
void main() {
  gl_FragDepth = logDepth(vW);
  outColour = vec4(0.0);
}`;

const COLOUR_FS = `#version 300 es
precision highp float;
uniform vec4 uColour;
out vec4 outColour;
void main() { outColour = uColour; }`;

const BLOCK_FS = `#version 300 es
precision highp float;
in float vW;
in vec3 vPos;
in vec3 vUp;
in float vHigh;
uniform vec4 uColour;
uniform vec3 uLight;
${DEPTH_GLSL}
out vec4 outColour;
void main() {
  gl_FragDepth = logDepth(vW);
  vec3 up = normalize(vUp);
  vec3 n = normalize(cross(dFdx(vPos), dFdy(vPos)));
  if (dot(n, vPos) > 0.0) n = -n;
  // The top is lit as the round ground, not triangle by triangle.
  float top = step(0.6, dot(n, up));
  n = mix(n, up, top);
  float l = 0.5 + 0.5 * dot(n, uLight);
  // A coast turns this way and that at every step: its walls differ only gently, or they fall apart into slats. Darker towards the foot.
  float wall = (0.5 + 0.22 * l) * mix(0.62, 1.0, vHigh);
  outColour = vec4(uColour.rgb * mix(wall, 0.62 + 0.38 * l, top), uColour.a);
}`;

const LINE_VS = `#version 300 es
layout(location=0) in vec3 aHi0;
layout(location=1) in vec3 aLo0;
layout(location=2) in vec3 aHi1;
layout(location=3) in vec3 aLo1;
uniform float uTop;
uniform float uBottom;
uniform float uHalfPx;
out float vW;
${EYE_GLSL}
void main() {
  vec3 a = fromEye(aHi0, aLo0);
  vec3 b = fromEye(aHi1, aLo1);
  // The box's corner: which end, which side, top or bottom.
  float end = float(gl_VertexID & 1);
  float side = float((gl_VertexID >> 1) & 1) * 2.0 - 1.0;
  float over = float((gl_VertexID >> 2) & 1);
  vec3 p = mix(a, b, end);
  vec3 up = upAt(mix(aHi0, aHi1, end));
  vec3 d = b - a;
  float l = length(d);
  vec3 along = l > 1e-3 ? d / l : vec3(1.0, 0.0, 0.0);
  vec3 right = normalize(cross(along, up));
  float half_ = uHalfPx * max(length(p), 1.0) / uPixelScale;
  // Both ends a little longer, so bends leave no gap.
  p += right * side * half_ + along * (end * 2.0 - 1.0) * half_ * 0.6 + up * mix(uBottom, uTop, over);
  vec4 c = uProj * vec4(uRot * p, 1.0);
  vW = c.w;
  c.z = 0.0;
  gl_Position = c;
}`;

const SCREEN_VS = `#version 300 es
void main() { gl_Position = vec4(vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0, 0.0, 1.0); }`;

/** A box of 8 corners (bit 0 end, bit 1 side, bit 2 top), faces turned outwards. */
const BOX = [0, 4, 1, 1, 4, 5, 2, 3, 6, 3, 7, 6, 0, 2, 4, 2, 6, 4, 1, 5, 3, 3, 5, 7, 4, 6, 5, 5, 6, 7, 0, 1, 2, 1, 3, 2];

interface GpuShapes {
  mesh: Omit<ShapeMesh, 'vertices' | 'across' | 'indices' | 'lines'>;
  fillVao: WebGLVertexArrayObject;
  lineVao: WebGLVertexArrayObject;
  lineBuf: WebGLBuffer;
  buffers: WebGLBuffer[];
  waiting: number;
  bytes: number;
}

export class ShapesGl {
  private readonly fill: Program;
  private readonly cover: Program;
  private readonly block: Program;
  private readonly line: Program;
  private readonly screen: Program;
  private readonly boxBuf: WebGLBuffer;
  private readonly multi: WEBGL_multi_draw | null;
  private readonly sets = new Map<string, GpuShapes>();
  bytes = 0;
  /** Border segments and fills of the last frame, for the probe. */
  drawn = { segments: 0, fills: 0 };

  constructor(
    private readonly gl: Gl,
    private readonly uploads: Uploads,
  ) {
    this.multi = gl.getExtension('WEBGL_multi_draw');
    this.fill = program(gl, FILL_VS, STENCIL_FS);
    this.cover = program(gl, FILL_VS, COLOUR_FS);
    this.block = program(gl, FILL_VS, BLOCK_FS);
    this.line = program(gl, LINE_VS, STENCIL_FS);
    this.screen = program(gl, SCREEN_VS, COLOUR_FS);
    this.boxBuf = gl.createBuffer()!;
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.boxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint8Array(BOX), gl.STATIC_DRAW);
  }

  /** Takes a set of shapes up, a slice a frame; it is drawn once all of it is there. */
  set(id: string, m: ShapeMesh | null): void {
    const gl = this.gl;
    const old = this.sets.get(id);
    if (old) {
      for (const b of old.buffers) {
        this.uploads.drop(b);
        gl.deleteBuffer(b);
      }
      gl.deleteVertexArray(old.fillVao);
      gl.deleteVertexArray(old.lineVao);
      this.bytes -= old.bytes;
      this.sets.delete(id);
    }
    if (!m) return;
    const s: GpuShapes = {
      mesh: { ranges: m.ranges, lineRanges: m.lineRanges, bounds: m.bounds },
      fillVao: gl.createVertexArray()!,
      lineVao: gl.createVertexArray()!,
      lineBuf: null as unknown as WebGLBuffer,
      buffers: [],
      waiting: 4,
      bytes: m.vertices.byteLength + m.across.byteLength + m.indices.byteLength + m.lines.byteLength,
    };
    const up = () => void s.waiting--;
    const vb = this.uploads.add(gl.ARRAY_BUFFER, m.vertices, up);
    const ib = this.uploads.add(gl.ELEMENT_ARRAY_BUFFER, m.indices, up);
    s.lineBuf = this.uploads.add(gl.ARRAY_BUFFER, m.lines, up);
    const ab = this.uploads.add(gl.ARRAY_BUFFER, m.across, up);
    s.buffers.push(vb, ab, ib, s.lineBuf);
    gl.bindVertexArray(s.fillVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    for (const [loc, off] of [[0, 0], [1, 12]]) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 24, off);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, ab);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 4, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bindVertexArray(s.lineVao);
    for (let loc = 0; loc < 4; loc++) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.boxBuf);
    gl.bindVertexArray(null);
    this.bytes += s.bytes;
    this.sets.set(id, s);
  }

  /** Lines alone (the edges of a counted area), few enough to go up at once. */
  setLines(id: string, lines: Float32Array): void {
    const gl = this.gl;
    let s = this.sets.get(id);
    if (!s) {
      s = { mesh: { ranges: new Uint32Array(2), lineRanges: new Uint32Array(2), bounds: Float64Array.of(0, 0, 1, Math.PI) }, fillVao: gl.createVertexArray()!, lineVao: gl.createVertexArray()!, lineBuf: gl.createBuffer()!, buffers: [], waiting: 0, bytes: 0 };
      s.buffers.push(s.lineBuf);
      gl.bindVertexArray(s.lineVao);
      for (let loc = 0; loc < 4; loc++) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribDivisor(loc, 1);
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.boxBuf);
      gl.bindVertexArray(null);
      this.sets.set(id, s);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, s.lineBuf);
    gl.bufferData(gl.ARRAY_BUFFER, lines, gl.DYNAMIC_DRAW);
    s.mesh.lineRanges[1] = lines.length / 12;
  }

  has(id: string): boolean {
    return this.sets.has(id);
  }
  ready(id: string): boolean {
    return this.sets.get(id)?.waiting === 0;
  }

  private visible(f: CameraFrame, s: GpuShapes, r: number, top: number): boolean {
    const b = s.mesh.bounds;
    if (!overHorizon(f.eye, b, r * 4, b[r * 4 + 3], top)) return false;
    const reach = 2 * WGS84.a * Math.sin(Math.min(Math.PI, b[r * 4 + 3]) / 2) + Math.max(top, 25_000);
    return inView(f, b[r * 4] * WGS84.a, b[r * 4 + 1] * WGS84.a, b[r * 4 + 2] * WGS84.a, reach);
  }

  private begin(): void {
    const gl = this.gl;
    gl.enable(gl.STENCIL_TEST);
    gl.stencilMask(0xff);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }
  private end(): void {
    const gl = this.gl;
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.colorMask(true, true, true, true);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.bindVertexArray(null);
  }
  /** Counts the faces behind the ground: what is left is inside. */
  private counting(): void {
    const gl = this.gl;
    gl.colorMask(false, false, false, false);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.stencilFunc(gl.ALWAYS, 0, 0xff);
    gl.stencilOpSeparate(gl.FRONT, gl.KEEP, gl.DECR_WRAP, gl.KEEP);
    gl.stencilOpSeparate(gl.BACK, gl.KEEP, gl.INCR_WRAP, gl.KEEP);
  }
  /** Colours what is inside, and clears the count behind it. */
  private covering(): void {
    const gl = this.gl;
    gl.colorMask(true, true, true, true);
    gl.disable(gl.DEPTH_TEST);
    gl.stencilFunc(gl.NOTEQUAL, 0, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.ZERO);
  }

  /** Lays fills on the ground drawn so far. */
  fills(f: CameraFrame, id: string, list: FillDraw[], model: Mat3 | null = null): void {
    const s = this.sets.get(id);
    if (!s || s.waiting || !list.length) return;
    const gl = this.gl;
    this.begin();
    gl.bindVertexArray(s.fillVao);
    for (const p of [this.fill, this.cover]) {
      gl.useProgram(p.p);
      setFrame(gl, p.u, f, model);
      gl.uniform1f(p.u.uTop, FILL_TOP + (model ? FLAT : 0));
      gl.uniform1f(p.u.uBottom, FILL_BOTTOM - (model ? FLAT : 0));
      gl.uniform1f(p.u.uSolid, 0);
    }
    const seen = list.filter((d) => d.colour[3] > 0 && (model || this.visible(f, s, d.region, 25_000)));
    // Neighbours in the list of one colour go together: regions of a set never overlap.
    for (let i = 0; i < seen.length; ) {
      const c = seen[i].colour;
      let e = i + 1;
      while (e < seen.length && seen[e].colour.every((v, k) => v === c[k])) e++;
      const some = seen.slice(i, e);
      i = e;
      gl.useProgram(this.fill.p);
      this.counting();
      this.many(s, some);
      gl.useProgram(this.cover.p);
      this.covering();
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.FRONT);
      gl.uniform4f(this.cover.u.uColour, c[0], c[1], c[2], c[3]);
      this.many(s, some);
      this.drawn.fills += some.length;
    }
    this.end();
  }

  /** Several regions in one call where the browser can. */
  private many(s: GpuShapes, list: FillDraw[]): void {
    const gl = this.gl;
    const r = s.mesh.ranges;
    if (this.multi && list.length > 1) {
      const counts = Int32Array.from(list, (d) => r[d.region * 2 + 1]);
      const firsts = Int32Array.from(list, (d) => r[d.region * 2] * 4);
      this.multi.multiDrawElementsWEBGL(gl.TRIANGLES, counts, 0, gl.UNSIGNED_INT, firsts, 0, list.length);
    } else for (const d of list) gl.drawElements(gl.TRIANGLES, r[d.region * 2 + 1], gl.UNSIGNED_INT, r[d.region * 2] * 4);
  }

  /** Lays borders on the ground drawn so far, between the heights the drawn ground has. */
  lines(f: CameraFrame, id: string, d: LineDraw, low: number, high: number, model: Mat3 | null = null): void {
    const s = this.sets.get(id);
    if (!s || s.waiting || d.colour[3] <= 0) return;
    const gl = this.gl;
    this.begin();
    gl.useProgram(this.line.p);
    setFrame(gl, this.line.u, f, model);
    gl.uniform1f(this.line.u.uTop, high + (model ? FLAT : 0));
    gl.uniform1f(this.line.u.uBottom, low - (model ? FLAT : 0));
    gl.uniform1f(this.line.u.uHalfPx, d.width / 2);
    this.counting();
    gl.bindVertexArray(s.lineVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.lineBuf);
    const run = (first: number, n: number) => {
      if (!n) return;
      for (let loc = 0; loc < 4; loc++) gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 48, first * 48 + loc * 12);
      gl.drawElementsInstanced(gl.TRIANGLES, 36, gl.UNSIGNED_BYTE, 0, n);
      this.drawn.segments += n;
    };
    // Neighbours in the file that are both seen go in one draw.
    let first = 0;
    let n = 0;
    const count = d.regions ? d.regions.length : s.mesh.ranges.length / 2;
    for (let i = 0; i < count; i++) {
      const r = d.regions ? d.regions[i] : i;
      if (!model && !this.visible(f, s, r, 25_000)) continue;
      const a = s.mesh.lineRanges[r * 2];
      const c = s.mesh.lineRanges[r * 2 + 1];
      if (n && first + n === a) n += c;
      else {
        run(first, n);
        first = a;
        n = c;
      }
    }
    run(first, n);
    gl.bindVertexArray(null);
    gl.useProgram(this.screen.p);
    this.covering();
    gl.disable(gl.CULL_FACE);
    gl.uniform4f(this.screen.u.uColour, d.colour[0], d.colour[1], d.colour[2], d.colour[3]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.end();
  }

  /** Regions as raised blocks, standing in the scene like buildings. */
  blocks(f: CameraFrame, id: string, list: FillDraw[]): void {
    const s = this.sets.get(id);
    if (!s || s.waiting) return;
    const up = list.filter((d) => (d.height ?? 0) > 0 && d.colour[3] > 0 && this.visible(f, s, d.region, d.height!));
    if (!up.length) return;
    const gl = this.gl;
    gl.useProgram(this.block.p);
    setFrame(gl, this.block.u, f);
    const l = shoulderLight(f);
    gl.uniform3f(this.block.u.uLight, l[0], l[1], l[2]);
    gl.uniform1f(this.block.u.uBottom, FILL_BOTTOM);
    gl.uniform1f(this.block.u.uSolid, 1);
    gl.bindVertexArray(s.fillVao);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    const draw = (d: FillDraw) => {
      gl.uniform1f(this.block.u.uTop, d.height!);
      gl.uniform4f(this.block.u.uColour, d.colour[0], d.colour[1], d.colour[2], d.colour[3]);
      gl.drawElements(gl.TRIANGLES, s.mesh.ranges[d.region * 2 + 1], gl.UNSIGNED_INT, s.mesh.ranges[d.region * 2] * 4);
    };
    const clear = up.some((d) => d.colour[3] < 1);
    if (clear) {
      // See-through: the front faces' depth first, then their colour once, so no inner side shows.
      gl.colorMask(false, false, false, false);
      up.forEach(draw);
      gl.colorMask(true, true, true, true);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }
    up.forEach(draw);
    this.drawn.fills += up.length;
    this.end();
  }

  dispose(): void {
    const gl = this.gl;
    for (const id of [...this.sets.keys()]) this.set(id, null);
    for (const p of [this.fill, this.cover, this.block, this.line, this.screen]) gl.deleteProgram(p.p);
    gl.deleteBuffer(this.boxBuf);
  }
}
