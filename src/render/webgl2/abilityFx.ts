/** Abilities' areas and effects in WebGL2 (`abilityFxShaders.ts`): one instanced draw under the units, one over them. */

import type { AbilityFxDraw } from '../abilityFx';
import { FX_FLOATS, FX_UNIFORM_FLOATS, fxGlslFs, fxGlslVs, fxUniforms } from '../abilityFxShaders';
import type { FrameParams } from '../types';
import { compileProgram, UniformCache } from './glutil';

interface Side {
  prog: WebGLProgram;
  u: UniformCache;
  vao: WebGLVertexArrayObject;
  buf: WebGLBuffer;
  capacity: number;
}

export class GlAbilityFx {
  private readonly ground: Side;
  private readonly air: Side;
  private readonly staging = new Float32Array(FX_UNIFORM_FLOATS);

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.ground = this.side(false);
    this.air = this.side(true);
  }

  private side(over: boolean): Side {
    const gl = this.gl;
    const prog = compileProgram(gl, fxGlslVs(over), fxGlslFs(over), over ? "abilities' effects" : "abilities' ground");
    const vao = gl.createVertexArray()!;
    const buf = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    for (let i = 0; i < FX_FLOATS / 4; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, FX_FLOATS * 4, i * 16);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.bindVertexArray(null);
    return { prog, u: new UniformCache(gl, prog), vao, buf, capacity: 0 };
  }

  /** `over` false: the ground, right after the level and before the units; true: the effects, among what is see-through. */
  draw(params: FrameParams, fx: AbilityFxDraw, over: boolean): void {
    const gl = this.gl;
    const count = over ? fx.airCount : fx.groundCount;
    if (!count) return;
    const s = over ? this.air : this.ground;
    const data = over ? fx.air : fx.ground;
    const n = count * FX_FLOATS;
    gl.bindBuffer(gl.ARRAY_BUFFER, s.buf);
    if (s.capacity < n) {
      s.capacity = data.length;
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    } else gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n);
    const v = fxUniforms(params, this.staging);
    gl.useProgram(s.prog);
    s.u.mat4('uViewProj', params.viewProjRel);
    s.u.f4('uScale', v[16], v[17], 0, 0);
    s.u.f4('uEye', v[20], v[21], v[22], 0);
    s.u.f4('uForward', v[24], v[25], v[26], 0);
    if (!over) gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(s.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
  }

  dispose(): void {
    for (const s of [this.ground, this.air]) {
      this.gl.deleteBuffer(s.buf);
      this.gl.deleteVertexArray(s.vao);
      this.gl.deleteProgram(s.prog);
    }
  }
}
