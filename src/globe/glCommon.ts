/**
 * What the World map's extra layers share on the GPU (columns, countries,
 * traffic, the sky): compiling, positions relative to the eye from a high and
 * a low float, the logarithmic depth of `gl.ts`, and uploads spread over
 * frames.
 */

import type { CameraFrame } from './camera';
import type { Vec3d } from './geodesy';

export type Gl = WebGL2RenderingContext;

export function compile(gl: Gl, vs: string, fs: string): WebGLProgram {
  const p = gl.createProgram()!;
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`globe shader: ${gl.getShaderInfoLog(s) ?? ''}`);
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`globe program: ${gl.getProgramInfoLog(p) ?? ''}`);
  return p;
}

/** A program and its uniforms by name. */
export interface Program {
  p: WebGLProgram;
  u: Record<string, WebGLUniformLocation | null>;
}

export function program(gl: Gl, vs: string, fs: string): Program {
  const p = compile(gl, vs, fs);
  const u: Program['u'] = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
  for (let i = 0; i < n; i++) {
    const name = gl.getActiveUniform(p, i)!.name.replace(/\[0\]$/, '');
    u[name] = gl.getUniformLocation(p, name);
  }
  return { p, u };
}

/** A 3x3 matrix, column-major, in double. */
export type Mat3 = readonly [number, number, number, number, number, number, number, number, number];

/** Vertex shader: the eye, the view, and a point from its two halves. */
export const EYE_GLSL = `
uniform vec3 uEyeHi;
uniform vec3 uEyeLo;
uniform mat3 uRot;
uniform mat4 uProj;
uniform float uPixelScale;
vec3 fromEye(vec3 hi, vec3 lo) { return (hi - uEyeHi) + (lo - uEyeLo); }
// The ellipsoid's normal at a point on or near it.
vec3 upAt(vec3 p) { return normalize(vec3(p.xy, p.z * 1.0067394967)); }
`;

/** Fragment shader: the same logarithmic depth as the ground's. */
export const DEPTH_GLSL = `
uniform float uLogC;
float logDepth(float w) { return log2(max(1e-6, 1.0 + w)) * uLogC; }
`;

const inverse = (m: Mat3): Mat3 => {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = f * g - d * i;
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A / det, (c * h - b * i) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, (c * d - a * f) / det, C / det, (b * g - a * h) / det, (a * e - b * d) / det];
};
const times = (m: Mat3, v: Vec3d): Vec3d => [m[0] * v[0] + m[3] * v[1] + m[6] * v[2], m[1] * v[0] + m[4] * v[1] + m[7] * v[2], m[2] * v[0] + m[5] * v[1] + m[8] * v[2]];

/** Sets the frame's uniforms; `model` moves the drawn thing over the earth (`src/globe/compare.ts`). */
export function setFrame(gl: Gl, u: Program['u'], f: CameraFrame, model: Mat3 | null = null): void {
  const eye = model ? times(inverse(model), f.eye) : f.eye;
  const hi = eye.map(Math.fround);
  gl.uniform3f(u.uEyeHi, hi[0], hi[1], hi[2]);
  gl.uniform3f(u.uEyeLo, eye[0] - hi[0], eye[1] - hi[1], eye[2] - hi[2]);
  const R = f.rotation;
  const r = [R[0], R[1], R[2], R[4], R[5], R[6], R[8], R[9], R[10]];
  if (model) {
    const m = r.slice();
    for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) r[c * 3 + k] = m[k] * model[c * 3] + m[3 + k] * model[c * 3 + 1] + m[6 + k] * model[c * 3 + 2];
  }
  gl.uniformMatrix3fv(u.uRot, false, new Float32Array(r));
  gl.uniformMatrix4fv(u.uProj, false, f.proj);
  if (u.uPixelScale) gl.uniform1f(u.uPixelScale, f.pixelScale);
  if (u.uLogC) gl.uniform1f(u.uLogC, 1 / Math.log2(f.far + 1));
}

/** The light from over the viewer's shoulder (as the ground's). */
export function shoulderLight(f: CameraFrame): Vec3d {
  const l: Vec3d = [0, 0, 0];
  for (let i = 0; i < 3; i++) l[i] = f.up[i] * 0.6 - f.forward[i] * 0.5 + f.right[i] * 0.35;
  const n = Math.hypot(l[0], l[1], l[2]);
  return [l[0] / n, l[1] / n, l[2] / n];
}

/**
 * Fills buffers a slice a frame, so a large layer never holds one up. A job's
 * `done` runs once all its slices are up.
 */
export class Uploads {
  private jobs: Array<{ target: number; buffer: WebGLBuffer; data: Float32Array | Uint32Array; at: number; done: () => void }> = [];
  constructor(private readonly gl: Gl) {}

  /** A buffer of the data's size, filled over the coming frames. */
  add(target: number, data: Float32Array | Uint32Array, done: () => void = () => undefined): WebGLBuffer {
    const gl = this.gl;
    const buffer = gl.createBuffer()!;
    gl.bindVertexArray(null);
    gl.bindBuffer(target, buffer);
    gl.bufferData(target, data.byteLength, gl.STATIC_DRAW);
    this.jobs.push({ target, buffer, data, at: 0, done });
    return buffer;
  }

  /** Forgets a buffer still being filled. */
  drop(buffer: WebGLBuffer | null): void {
    this.jobs = this.jobs.filter((j) => j.buffer !== buffer);
  }

  get busy(): boolean {
    return this.jobs.length > 0;
  }

  /** Moves up to `bytes` on; returns how many went. */
  pump(bytes: number): number {
    const gl = this.gl;
    let went = 0;
    while (this.jobs.length && went < bytes) {
      const j = this.jobs[0];
      const n = Math.min(j.data.length - j.at, Math.ceil((bytes - went) / 4));
      if (n > 0) {
        gl.bindVertexArray(null);
        gl.bindBuffer(j.target, j.buffer);
        gl.bufferSubData(j.target, j.at * 4, j.data, j.at, n);
        j.at += n;
        went += n * 4;
      }
      if (j.at >= j.data.length) {
        this.jobs.shift();
        j.done();
      }
    }
    return went;
  }
}

/** Whether something round `dir` (unit, from the earth's middle), reaching `angle` round it and `height` above the ground, can be seen past the horizon. */
export function overHorizon(eye: Vec3d, dir: ArrayLike<number>, at: number, angle: number, height: number, radius = 6_356_752): boolean {
  const r = Math.hypot(eye[0], eye[1], eye[2]);
  const c = (eye[0] * dir[at] + eye[1] * dir[at + 1] + eye[2] * dir[at + 2]) / r;
  const a = Math.acos(Math.max(-1, Math.min(1, c)));
  const seen = Math.acos(Math.min(1, radius / Math.max(r, radius))) + Math.acos(radius / (radius + Math.max(0, height)));
  return a - angle <= seen + 1e-4;
}

/** Whether a ball touches the view. */
export function inView(f: CameraFrame, x: number, y: number, z: number, radius: number): boolean {
  for (const p of f.planes) if (p[0] * x + p[1] * y + p[2] * z + p[3] < -radius) return false;
  return true;
}
