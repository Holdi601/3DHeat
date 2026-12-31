/**
 * Instanced figures for the WebGL2 renderer: each figure mesh uploaded once
 * (keyed by its id, a slice a frame), each frame's instances in one buffer, one instanced draw
 * a mesh. Drawn where the CPU-placed figure triangles were, with the same
 * blending and depth writes.
 */

import { spinSeconds } from '../spinClock';
import type { FigureBatch, FigureMesh } from '../../figures/instances';
import { gpuEvictions, noteDrawn, releaseUndrawn } from '../../figures/meshBudget';
import { INSTANCE_STRIDE, MESH_STRIDE } from '../../figures/instances';
import { markResident, nextToUpload, playbackStarting, setMeshUploader, uploaded, uploadsWaiting } from '../../figures/residency';
import { askAgain, hasVertices } from '../../figures/meshVertices';

/** Figure mesh bytes written in one frame at most (a megabyte is about a millisecond); less while playback starts. */
const MESH_BYTES_PER_FRAME = 1024 * 1024;
const MESH_BYTES_STARTING = 256 * 1024;
import { figureGlslFs, figureGlslVs, seeThrough, withLogDepth } from '../figureShaders';
import { compileProgram, programStillCompiling, UniformCache } from './glutil';
import { FigureSkins, surfaceMapsDrawn } from '../figureSkins';
import { POSE_TEXELS, poseStore } from '../../figures/poseStore';

/** Figure atlas bytes written in one frame at most (`figureSkins.ts`). */
const SKIN_BYTES_PER_FRAME = 2 * 1024 * 1024;
/** The texture unit the figures' atlases are bound to: one nothing else uses (the renderer's go up to 19), so no other draw's binding is touched. */
const SKIN_UNIT = 20;
/** The unit of their surface atlases (normal and metal/roughness maps), beside it. */
const SURFACE_UNIT = 21;
/** The unit of the poses of figures moved by their own clips (`figures/poseStore.ts`). */
export const POSE_UNIT = 23;

/** `COMPRESSED_RGBA_BPTC_UNORM_EXT`: BC7. */
const BPTC = 0x8e8c;

interface SkinGl {
  tex: WebGLTexture;
  packed: boolean;
  w: number;
  surface?: WebGLTexture;
  sw?: number;
}

interface MeshGl {
  mesh: FigureMesh;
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
  /** The program for a mesh drawn with its atlas (`figureGlslVs(true)`), made the first time one is. */
  private skinProg: WebGLProgram | null = null;
  private su: UniformCache | null = null;
  /** The program with surface maps (`figureGlslVs(true, true)`), made the first time one is drawn, as `skinProg`. */
  private surfaceProg: WebGLProgram | null = null;
  private fu: UniformCache | null = null;
  /** Pack models' atlases (`figureSkins.ts`); only the renderer's own figures (the `uploader`) have them. */
  private readonly skins: FigureSkins<SkinGl> | null;
  private readonly meshes = new Map<number, MeshGl>();
  private readonly instances: WebGLBuffer;
  private capacity = 0;
  private staging = new Float32Array(0);
  private frame = 0;
  private readonly seeBatches: FigureBatch[] = [];

