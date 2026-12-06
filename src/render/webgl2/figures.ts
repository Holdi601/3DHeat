/**
 * Instanced figures for the WebGL2 renderer: each figure mesh uploaded once
 * (keyed by its id, a slice a frame), each frame's instances in one buffer, one instanced draw
 * a mesh. Drawn where the CPU-placed figure triangles were, with the same
 * blending and depth writes.
 */

import type { FigureBatch, FigureMesh } from '../../figures/instances';
import { INSTANCE_STRIDE, MESH_STRIDE } from '../../figures/instances';
import { markResident, nextToUpload, playbackStarting, setMeshUploader, uploadsWaiting } from '../../figures/residency';

/** Figure mesh bytes written in one frame at most (a megabyte is about a millisecond); less while playback starts. */
const MESH_BYTES_PER_FRAME = 1024 * 1024;
const MESH_BYTES_STARTING = 256 * 1024;
import { figureGlslFs, figureGlslVs, seeThrough } from '../figureShaders';
import { compileProgram, UniformCache } from './glutil';

interface MeshGl {
  buf: WebGLBuffer;
  vao: WebGLVertexArrayObject;
  count: number;
  /** Whether any of it is see-through (a propeller's disc, a canopy): drawn again in the see-through pass. */
  see: boolean;
  /** The frame it was last drawn, to free meshes nobody draws any more. */
  used: number;
}

export class GlFigures {
  private readonly prog: WebGLProgram;
  private readonly u: UniformCache;
  private readonly meshes = new Map<number, MeshGl>();
  private readonly instances: WebGLBuffer;
  private capacity = 0;
  private staging = new Float32Array(0);
  private frame = 0;
  private readonly seeBatches: FigureBatch[] = [];

