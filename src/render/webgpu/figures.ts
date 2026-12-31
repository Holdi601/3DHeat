/**
 * Instanced figures for the WebGPU renderer: each figure mesh uploaded once
 * (keyed by its id), each frame's instances in one buffer, one instanced draw
 * a mesh, in the scene pass where the CPU-placed figure triangles were - the
 * same blending, the same depth writes, the same scene uniforms.
 */

import { GPU_DEPTH_TEST } from '../depth';
import type { FigureBatch, FigureMesh } from '../../figures/instances';
import { INSTANCE_STRIDE, MESH_STRIDE } from '../../figures/instances';
import { figureWgsl, seeThrough } from '../figureShaders';
import { markResident, nextToUpload, playbackStarting, setMeshUploader, uploaded, uploadsWaiting } from '../../figures/residency';
import { askAgain, hasVertices } from '../../figures/meshVertices';
import { gpuEvictions, noteDrawn, releaseUndrawn } from '../../figures/meshBudget';
import { FigureSkins, surfaceMapsDrawn } from '../figureSkins';
import type { SkinRef } from '../../figures/skinLayout';
import { POSE_TEXELS, poseStore } from '../../figures/poseStore';

/** Figure atlas bytes written in one frame at most (`figureSkins.ts`). */
const SKIN_BYTES_PER_FRAME = 4 * 1024 * 1024;

/** A figure atlas on the GPU, with the bind group the skinned pipelines read it through; its surface atlas, where it has one. */
interface SkinGpu {
  tex: GPUTexture;
  w: number;
  packed: boolean;
  group: GPUBindGroup;
  surface?: GPUTexture;
  sw?: number;
  /** The atlas and the surface atlas, for the surface pipelines. */
  surfaceGroup?: GPUBindGroup;
}

/** Figure mesh bytes written in one frame at most; see `meshFor`. */
const MESH_BYTES_PER_FRAME = 2 * 1024 * 1024;
/** The same while playback starts (`playbackStarting`): only what a frame draws, and less of it. */
const MESH_BYTES_STARTING = 512 * 1024;

/** A mesh part way to the GPU: its buffer, and how far it is written. */
interface MeshUpload {
  mesh: FigureMesh;
  buf: GPUBuffer;
  at: number;
  see: boolean;
}

interface MeshGpu {
  mesh: FigureMesh;
  buf: GPUBuffer;
  count: number;
  /** Whether any of it is see-through (a propeller's disc, a canopy): drawn again in the see-through pass. */
  see: boolean;
  used: number;
}

/** A see-through draw recorded in the solid pass, to be drawn again after everything solid. */
interface SeeDraw {
  m: MeshGpu;
  instances: GPUBuffer;
  /** Byte offset of the run in `instances`. */
  offset: number;
  group: GPUBindGroup;
  /** The mesh's atlas, when it is drawn with it. */
  skin: SkinGpu | null;
  /** Instance count, or with `args` the byte offset of its indirect arguments. */
  count: number;
  args: GPUBuffer | null;
  /** A part of the mesh (`FigureMesh.parts`): its first vertex and vertex count. Absent: the whole mesh. */
  first?: number;
  verts?: number;
  /** Every turret's rows, for a figure drawn with them (`GunPipelines`). */
  guns?: GPUBindGroup | null;
}

/** The figures' pipelines whose turrets each turn by their own rows (`figureWgsl` guns): solid and see-through, plain, with atlas, with surface maps. */
interface GunPipelines {
  plain: [GPURenderPipeline, GPURenderPipeline];
  skin: [GPURenderPipeline, GPURenderPipeline];
  surface: [GPURenderPipeline, GPURenderPipeline];
}

