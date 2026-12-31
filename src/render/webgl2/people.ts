/** The people behind walls (`peopleThrough.ts`) on WebGL2: an instance a person. */

import { compileProgram, UniformCache } from './glutil';
import { PEOPLE_BLOB_FS, PEOPLE_BLOB_VS, PERSON_STRIDE, VERTS_A_PERSON } from '../peopleThrough';

export class GlPeople {
  private readonly prog: WebGLProgram;
  private readonly u: UniformCache;
  private readonly vao: WebGLVertexArrayObject;
  private readonly buffer: WebGLBuffer;
  private capacity = 0;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.prog = compileProgram(gl, PEOPLE_BLOB_VS, PEOPLE_BLOB_FS, 'people');
    this.u = new UniformCache(gl, this.prog);
    this.vao = gl.createVertexArray()!;
    this.buffer = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    for (let k = 0; k < 2; k++) {
      gl.enableVertexAttribArray(k);
      gl.vertexAttribPointer(k, 4, gl.FLOAT, false, PERSON_STRIDE * 4, k * 16);
      gl.vertexAttribDivisor(k, 1);
    }
    gl.bindVertexArray(null);
  }

  /** Without depth, blended; the scene's own state is back as it was after. */
  draw(data: Float32Array, count: number, viewProjRel: Float32Array, camera: ArrayLike<number>): void {
    if (!count) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    if (this.capacity < count) {
      this.capacity = count * 2;
      gl.bufferData(gl.ARRAY_BUFFER, this.capacity * PERSON_STRIDE * 4, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * PERSON_STRIDE);
    gl.useProgram(this.prog);
    this.u.view(viewProjRel, camera);
    this.u.f3('uCameraPos', camera[0], camera[1], camera[2]);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, VERTS_A_PERSON, count);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
  }

  dispose(): void {
    this.gl.deleteBuffer(this.buffer);
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteProgram(this.prog);
  }
}