  /**
   * `uploader`: the renderer's own, which takes the meshes asked for ahead of their draw (`figures/residency.ts`);
   * not one made only to start its program linking. `own`: a view with its own canvas (the globe): `skins` gives it
   * atlases of its own, `poses` a pose texture (people moved by their game's clips), `logDepth` writes the depth as its ground does (`logC`, set before each draw).
   */
  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly uploader = false,
    private readonly own: { skins?: boolean; logDepth?: boolean; poses?: boolean } = {},
  ) {
    this.prog = compileProgram(gl, figureGlslVs(), this.fs(), 'figures');
    this.u = new UniformCache(gl, this.prog);
    const b = gl.createBuffer();
    if (!b) throw new Error('createBuffer failed (figure instances)');
    this.instances = b;
    if (uploader) {
      setMeshUploader(true);
      poseStore.uploader(true, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);
    } else if (own.poses) poseStore.uploader(true, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, this);
    const skinned = uploader || !!own.skins;
    const bptc = skinned && !!gl.getExtension('EXT_texture_compression_bptc');
    this.skins = skinned
      ? new FigureSkins<SkinGl>(
          {
            packs: () => bptc,
            create: (w, h, levels, surf, packed) => {
              const make = (tw: number, th: number) => {
                const tex = gl.createTexture()!;
                this.withSkinUnit(tex, () => {
                  gl.texStorage2D(gl.TEXTURE_2D, levels, packed ? BPTC : gl.RGBA8, tw, th);
                  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
                  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, levels - 1);
                });
                return tex;
              };
              return { tex: make(w, h), w, packed, ...(surf ? { surface: make(surf.w, surf.h), sw: surf.w } : {}) };
            },
            write: (t, level, y, rows, data, layer) =>
              this.withSkinUnit(layer === 1 && t.surface ? t.surface : t.tex, () => {
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
                gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
                gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
                gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
                const lw = Math.max(1, (layer === 1 ? t.sw! : t.w) >> level);
                if (t.packed) gl.compressedTexSubImage2D(gl.TEXTURE_2D, level, 0, y, lw, rows, BPTC, data);
                else gl.texSubImage2D(gl.TEXTURE_2D, level, 0, y, lw, rows, gl.RGBA, gl.UNSIGNED_BYTE, data);
              }),
            destroy: (t) => {
              gl.deleteTexture(t.tex);
              if (t.surface) gl.deleteTexture(t.surface);
            },
          },
          SKIN_BYTES_PER_FRAME,
        )
      : null;
  }

  /** One over the highest depth, for `own.logDepth`: 1 / log2(far + 1). */
  logC = 0;

  private fs(skin = false, surface = false): string {
    const s = figureGlslFs(skin, surface);
    return this.own.logDepth ? withLogDepth(s) : s;
  }

  /** The poses' texture, made when a figure has any: a draw before that reads none (`clipPose` is not reached). */
  private poses: WebGLTexture | null = null;
  private poseRows = 0;

  /** What the poses' texture held before it grew, copied into the new one (bound); false: this context cannot. */
  private keepPoses(old: WebGLTexture, rows: number): boolean {
    const gl = this.gl;
    const was = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, old, 0);
    const can = gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    if (can) gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, POSE_TEXELS, rows);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, was);
    gl.deleteFramebuffer(fb);
    return can;
  }

  /** This frame's slice of the poses. */
  private pumpPoses(): void {
    if (!poseStore.wanted || !poseStore.writes(this.own.poses ? this : undefined)) return;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + POSE_UNIT);
    if (!this.poses || this.poseRows !== poseStore.size) {
      const old = this.poses;
      this.poses = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, this.poses);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, POSE_TEXELS, poseStore.size);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      if (old) {
        if (!this.keepPoses(old, Math.min(this.poseRows, poseStore.size))) poseStore.resend();
        gl.deleteTexture(old);
      }
      this.poseRows = poseStore.size;
    } else gl.bindTexture(gl.TEXTURE_2D, this.poses);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
    for (const s of poseStore.next()) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, s.y, POSE_TEXELS, s.rows, gl.RGBA, gl.HALF_FLOAT, s.data);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** Runs `f` with `tex` bound on the atlases' own unit, the first unit active again after. */
  private withSkinUnit(tex: WebGLTexture, f: () => void): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + SKIN_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    f();
    // Every draw here sets the unit it binds to; the first is where they expect to start.
    gl.activeTexture(gl.TEXTURE0);
  }

  /**
   * Both programs started (`warmPrograms`): the atlas one too, which a frame would otherwise compile and link the
   * moment the first textured model is drawn - a 60-70 ms frame.
   */
  static warm(gl: WebGL2RenderingContext): void {
    new GlFigures(gl);
    compileProgram(gl, figureGlslVs(true), figureGlslFs(true), 'figures with atlas');
    compileProgram(gl, figureGlslVs(true, true), figureGlslFs(true, true), 'figures with surface maps');
  }

  /**
   * The atlas program, made when first needed (a WebGL2 page without pack models never compiles it); null while
   * the driver is still compiling it in the background (`GlFigures.warm`): figures keep their colours till then.
   */
  private skinProgram(): { prog: WebGLProgram; u: UniformCache } | null {
    if (!this.skinProg) {
      if (programStillCompiling(this.gl, figureGlslVs(true), this.fs(true), 'figures with atlas')) return null;
      this.skinProg = compileProgram(this.gl, figureGlslVs(true), this.fs(true), 'figures with atlas');
      this.su = new UniformCache(this.gl, this.skinProg);
    }
    return { prog: this.skinProg, u: this.su! };
  }

  /** The surface-maps program, as `skinProgram`; null while it compiles (figures draw with the atlas alone till then). */
  private surfaceProgram(): { prog: WebGLProgram; u: UniformCache } | null {
    if (!this.surfaceProg) {
      if (programStillCompiling(this.gl, figureGlslVs(true, true), this.fs(true, true), 'figures with surface maps')) return null;
      this.surfaceProg = compileProgram(this.gl, figureGlslVs(true, true), this.fs(true, true), 'figures with surface maps');
      this.fu = new UniformCache(this.gl, this.surfaceProg);
    }
    return { prog: this.surfaceProg, u: this.fu! };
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
    if (!hasVertices(mesh)) {
      askAgain(mesh);
      return null;
    }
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
    const room = u.mesh.whole ? d.byteLength : this.budget - this.uploadedBytes;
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
    const m: MeshGl = { buf: u.buf, vao, mesh: u.mesh, count: u.mesh.count, see: u.see, used: this.frame };
    this.meshes.set(u.mesh.id, m);
    if (this.uploader) uploaded(u.mesh);
    return m;
  }

  /** Whether meshes are on their way (`pump` carries them on). */
  get uploading(): boolean {
    return this.partial.size > 0 || (this.uploader && uploadsWaiting() > 0) || (this.skins?.busy ?? false);
  }

  /**
   * A frame's start: the budget counted afresh, uploads under way carried on, then meshes asked for ahead of their
   * draw (`makeResident`) started, while the budget lasts.
   */
  pump(): void {
    this.skins?.pump();
    this.pumpPoses();
    this.uploadedBytes = 0;
    const starting = playbackStarting();
    this.budget = starting ? MESH_BYTES_STARTING : MESH_BYTES_PER_FRAME;
    for (const u of this.partial.values()) {
      if (this.uploadedBytes >= this.budget) return;
      this.write(u);
    }
    if (!this.uploader) return;
    while (this.uploadedBytes < this.budget) {
      const mesh = nextToUpload(starting);
      if (!mesh) return;
      this.meshFor(mesh);
    }
  }

  /** The figures' follow cut in the frame's relative space (`followCut.ts` relativeCut); a 0 radius cuts nothing. */
  readonly followCut = new Float32Array(4);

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
    if (this.capacity < need) this.capacity = Math.max(need, this.capacity * 2, 1024 * INSTANCE_STRIDE);
    // New storage every frame (orphaned) before the write: written in place, the buffer the last frame's draws
    // still read made the write wait for them - 1.7 of 4 s on 2000 units, in this call.
    gl.bufferData(gl.ARRAY_BUFFER, this.capacity * 4, gl.DYNAMIC_DRAW);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.staging, 0, need);

    // Each batch's atlas, where it is drawn with one: the atlas program's uniforms set too when any is.
    const asked = this.skinsOf(batches);
    const sp = asked ? this.skinProgram() : null;
    const skins = sp ? asked : null;
    // Surface maps where an atlas has them and they are drawn (`surfaceMapsDrawn`).
    const fp = skins && surfaceMapsDrawn() && skins.some((k) => k?.surface) ? this.surfaceProgram() : null;
    const progs: [WebGLProgram, UniformCache][] = [[this.prog, this.u]];
    if (sp) progs.push([sp.prog, sp.u]);
    if (fp) progs.push([fp.prog, fp.u]);
    for (const [prog, u] of progs) {
      gl.useProgram(prog);
      gl.uniformMatrix4fv(u.loc('uViewProj'), false, viewProj);
      u.f3('uCameraPos', cameraPos[0], cameraPos[1], cameraPos[2]);
      u.f1('uFadeStart', 1e9);
      u.f1('uFadeEnd', 1e9 + 1);
      u.f1('uAlphaPass', pass);
      u.f4('uFollowCut', this.followCut[0], this.followCut[1], this.followCut[2], this.followCut[3]);
      u.f1('uSpinTime', spinSeconds());
      if (this.own.logDepth) u.f1('uLogC', this.logC);
      gl.uniform1i(u.loc('uPoses'), POSE_UNIT);
      if (prog === this.skinProg || prog === this.surfaceProg) gl.uniform1i(u.loc('uSkin'), SKIN_UNIT);
      if (prog === this.surfaceProg) gl.uniform1i(u.loc('uSurface'), SURFACE_UNIT);
    }
    let current: WebGLProgram = progs[progs.length - 1][0];
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(pass !== 2);
    const S = INSTANCE_STRIDE * 4;
    let first = 0;
    for (let i = 0; i < batches.length; i++) {
      const b = batches[i];
      if (!b.count) continue;
      const m = this.meshFor(b.mesh);
      if (!m) {
        first += b.count;
        continue;
      }
      m.used = this.frame;
      noteDrawn(b.mesh);
      const skin = skins?.[i] ?? null;
      const surface = fp && skin?.surface ? skin.surface : null;
      const want = surface ? fp!.prog : skin ? this.skinProg! : this.prog;
      if (current !== want) {
        gl.useProgram(want);
        current = want;
      }
      if (skin) {
        gl.activeTexture(gl.TEXTURE0 + SKIN_UNIT);
        gl.bindTexture(gl.TEXTURE_2D, skin.tex);
        if (surface) {
          gl.activeTexture(gl.TEXTURE0 + SURFACE_UNIT);
          gl.bindTexture(gl.TEXTURE_2D, surface);
        }
        gl.activeTexture(gl.TEXTURE0);
      }
      gl.bindVertexArray(m.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
      // The instance attributes point at this batch's run of the buffer.
      for (let k = 0; k < 4; k++) gl.vertexAttribPointer(4 + k, 4, gl.FLOAT, false, S, first * S + k * 16);
      // A part of the mesh (one turret of a ship, `FigureMesh.parts`) or all of it.
      const v0 = Math.min(b.first ?? 0, m.count);
      gl.drawArraysInstanced(gl.TRIANGLES, v0, b.verts !== undefined ? Math.min(b.verts, m.count - v0) : m.count - v0, b.count);
      first += b.count;
    }
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    // Meshes not drawn for a while (another dataset's figures) are let go.
    if (this.frame % 600 === 0) {
      for (const id of gpuEvictions(this.meshes, this.frame)) this.drop(id);
    }
  }

  private drop(id: number): void {
    const m = this.meshes.get(id)!;
    this.gl.deleteBuffer(m.buf);
    this.gl.deleteVertexArray(m.vao);
    this.meshes.delete(id);
    if (this.uploader) markResident(id, false);
  }

  /** The data was unloaded: its figures' meshes go, those still drawn stay. */
  release(): void {
    this.skins?.release();
    releaseUndrawn(this.meshes, this.frame, (id) => this.drop(id));
  }

  /** Per batch its atlas when whole on the GPU (asked for otherwise); null when no batch has one. */
  private skinsOf(batches: FigureBatch[]): (SkinGl | null)[] | null {
    if (!this.skins) return null;
    let out: (SkinGl | null)[] | null = null;
    for (let i = 0; i < batches.length; i++) {
      const ref = batches[i].skin ?? batches[i].mesh.skin;
      const sk = batches[i].count && ref ? this.skins.get(ref) : null;
      if (!sk) continue;
      out ??= new Array<SkinGl | null>(batches.length).fill(null);
      out[i] = sk;
    }
    return out;
  }

  dispose(): void {
    const gl = this.gl;
    this.skins?.dispose();
    if (this.skinProg) gl.deleteProgram(this.skinProg);
    if (this.surfaceProg) gl.deleteProgram(this.surfaceProg);
    for (const m of this.meshes.values()) {
      gl.deleteBuffer(m.buf);
      gl.deleteVertexArray(m.vao);
    }
    this.meshes.clear();
    for (const u of this.partial.values()) gl.deleteBuffer(u.buf);
    this.partial.clear();
    if (this.uploader) {
      setMeshUploader(false);
      poseStore.uploader(false);
    } else if (this.own.poses) poseStore.uploader(false, undefined, this);
    if (this.poses) this.gl.deleteTexture(this.poses);
    gl.deleteBuffer(this.instances);
    gl.deleteProgram(this.prog);
  }
}