export class GpuFigures {
  /** The solid parts, writing depth. Its bind group layout is the see-through pipeline's too. */
  readonly pipeline: GPURenderPipeline;
  /** The see-through parts, after everything solid, not writing depth (`SEE_THROUGH_BELOW`). */
  private readonly seePipeline: GPURenderPipeline;
  /** The same two for a mesh drawn with its atlas (`figureWgsl(true)`), the atlas in group 1. */
  private readonly skinPipeline: GPURenderPipeline;
  private readonly seeSkinPipeline: GPURenderPipeline;
  /** The same with surface maps (`figureWgsl(true, true)`), made in the background; till then the two above draw. */
  private surfacePipeline: GPURenderPipeline | null = null;
  private seeSurfacePipeline: GPURenderPipeline | null = null;
  /**
   * The same again for figures whose turrets each turn by their own rows, made off the frame once a store has such
   * rows (`gunLayout` asked for); till then their turrets are drawn as built.
   */
  private gunPipelines: GunPipelines | null = null;
  private readonly gunGroupLayout: GPUBindGroupLayout;
  private makeGuns: (() => void) | null = null;
  /** The plain figures' group 1, where the others have their atlas. */
  private readonly noAtlas: GPUBindGroup;
  /** Pack models' atlases (`figureSkins.ts`). */
  readonly skins: FigureSkins<SkinGpu>;
  private readonly seeDraws: SeeDraw[] = [];
  private readonly meshes = new Map<number, MeshGpu>();
  private instances: GPUBuffer | null = null;
  private staging = new Float32Array(0);
  /** The poses of figures moved by their own clips (`figures/poseStore.ts`); one texel until a figure has any. */
  private poses: GPUTexture;
  /** Counts the pose textures made: bind groups hold the one they were made with. */
  posesMade = 0;

  private poseTexture(w: number, h: number): GPUTexture {
    this.posesMade++;
    return this.device.createTexture({ label: 'figure poses', size: [w, h], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC });
  }

  /** The poses, for the bind group the figures' pipelines read the scene through (binding 1). */
  poseEntry(): GPUBindGroupEntry {
    return { binding: 1, resource: this.poses.createView() };
  }

  /** This frame's slice of the poses (before the frame's bind groups are made). */
  private pumpPoses(): void {
    if (!poseStore.wanted || !poseStore.writes()) return;
    if (this.poses.width === 1 || this.poses.height !== poseStore.size) {
      const old = this.poses;
      this.poses = this.poseTexture(POSE_TEXELS, poseStore.size);
      // Grown: what it held goes over with it.
      if (old.width > 1) {
        const e = this.device.createCommandEncoder({ label: 'figure poses' });
        e.copyTextureToTexture({ texture: old }, { texture: this.poses }, [POSE_TEXELS, Math.min(old.height, poseStore.size)]);
        this.device.queue.submit([e.finish()]);
      }
      old.destroy();
    }
    for (const s of poseStore.next())
      this.device.queue.writeTexture({ texture: this.poses, origin: [0, s.y] }, s.data as Uint16Array<ArrayBuffer>, { bytesPerRow: POSE_TEXELS * 8, rowsPerImage: s.rows }, [POSE_TEXELS, s.rows]);
  }
  private frame = 0;

