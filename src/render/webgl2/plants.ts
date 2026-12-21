import { frustumPlanes } from '../worldTiles';
import { PLANT_FLOATS, PLANT_GLSL_VS, PLANT_UPLOAD_BYTES, PlantPlan, plantPixels, plantShapes, type LevelPlants } from '../plants';
import type { FrameParams } from '../types';
import { compileProgram, UniformCache } from './glutil';
import { MESH_FS } from './shaders';

/**
 * A level's plants on WebGL2 (`../plants.ts`); the WebGPU renderer's `plants.ts` does the same. The shapes in one
 * vertex, colour and index buffer, the trees in one instance buffer written a slice a frame when the level arrives,
 * then per frame the patches in view (`PlantPlan`) as instanced draws. WebGL2 has no first instance, so each draw
 * points the tree attributes at its run. `prog` takes the level mesh's uniforms (`MESH_FS`); the caller sets them.
 */
export class GlPlants {
  readonly prog: WebGLProgram;
  readonly u: UniformCache;
  private readonly vao: WebGLVertexArrayObject;
  private readonly shapeBuf: WebGLBuffer;
  private readonly colourBuf: WebGLBuffer;
  private readonly indexBuf: WebGLBuffer;
  private readonly treeBuf: WebGLBuffer;
  private plants: LevelPlants | null = null;
  private spans: Uint32Array = new Uint32Array(0);
  private kindAt: Uint32Array = new Uint32Array(0);
  /** Instance bytes written so far; the plants are drawn once all are. */
  private written = 0;
  private readonly planner = new PlantPlan();
  private readonly planes = new Float32Array(20);
  bytes = 0;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.prog = compileProgram(gl, PLANT_GLSL_VS, MESH_FS, 'plants');
    this.u = new UniformCache(gl, this.prog);
    this.vao = gl.createVertexArray()!;
    this.shapeBuf = gl.createBuffer()!;
    this.colourBuf = gl.createBuffer()!;
    this.indexBuf = gl.createBuffer()!;
    this.treeBuf = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.shapeBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colourBuf);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 12, 0);
    for (const l of [5, 6, 7]) {
      gl.enableVertexAttribArray(l);
      gl.vertexAttribDivisor(l, 1);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuf);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  /** The level's plants (or none): the shapes at once, the trees' buffer made empty and filled by `pump`. */
  set(plants: LevelPlants | null): void {
    if (plants === this.plants) return;
    const gl = this.gl;
    this.plants = plants;
    this.written = 0;
    this.bytes = 0;
    if (!plants || !plants.count) {
      this.plants = null;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.treeBuf);
      gl.bufferData(gl.ARRAY_BUFFER, 4, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      return;
    }
    const s = plantShapes(plants);
    this.spans = s.spans;
    this.kindAt = s.kindAt;
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.shapeBuf);
    gl.bufferData(gl.ARRAY_BUFFER, s.vertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colourBuf);
    gl.bufferData(gl.ARRAY_BUFFER, s.colours, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, s.indices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.treeBuf);
    gl.bufferData(gl.ARRAY_BUFFER, plants.instances.byteLength, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.bytes = plants.instances.byteLength + s.vertices.byteLength + s.colours.byteLength + s.indices.byteLength;
  }

  /** Whether trees are still to be written (another frame is wanted). */
  get pending(): boolean {
    return !!this.plants && this.written < this.plants.instances.byteLength;
  }

  /** Writes the next slice of the trees, `PLANT_UPLOAD_BYTES` at most. */
  pump(): void {
    const p = this.plants;
    if (!p || this.written >= p.instances.byteLength) return;
    const gl = this.gl;
    const n = Math.min(PLANT_UPLOAD_BYTES, p.instances.byteLength - this.written);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.treeBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, this.written, p.instances, this.written / 4, n / 4);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.written += n;
  }

  /** This frame's runs; the draws and trees of the last plan, for the counts. */
  plan(params: FrameParams, bias = 1): PlantPlan | null {
    const p = this.plants;
    if (!p || this.pending) return null;
    frustumPlanes(params.viewProj, this.planes);
    this.planner.plan(p, this.planes, { camera: params.cameraPos, ...plantPixels(params.proj, params.height, params.perspective), bias });
    return this.planner;
  }

  /** Draws `plan` with `prog` in use and its uniforms set. */
  draw(plan: PlantPlan): void {
    if (!plan.draws) return;
    const gl = this.gl;
    const stride = PLANT_FLOATS * 4;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.treeBuf);
    const l = plan.list;
    for (let i = 0; i < plan.draws; i++) {
      const kind = l[i * 4];
      const shape = l[i * 4 + 1];
      const first = l[i * 4 + 2];
      const n = l[i * 4 + 3];
      const at = first * stride;
      gl.vertexAttribPointer(5, 4, gl.FLOAT, false, stride, at);
      gl.vertexAttribPointer(6, 4, gl.FLOAT, false, stride, at + 16);
      gl.vertexAttribPointer(7, 4, gl.FLOAT, false, stride, at + 32);
      const o = (this.kindAt[kind] + shape) * 2;
      gl.drawElementsInstanced(gl.TRIANGLES, this.spans[o + 1], gl.UNSIGNED_INT, this.spans[o] * 4, n);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.gl;
    for (const b of [this.shapeBuf, this.colourBuf, this.indexBuf, this.treeBuf]) gl.deleteBuffer(b);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.prog);
  }
}
