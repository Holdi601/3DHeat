/**
 * The thin blue rim of air round the earth, behind everything: how bright the
 * sky is where the line of sight passes a given height over the ground. Only
 * for looks; switched off it changes no colour of the map.
 */

import type { CameraFrame } from './camera';
import { program, type Gl, type Program } from './glCommon';
import { WGS84 } from './geodesy';

const VS = `#version 300 es
uniform mat3 uBack;
uniform vec2 uTan;
out vec3 vDir;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
  vDir = uBack * vec3(p * uTan, -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
in vec3 vDir;
// The eye in earth radii, the earth pressed to a ball.
uniform vec3 uEye;
uniform vec3 uPress;
uniform float uHigh;
out vec4 outColour;
void main() {
  vec3 d = normalize(normalize(vDir) * uPress);
  float along = dot(uEye, d);
  vec3 near = along < 0.0 ? uEye - d * along : uEye;
  float h = max(length(near) - 1.0, 0.0);
  // A bright thread right at the ground, a wide soft glow over it.
  float a = 0.95 * exp(-h / 0.0035) + 0.55 * exp(-h / 0.016);
  vec3 c = mix(vec3(0.10, 0.30, 0.95), vec3(0.55, 0.78, 1.0), exp(-h / 0.004));
  outColour = vec4(c * min(a, 1.0) * uHigh, 1.0);
}`;

export class SkyGl {
  private readonly prog: Program;
  constructor(private readonly gl: Gl) {
    this.prog = program(gl, VS, FS);
  }

  /** Over the cleared picture, before the earth. */
  draw(f: CameraFrame): void {
    const gl = this.gl;
    const u = this.prog.u;
    gl.useProgram(this.prog.p);
    const { right: r, up, forward: w } = f;
    gl.uniformMatrix3fv(u.uBack, false, new Float32Array([r[0], r[1], r[2], up[0], up[1], up[2], -w[0], -w[1], -w[2]]));
    const t = Math.tan(f.fovY / 2);
    gl.uniform2f(u.uTan, t * f.aspect, t);
    const e = [f.eye[0] / WGS84.a, f.eye[1] / WGS84.a, f.eye[2] / WGS84.b];
    gl.uniform3f(u.uEye, e[0], e[1], e[2]);
    gl.uniform3f(u.uPress, 1, 1, WGS84.a / WGS84.b);
    // Near the ground the glow fills half the view: softer there.
    const high = Math.max(0, Math.hypot(e[0], e[1], e[2]) - 1);
    gl.uniform1f(u.uHigh, 0.45 + 0.55 * Math.min(1, high / 0.05));
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindVertexArray(null);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
  }

  dispose(): void {
    this.gl.deleteProgram(this.prog.p);
  }
}