  constructor(
    private readonly device: GPUDevice,
    colorFormat: GPUTextureFormat,
    depthFormat: GPUTextureFormat,
    blend: GPUBlendState,
  ) {
    const module = device.createShaderModule({ label: 'figures', code: figureWgsl() });
    const skinModule = device.createShaderModule({ label: 'figures with atlas', code: figureWgsl(true) });
    const M = MESH_STRIDE * 4;
    const I = INSTANCE_STRIDE * 4;
    // One layout for both, so a bind group made for `pipeline` serves the see-through pass too.
    const scene = device.createBindGroupLayout({
      label: 'figures',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, texture: { sampleType: 'unfilterable-float' } },
      ],
    });
    this.poses = this.poseTexture(1, 1);
    poseStore.uploader(true, device.limits.maxTextureDimension2D);
    const layout = device.createPipelineLayout({ bindGroupLayouts: [scene] });
    const skinGroup = device.createBindGroupLayout({
      label: 'figure atlas',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    const skinLayout = device.createPipelineLayout({ bindGroupLayouts: [scene, skinGroup] });
    const surfaceGroup = device.createBindGroupLayout({
      label: 'figure atlas with surface',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });
    const surfaceLayout = device.createPipelineLayout({ bindGroupLayouts: [scene, surfaceGroup] });
    let surfaceModule: GPUShaderModule | null = null;
    const none = device.createBindGroupLayout({ label: 'no atlas', entries: [] });
    this.noAtlas = device.createBindGroup({ label: 'no atlas', layout: none, entries: [] });
    this.gunGroupLayout = device.createBindGroupLayout({
      label: 'figure guns',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    const gunModules = new Map<string, GPUShaderModule>();
    const moduleOf = (skin: boolean, surface: boolean, guns: boolean): GPUShaderModule => {
      if (guns) {
        const key = `${skin} ${surface}`;
        let m = gunModules.get(key);
        if (!m) gunModules.set(key, (m = device.createShaderModule({ label: 'figures with guns', code: figureWgsl(skin, surface, true) })));
        return m;
      }
      return surface ? (surfaceModule ??= device.createShaderModule({ label: 'figures with surface maps', code: figureWgsl(true, true) })) : skin ? skinModule : module;
    };
    const describe = (alphaPass: number, depthWriteEnabled: boolean, skin = false, surface = false, guns = false): GPURenderPipelineDescriptor => ({
      label: `figures${alphaPass === 2 ? ' see-through' : ''}${skin ? ' with atlas' : ''}${surface ? ' and surface' : ''}${guns ? ' and guns' : ''}`,
      layout: guns
        ? device.createPipelineLayout({ bindGroupLayouts: [scene, surface ? surfaceGroup : skin ? skinGroup : none, this.gunGroupLayout] })
        : surface ? surfaceLayout : skin ? skinLayout : layout,
      vertex: {
        // Both atlas variants with the one vertex shader, so that it is compiled once.
        module: moduleOf(skin, false, guns),
        entryPoint: 'vsFigure',
        buffers: [
          {
            arrayStride: M,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x4' },
              { shaderLocation: 2, offset: 28, format: 'float32x4' },
              { shaderLocation: 3, offset: 44, format: 'float32' },
              // How each vertex moves: turret and gun (`figures/instances.ts`).
              { shaderLocation: 8, offset: 48, format: 'float32x4' },
              { shaderLocation: 9, offset: 64, format: 'float32x4' },
              { shaderLocation: 10, offset: 80, format: 'float32x4' },
            ],
          },
          {
            arrayStride: I,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 4, offset: 0, format: 'float32x4' },
              { shaderLocation: 5, offset: 16, format: 'float32x4' },
              { shaderLocation: 6, offset: 32, format: 'float32x4' },
              { shaderLocation: 7, offset: 48, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: { module: moduleOf(skin, surface, guns), entryPoint: 'fsFigure', constants: { alphaPass }, targets: [{ format: colorFormat, blend }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: depthFormat, depthWriteEnabled, depthCompare: GPU_DEPTH_TEST },
    });
    const pipeline = (alphaPass: number, depthWriteEnabled: boolean, skin = false): GPURenderPipeline => device.createRenderPipeline(describe(alphaPass, depthWriteEnabled, skin));
    // Off the frame: a pipeline made the first time a figure with surface maps is drawn held the GPU process.
    void Promise.all([device.createRenderPipelineAsync(describe(1, true, true, true)), device.createRenderPipelineAsync(describe(2, false, true, true))])
      .then(([solid, see]) => {
        this.surfacePipeline = solid;
        this.seeSurfacePipeline = see;
      })
      .catch((e: unknown) => console.warn('figures: surface pipelines', e));
    this.makeGuns = () => {
      this.makeGuns = null;
      const pair = (skin: boolean, surface: boolean) =>
        Promise.all([device.createRenderPipelineAsync(describe(1, true, skin, surface, true)), device.createRenderPipelineAsync(describe(2, false, skin, surface, true))]);
      void Promise.all([pair(false, false), pair(true, false), pair(true, true)])
        .then(([plain, skin, surface]) => {
          this.gunPipelines = { plain, skin, surface };
        })
        .catch((e: unknown) => console.warn('figures: gun pipelines', e));
    };
    this.pipeline = pipeline(1, true);
    this.seePipeline = pipeline(2, false);
    this.skinPipeline = pipeline(1, true, true);
    this.seeSkinPipeline = pipeline(2, false, true);
    // Mip levels, and an oblique look at a hull kept sharp.
    const sampler = device.createSampler({ label: 'figure atlas', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', maxAnisotropy: 4 });
    this.skins = new FigureSkins<SkinGpu>(
      {
        packs: () => device.features.has('texture-compression-bc'),
        create: (w, h, levels, surf, packed) => {
          const format: GPUTextureFormat = packed ? 'bc7-rgba-unorm' : 'rgba8unorm';
          const tex = device.createTexture({ label: 'figure atlas', size: [w, h], mipLevelCount: levels, format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
          const view = tex.createView();
          const group = device.createBindGroup({ label: 'figure atlas', layout: skinGroup, entries: [{ binding: 0, resource: view }, { binding: 1, resource: sampler }] });
          if (!surf) return { tex, w, group, packed };
          const surface = device.createTexture({ label: 'figure surface atlas', size: [surf.w, surf.h], mipLevelCount: levels, format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
          const surfaceGroupOf = device.createBindGroup({
            label: 'figure atlas with surface',
            layout: surfaceGroup,
            entries: [{ binding: 0, resource: view }, { binding: 1, resource: sampler }, { binding: 2, resource: surface.createView() }],
          });
          return { tex, w, group, packed, surface, sw: surf.w, surfaceGroup: surfaceGroupOf };
        },
        write: (t, level, y, rows, data, layer) => {
          const target = layer === 1 && t.surface ? t.surface : t.tex;
          const lw = Math.max(1, (layer === 1 ? t.sw! : t.w) >> level);
          // Blocks of 4 x 4 written whole, also where a small level ends inside one.
          const whole = (n: number) => Math.ceil(n / 4) * 4;
          if (t.packed) device.queue.writeTexture({ texture: target, mipLevel: level, origin: { x: 0, y } }, data, { bytesPerRow: whole(lw) * 4, rowsPerImage: whole(rows) / 4 }, { width: whole(lw), height: whole(rows) });
          else device.queue.writeTexture({ texture: target, mipLevel: level, origin: { x: 0, y } }, data, { bytesPerRow: lw * 4, rowsPerImage: rows }, { width: lw, height: rows });
        },
        destroy: (t) => {
          t.tex.destroy();
          t.surface?.destroy();
        },
      },
      SKIN_BYTES_PER_FRAME,
    );
    setMeshUploader(true);
  }

  /** Mesh bytes written this frame (`pump` starts the count); see `meshFor`. */
  private uploadedBytes = 0;
  /** This frame's budget for them (`pump`). */
  private budget = MESH_BYTES_PER_FRAME;
  /** Meshes part way to the GPU, by id: written a slice a frame, drawn once whole. */
  private readonly partial = new Map<number, MeshUpload>();

  /**
   * A mesh's vertex buffer, made on first use and written a few megabytes a
   * frame at most, null until it is whole: the frame the GPU tracks became
   * ready wrote every figure of the catalogue at once, a tenth of a second
   * without a frame, and one ship's model is tens of megabytes. A mesh not
   * whole yet is drawn from the frame it is. Meshes asked for ahead of their
   * first draw (`figures/residency.ts`) take what a frame's draws leave.
   */
  private meshFor(mesh: FigureMesh): MeshGpu | null {
    const m = this.meshes.get(mesh.id);
    if (m) return m;
    if (!hasVertices(mesh)) {
      askAgain(mesh);
      return null;
    }
    let u = this.partial.get(mesh.id);
    if (!u) {
      if (this.uploadedBytes >= this.budget) return null;
      const buf = this.device.createBuffer({ label: `figure mesh ${mesh.id}`, size: Math.max(16, mesh.data.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      u = { mesh, buf, at: 0, see: false };
      this.partial.set(mesh.id, u);
    }
    return this.write(u);
  }

  /** Writes what this frame's budget allows of an upload; the mesh once it is whole, else null. */
  private write(u: MeshUpload): MeshGpu | null {
    const d = u.mesh.data;
    const room = u.mesh.whole ? d.byteLength : this.budget - this.uploadedBytes;
    if (room <= 0) return null;
    // Whole vertices, so the see-through test reads each one once.
    const V = MESH_STRIDE * 4;
    const n = Math.min(d.byteLength - u.at, Math.max(V, Math.floor(room / V) * V));
    if (n > 0) {
      this.device.queue.writeBuffer(u.buf, u.at, d.buffer, d.byteOffset + u.at, n);
      u.see ||= seeThrough(d.subarray(u.at / 4, (u.at + n) / 4));
      u.at += n;
      this.uploadedBytes += n;
    }
    if (u.at < d.byteLength) return null;
    this.partial.delete(u.mesh.id);
    const m: MeshGpu = { buf: u.buf, mesh: u.mesh, count: u.mesh.count, see: u.see, used: this.frame };
    this.meshes.set(u.mesh.id, m);
    uploaded(u.mesh);
    return m;
  }

  /** Whether meshes are on their way (`pump` carries them on). */
  get uploading(): boolean {
    return this.partial.size > 0 || uploadsWaiting() > 0 || this.skins.busy;
  }

  /**
   * A frame's start: the budget counted afresh, uploads under way carried on, then meshes asked for ahead of their
   * draw (`makeResident`) started, while the budget lasts.
   */
  pump(): void {
    this.skins.pump();
    this.pumpPoses();
    this.uploadedBytes = 0;
    // While playback starts the meshes asked for ahead wait; the frame's own draws take a smaller slice.
    const starting = playbackStarting();
    this.budget = starting ? MESH_BYTES_STARTING : MESH_BYTES_PER_FRAME;
    for (const u of this.partial.values()) {
      if (this.uploadedBytes >= this.budget) return;
      this.write(u);
    }
    while (this.uploadedBytes < this.budget) {
      const mesh = nextToUpload(starting);
      if (!mesh) return;
      this.meshFor(mesh);
    }
  }

  /**
   * Draws instances the GPU wrote itself: mesh `m`'s run starts at instance
   * `first[m]` of `instances`, and its count is in `args` (indirect draw
   * arguments, 16 bytes a mesh).
   */
  drawIndirect(pass: GPURenderPassEncoder, meshes: FigureMesh[], instances: GPUBuffer, first: Uint32Array, room: Uint32Array, args: GPUBuffer, bindGroup: GPUBindGroup, guns: GPUBindGroup | null = null): void {
    this.frame++;
    const cur = { p: null as GPURenderPipeline | null };
    for (let i = 0; i < meshes.length; i++) {
      if (!room[i]) continue;
      const m = this.meshFor(meshes[i]);
      if (!m) continue;
      m.used = this.frame;
      noteDrawn(meshes[i]);
      const own = meshes[i].guns ? guns : null;
      const skin = this.bind(pass, this.skinOf(meshes[i]), false, cur, bindGroup, own);
      pass.setVertexBuffer(0, m.buf);
      pass.setVertexBuffer(1, instances, first[i] * INSTANCE_STRIDE * 4);
      pass.drawIndirect(args, i * 16);
      if (m.see) this.seeDraws.push({ m, instances, offset: first[i] * INSTANCE_STRIDE * 4, group: bindGroup, skin, count: i * 16, args, guns: own });
    }
  }

  /** The layout of the group a store's turret rows are bound in (the tracks' uniform, the rows); asking makes their pipelines. */
  get gunLayout(): GPUBindGroupLayout {
    this.makeGuns?.();
    return this.gunGroupLayout;
  }

  /** A mesh's atlas (or a batch's look's, `skin`) once it is whole on the GPU (asked for otherwise); null: drawn in its vertex colours. */
  private skinOf(mesh: FigureMesh, skin?: SkinRef): SkinGpu | null {
    const ref = skin ?? mesh.skin;
    return ref ? this.skins.get(ref) : null;
  }

  /**
   * Sets the pipeline a mesh is drawn with, with its atlas (and its surface atlas, where it has one and surface maps
   * are drawn) or without (`cur`: the one set last); returns the atlas.
   */
  private bind(pass: GPURenderPassEncoder, skin: SkinGpu | null, see: boolean, cur: { p: GPURenderPipeline | null }, group: GPUBindGroup, guns: GPUBindGroup | null = null): SkinGpu | null {
    const surface = skin?.surfaceGroup && this.surfacePipeline && surfaceMapsDrawn() ? skin.surfaceGroup : null;
    const own = guns ? this.gunPipelines : null;
    const p = own ? (surface ? own.surface : skin ? own.skin : own.plain)[see ? 1 : 0] : surface ? (see ? this.seeSurfacePipeline! : this.surfacePipeline!) : skin ? (see ? this.seeSkinPipeline : this.skinPipeline) : see ? this.seePipeline : this.pipeline;
    if (cur.p !== p) {
      pass.setPipeline(p);
      pass.setBindGroup(0, group);
      cur.p = p;
    }
    if (skin) pass.setBindGroup(1, surface ?? skin.group);
    else if (own) pass.setBindGroup(1, this.noAtlas);
    if (own) pass.setBindGroup(2, guns);
    return skin;
  }

  /**
   * The see-through parts (propeller discs) of what `draw` and `drawIndirect` drew
   * this frame, from the same instances: after everything solid, not writing depth.
   */
  drawSeeThrough(pass: GPURenderPassEncoder): void {
    if (!this.seeDraws.length) return;
    const cur = { p: null as GPURenderPipeline | null };
    for (const d of this.seeDraws) {
      cur.p = null;
      this.bind(pass, d.skin, true, cur, d.group, d.guns);
      pass.setVertexBuffer(0, d.m.buf);
      pass.setVertexBuffer(1, d.instances, d.offset);
      if (d.args) pass.drawIndirect(d.args, d.count);
      else pass.draw(d.verts ?? d.m.count, d.count, d.first ?? 0);
    }
    this.seeDraws.length = 0;
  }

  /**
   * Records the draws into `pass`; the bind group carries the scene uniforms (viewProj, camera, fade).
   * With `origin`, the batches' absolute positions are moved relative to it, for scene uniforms
   * relative to the same point (FrameParams.viewProjRel).
   */
  draw(pass: GPURenderPassEncoder, batches: FigureBatch[], bindGroup: GPUBindGroup, origin: ArrayLike<number> | null = null): void {
    this.frame++;
    let total = 0;
    for (const b of batches) total += b.count;
    if (!total) return;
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
    if (!this.instances || this.instances.size < need * 4) {
      this.instances?.destroy();
      this.instances = this.device.createBuffer({ label: 'figure instances', size: Math.max(need * 4 * 2, 1024 * INSTANCE_STRIDE * 4), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    }
    this.device.queue.writeBuffer(this.instances, 0, this.staging.buffer, 0, need * 4);
    const cur = { p: null as GPURenderPipeline | null };
    let first = 0;
    for (const b of batches) {
      if (!b.count) continue;
      const m = this.meshFor(b.mesh);
      if (!m) {
        first += b.count;
        continue;
      }
      m.used = this.frame;
      noteDrawn(b.mesh);
      const skin = this.bind(pass, this.skinOf(b.mesh, b.skin), false, cur, bindGroup);
      pass.setVertexBuffer(0, m.buf);
      pass.setVertexBuffer(1, this.instances, first * INSTANCE_STRIDE * 4);
      // A part of the mesh (one turret of a ship, `FigureMesh.parts`) or all of it.
      const v0 = Math.min(b.first ?? 0, m.count);
      const verts = b.verts !== undefined ? Math.min(b.verts, m.count - v0) : m.count - v0;
      pass.draw(verts, b.count, v0);
      if (m.see) this.seeDraws.push({ m, instances: this.instances, offset: first * INSTANCE_STRIDE * 4, group: bindGroup, skin, count: b.count, args: null, first: v0, verts });
      first += b.count;
    }
    if (this.frame % 600 === 0) {
      for (const id of gpuEvictions(this.meshes, this.frame)) this.drop(id);
    }
  }

  private drop(id: number): void {
    this.meshes.get(id)!.buf.destroy();
    this.meshes.delete(id);
    markResident(id, false);
  }

  /** The data was unloaded: its figures' meshes go, those still drawn stay. */
  release(): void {
    this.skins.release();
    releaseUndrawn(this.meshes, this.frame, (id) => this.drop(id));
  }

  dispose(): void {
    setMeshUploader(false);
    poseStore.uploader(false);
    this.poses.destroy();
    this.skins.dispose();
    for (const m of this.meshes.values()) m.buf.destroy();
    this.meshes.clear();
    for (const u of this.partial.values()) u.buf.destroy();
    this.partial.clear();
    this.instances?.destroy();
    this.instances = null;
  }
}