  /**
   * `uploader`: the renderer's own, which takes the meshes asked for ahead of their draw (`figures/residency.ts`);
   * not one made only to start its program linking.
   */
  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly uploader = false,
  ) {
    this.prog = compileProgram(gl, figureGlslVs(), figureGlslFs(), 'figures');
    this.u = new UniformCache(gl, this.prog);
    const b = gl.createBuffer();
    if (!b) throw new Error('createBuffer failed (figure instances)');
    this.instances = b;
    if (uploader) setMeshUploader(true);
  }

  /** Mesh bytes written this frame (`pump` starts the count); see `meshFor`. */
  private uploadedBytes = 0;
  private budget = MESH_BYTES_PER_FRAME;
  /** Meshes part way to the GPU, by id: written a slice a frame, drawn once whole. */
  private readonly partial = new Map<number, { mesh: FigureMesh; buf: WebGLBuffer; at: number; see: boolean }>();

  /**
   * A mesh's buffer, written a megabyte or so a frame at most and null until it is whole (as `webgpu/figures.ts`):
   * a jump in time brings a dozen new figures on screen, and a game model's meshes are megabytes. A mesh not whole
   * yet is drawn from the frame it is; meshes asked for ahead of their first draw (`figures/residency.ts`) take
   * what a frame's draws leave.
   */
  private meshFor(mesh: FigureMesh): MeshGl | null {
    const m = this.meshes.get(mesh.id);
    if (m) return m;
    let u = this.partial.get(mesh.id);
    if (!u) {
      if (this.uploadedBytes >= this.budget) return null;
      const gl = this.gl;
      const buf = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, Math.max(16, mesh.data.byteLength), gl.STATIC_DRAW);
      u = { mesh, buf, at: 0, see: false };
      this.partial.set(mesh.id, u);
    }
    return this.write(u);
  }

  /** Writes what this frame's budget allows of an upload; the mesh once it is whole, else null. */
  private write(u: { mesh: FigureMesh; buf: WebGLBuffer; at: number; see: boolean }): MeshGl | null {
    const gl = this.gl;
    const d = u.mesh.data;
    const room = this.budget - this.uploadedBytes;
    if (room <= 0) return null;
    // Whole vertices, so the see-through test reads each one once.
    const V = MESH_STRIDE * 4;
    const n = Math.min(d.byteLength - u.at, Math.max(V, Math.floor(room / V) * V));
    if (n > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, u.buf);
      gl.bufferSubData(gl.ARRAY_BUFFER, u.at, d, u.at / 4, n / 4);
      u.see ||= seeThrough(d.subarray(u.at / 4, (u.at + n) / 4));
      u.at += n;
      this.uploadedBytes += n;
    }
    if (u.at < d.byteLength) return null;
    this.partial.delete(u.mesh.id);
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, u.buf);
    const S = MESH_STRIDE * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, S, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, S, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, S, 28);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, S, 44);
    // How each vertex moves: turret and gun (`figures/instances.ts`).
    for (let k = 0; k < 3; k++) {
      gl.enableVertexAttribArray(8 + k);
      gl.vertexAttribPointer(8 + k, 4, gl.FLOAT, false, S, 48 + k * 16);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    for (let k = 0; k < 4; k++) {
      gl.enableVertexAttribArray(4 + k);
      gl.vertexAttribDivisor(4 + k, 1);
    }
    gl.bindVertexArray(null);
    const m: MeshGl = { buf: u.buf, vao, count: u.mesh.count, see: u.see, used: this.frame };
    this.meshes.set(u.mesh.id, m);
    if (this.uploader) markResident(u.mesh.id, true);
    return m;
  }

  /** Whether meshes are on their way (`pump` carries them on). */
  get uploading(): boolean {
    return this.partial.size > 0 || (this.uploader && uploadsWaiting() > 0);
  }

  /**
   * A frame's start: the budget counted afresh, uploads under way carried on, then meshes asked for ahead of their
   * draw (`makeResident`) started, while the budget lasts.
   */
  pump(): void {
    this.uploadedBytes = 0;
    const starting = playbackStarting();
    this.budget = starting ? MESH_BYTES_STARTING : MESH_BYTES_PER_FRAME;
    for (const u of this.partial.values()) {
      if (this.uploadedBytes >= this.budget) return;
      this.write(u);
    }
    if (starting || !this.uploader) return;
    while (this.uploadedBytes < this.budget) {
      const mesh = nextToUpload();
      if (!mesh) return;
      this.meshFor(mesh);
    }
  }

  /**
   * Draws `batches`. With `origin`, their positions are absolute and are moved
   * relative to it here, for a `viewProj` relative to the same point (see
   * FrameParams.viewProjRel); without, they already are.
   *
   * `pass` 1 draws their solid parts, writing depth; 2 their see-through parts
   * (only the meshes that have any), not writing it, after everything solid
   * (`SEE_THROUGH_BELOW`); 0 all of it at once.
   */
  draw(batches: FigureBatch[], viewProj: Float32Array, cameraPos: ArrayLike<number>, origin: ArrayLike<number> | null = null, pass: 0 | 1 | 2 = 0): void {
    const gl = this.gl;
    if (pass === 2) {
      const see = this.seeBatches;
      see.length = 0;
      for (const b of batches) if (b.count && this.meshes.get(b.mesh.id)?.see) see.push(b);
      if (!see.length) return;
      batches = see;
    } else this.frame++;
    let total = 0;
    for (const b of batches) total += b.count;
    if (!total) return;
    // Every batch's instances in one upload.
    const need = total * INSTANCE_STRIDE;
    if (this.staging.length < need) this.staging = new Float32Array(Math.max(need, this.staging.length * 2));
    let o = 0;
    for (const b of batches) {
      this.staging.set(b.data.subarray(0, b.count * INSTANCE_STRIDE), o);
      o += b.count * INSTANCE_STRIDE;
    }
    // Two 32-bit numbers this close subtract exactly, so nothing more is lost here.
    if (origin) {
      for (let i = 0; i < need; i += INSTANCE_STRIDE) {
        this.staging[i] -= origin[0];
        this.staging[i + 1] -= origin[1];
        this.staging[i + 2] -= origin[2];
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    if (this.capacity < need) {
      this.capacity = Math.max(need, this.capacity * 2, 1024 * INSTANCE_STRIDE);
      gl.bufferData(gl.ARRAY_BUFFER, this.capacity * 4, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.staging, 0, need);

    gl.useProgram(this.prog);
    gl.uniformMatrix4fv(this.u.loc('uViewProj'), false, viewProj);
    this.u.f3('uCameraPos', cameraPos[0], cameraPos[1], cameraPos[2]);
    this.u.f1('uFadeStart', 1e9);
    this.u.f1('uFadeEnd', 1e9 + 1);
    this.u.f1('uAlphaPass', pass);
    this.u.f1('uSpinTime', (performance.now() / 1000) % 3600);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(pass !== 2);
    const S = INSTANCE_STRIDE * 4;
    let first = 0;
    for (const b of batches) {
      if (!b.count) continue;
      const m = this.meshFor(b.mesh);
      if (!m) {
        first += b.count;
        continue;
      }
      m.used = this.frame;
      gl.bindVertexArray(m.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
      // The instance attributes point at this batch's run of the buffer.
      for (let k = 0; k < 4; k++) gl.vertexAttribPointer(4 + k, 4, gl.FLOAT, false, S, first * S + k * 16);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, m.count, b.count);
      first += b.count;
    }
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    // Meshes not drawn for a while (another dataset's figures) are let go.
    if (this.frame % 600 === 0) {
      for (const [id, m] of this.meshes) {
        if (this.frame - m.used < 600) continue;
        gl.deleteBuffer(m.buf);
        gl.deleteVertexArray(m.vao);
        this.meshes.delete(id);
        if (this.uploader) markResident(id, false);
      }
    }
  }

  dispose(): void {
    const gl = this.gl;
    for (const m of this.meshes.values()) {
      gl.deleteBuffer(m.buf);
      gl.deleteVertexArray(m.vao);
    }
    this.meshes.clear();
    for (const u of this.partial.values()) gl.deleteBuffer(u.buf);
    this.partial.clear();
    if (this.uploader) setMeshUploader(false);
    gl.deleteBuffer(this.instances);
    gl.deleteProgram(this.prog);
  }
}
