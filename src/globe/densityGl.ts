/**
 * How busy each place is, as light: paths and grids are added up in a float
 * picture of their own (so a thousand paths over each other are a thousand
 * times one), and that is laid over the globe through a scale - logarithmic,
 * or by rank - that shows a faint route and the busiest strait together. The
 * scale is of the data, not of the picture: a colour means the same at every
 * zoom. Nothing is read back.
 */

import { program, type Gl, type Program } from './glCommon';
import { RAMP_GLSL, rampUniform, type RampId } from './ramps';

const VS = `#version 300 es
void main() { gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float;
uniform sampler2D uSum;
uniform sampler2D uTable;
uniform vec2 uLog;
uniform float uOpacity;
${RAMP_GLSL}
out vec4 outColour;
void main() {
  float v = texelFetch(uSum, ivec2(gl_FragCoord.xy), 0).r;
  if (v <= 0.0) discard;
  float x = clamp((log2(v) - uLog.x) * uLog.y, 0.0, 1.0) * ${(256 - 1).toFixed(1)};
  float i = min(floor(x), 254.0);
  float t = mix(texelFetch(uTable, ivec2(int(i), 0), 0).r, texelFetch(uTable, ivec2(int(i) + 1, 0), 0).r, x - i);
  // Below the scale's start it fades to nothing instead of ending at an edge.
  float below = clamp(1.0 + (log2(v) - uLog.x) * 0.5, 0.0, 1.0);
  float a = uOpacity * below * mix(0.42, 1.0, smoothstep(0.0, 0.4, t));
  outColour = vec4(ramp(t), a);
}`;

/** From quietest to busiest, and how the steps between are shared out. */
export interface DensityScale {
  /** Quantiles of the filled cells, 0 to 1 in even steps, rising. */
  ranks: Float32Array;
  kind: 'log' | 'rank';
  /** The picture is made of the very cells the ranks were taken from: no finer line in it is busier than they are. */
  cells?: boolean;
}

export const TABLE = 256;
const ROOM = 8;
const CELL_ROOM = 3;
/** By multiples the colours span this much at most: with more, all that is busy would look alike. */
const SPAN = 1e4;
/** The busy half of the multiples gets most of the colours: main routes stand out of a dense net, faint ones stay dark lines. */
const CONTRAST = 1.8;
/** The value in the middle of the colours. */
export const midOf = (s: DensityScale): number => {
  const [lo, hi] = scaleEnds(s);
  return s.kind === 'log' ? lo * (hi / lo) ** (0.5 ** (1 / CONTRAST)) : s.ranks[Math.round((s.ranks.length - 1) * 0.525)];
};

/** The scale's ends: nearly all cells lie between them. By multiples it spans ten thousandfold at most, so the steps stay large enough to see. */
export function scaleEnds({ ranks, kind, cells }: DensityScale): [number, number] {
  const n = ranks.length - 1;
  const at = (q: number) => ranks[Math.round(q * n)];
  // By multiples there is room above the busiest thousandth, so the busiest places still differ from each other.
  const room = kind === 'log' && at(0.5) > 0 ? Math.min(cells ? CELL_ROOM : ROOM, Math.max(1, Math.sqrt(at(0.999) / at(0.5)))) : 1;
  const hi = Math.max(at(0.999) * room, 1e-30);
  return [Math.min(Math.max(at(0.05), hi * (kind === 'log' ? 1 / SPAN : 1e-12)), hi / 4), hi];
}

/** Where a value is on the scale, 0 quietest to 1 busiest. */
export function onScale(s: DensityScale, v: number): number {
  const [lo, hi] = scaleEnds(s);
  if (!(v > lo)) return 0;
  if (v >= hi) return 1;
  if (s.kind === 'log') return (Math.log(v / lo) / Math.log(hi / lo)) ** CONTRAST;
  const r = s.ranks;
  let a = 0;
  let b = r.length - 1;
  while (a + 1 < b) {
    const m = (a + b) >> 1;
    if (r[m] <= v) a = m;
    else b = m;
  }
  const k = r[b] > r[a] ? (v - r[a]) / (r[b] - r[a]) : 0;
  return Math.max(0, Math.min(1, ((a + k) / (r.length - 1) - 0.05) / 0.949));
}

/** `onScale` in even steps of the value's logarithm. */
export function scaleTable(s: DensityScale): Float32Array {
  const [lo, hi] = scaleEnds(s);
  return Float32Array.from({ length: TABLE }, (_, i) => onScale(s, i === 0 ? lo : i === TABLE - 1 ? hi : lo * (hi / lo) ** (i / (TABLE - 1))));
}

export class DensityGl {
  private readonly prog: Program;
  private readonly vao: WebGLVertexArrayObject;
  private sum: { fbo: WebGLFramebuffer; tex: WebGLTexture; w: number; h: number } | null = null;
  private table: { tex: WebGLTexture; of: DensityScale; log: [number, number] } | null = null;
  /** Full floats add up exactly; halves only to about two thousand times the smallest. */
  readonly full: boolean;

  constructor(private readonly gl: Gl) {
    this.prog = program(gl, VS, FS);
    this.vao = gl.createVertexArray()!;
    gl.getExtension('EXT_color_buffer_float');
    this.full = !!gl.getExtension('EXT_float_blend');
  }

  /** Starts adding up: an empty picture of the view's size. */
  begin(): void {
    const gl = this.gl;
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    if (!this.sum || this.sum.w !== w || this.sum.h !== h) {
      this.dropSum();
      const tex = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, this.full ? gl.R32F : gl.R16F, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      const fbo = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      this.sum = { fbo, tex, w, h };
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sum.fbo);
    gl.viewport(0, 0, w, h);
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
  }

  /** Lays the sum over the view. */
  end(scale: DensityScale, ramp: RampId, opacity: number): void {
    const gl = this.gl;
    if (!this.table || this.table.of !== scale) {
      if (this.table) gl.deleteTexture(this.table.tex);
      const tex = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, TABLE, 1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TABLE, 1, gl.RED, gl.FLOAT, scaleTable(scale));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      const [lo, hi] = scaleEnds(scale);
      this.table = { tex, of: scale, log: [Math.log2(lo), 1 / Math.log2(hi / lo)] };
    }
    const u = this.prog.u;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.useProgram(this.prog.p);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.table.tex);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sum!.tex);
    gl.uniform1i(u.uSum, 0);
    gl.uniform1i(u.uTable, 1);
    gl.uniform2f(u.uLog, this.table.log[0], this.table.log[1]);
    gl.uniform1f(u.uOpacity, opacity);
    gl.uniform3fv(u.uRamp, rampUniform(ramp));
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.CULL_FACE);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  private dropSum(): void {
    if (!this.sum) return;
    this.gl.deleteFramebuffer(this.sum.fbo);
    this.gl.deleteTexture(this.sum.tex);
    this.sum = null;
  }

  dispose(): void {
    this.dropSum();
    if (this.table) this.gl.deleteTexture(this.table.tex);
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteProgram(this.prog.p);
  }
}
