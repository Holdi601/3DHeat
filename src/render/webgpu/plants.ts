import { frustumPlanes } from '../worldTiles';
import { PEEL_PLANT_WGSL_VS, PLANT_FLOATS, PLANT_SPAN, PLANT_UPLOAD_BYTES, PLANT_WGSL_VS, WIRE_PLANT_WGSL_VS, PlantPlan, plantPixels, plantShapes, samePlantGeometry, type LevelPlants } from '../plants';
import type { FrameParams } from '../types';
import { PlantHides } from '../plantHides';
import { EDGE_SPAN, PlantEdgeFeed, type PlantEdges } from '../plantEdges';
import { MESH_WGSL, PEEL_WGSL, WIRE_WGSL } from './shaders';

/** Which of a draw's indices: a plant's all, a structure's solid ones (faces, seal, peel), or its glass. */
export type PlantIndices = 'all' | 'solid' | 'glass';

/** The atlas the plants draw from: the level's (`ModelLevel.atlas`, their images packed into it) or a placeholder. */
export interface PlantAtlas {
  texture: GPUTexture;
  /** Mip levels that hold the picture yet; null all. */
  levels: number | null;
  surface: GPUTexture;
  sampler: GPUSampler;
}

/**
 * A level's plants and placed models on WebGPU (`../plants.ts`); the WebGL2 renderer's `plants.ts` does the same.
 * The shapes in one vertex, colour, UV, tile and index buffer, the trees in one instance buffer written a slice a
 * frame when the level arrives (nothing read back, nothing written per frame), then the patches in view
 * (`PlantPlan`) as instanced draws from their first tree.
 *
 * The pipelines are the level's own fragment stages with the plants' vertex stages: `pipeline` the plants, solid
 * and depth-writing as the ground; for the kinds drawn as structures (`PlantKind.structure`) the structure passes'
 * - `shell` see-through faces (no depth write), `solid` faces that write depth, `depth` the depth seal and the
 * structure-depth target (colour masked), `peel` the peeled layers - as `boxes.ts` has them for a tiled terrain's
 * objects. All take the same five vertex buffers. The caller binds group 0 (its scene uniforms, or the peel's);
 * group 1 is `atlasGroup`: the level's atlas, the plants' own tile table and their `backed` flags.
 */
export class GpuPlants {
  /** Null until compiled: made in the background (`createRenderPipelineAsync`), so a level's arrival holds no frame. */
  pipeline: GPURenderPipeline | null = null;
  shell: GPURenderPipeline | null = null;
  solid: GPURenderPipeline | null = null;
  depth: GPURenderPipeline | null = null;
  peel: GPURenderPipeline | null = null;
  /** The structures' edge lines (`plantEdges.ts`); group 0 the renderer's wire uniforms. */
  wire: GPURenderPipeline | null = null;
  private readonly feed = new PlantEdgeFeed();
  private edges: PlantEdges | null = null;
  private edgeBuf: GPUBuffer | null = null;
  private edgesWritten = 0;
  private readonly hides = new PlantHides();
  private shapeBuf: GPUBuffer | null = null;
  private colourBuf: GPUBuffer | null = null;
  private uvBuf: GPUBuffer | null = null;
  private tileBuf: GPUBuffer | null = null;
  private indexBuf: GPUBuffer | null = null;
  private treeBuf: GPUBuffer | null = null;
  private tileTable: GPUBuffer | null = null;
  private backed: GPUBuffer | null = null;
  private plants: LevelPlants | null = null;
  /** The tiles' places the table holds. */
  private rects: Float32Array | null = null;
  private spans: Uint32Array = new Uint32Array(0);
  private kindAt: Uint32Array = new Uint32Array(0);
  private written = 0;
  private readonly planner = new PlantPlan();
  private readonly planes = new Float32Array(20);
  /** Group 1 per pipeline, made again when the atlas changes (its texture arrives, its mip levels fill). */
  private groups = new Map<GPURenderPipeline, GPUBindGroup>();
  private groupsFor: [GPUTexture | null, number | null, GPUTexture | null] = [null, null, null];
  /** Whether a shape has UVs (the level's atlas then means something to them). */
  textured = false;
  bytes = 0;

  constructor(
    private readonly device: GPUDevice,
    format: GPUTextureFormat,
    depthFormat: GPUTextureFormat,
    compare: GPUCompareFunction,
    blend: GPUBlendState,
  ) {
    const module = device.createShaderModule({ label: 'plants', code: MESH_WGSL + PLANT_WGSL_VS });
    const peel = device.createShaderModule({ label: 'plants peel', code: PEEL_WGSL + PEEL_PLANT_WGSL_VS });
    const buffers = (peeled: boolean): GPUVertexBufferLayout[] => [
      {
        arrayStride: 24,
        attributes: peeled
          ? [{ shaderLocation: 0, offset: 0, format: 'float32x3' }]
          : [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
            ],
      },
      { arrayStride: 12, attributes: peeled ? [] : [{ shaderLocation: 2, offset: 0, format: 'float32x3' }] },
      { arrayStride: 8, attributes: [{ shaderLocation: 3, offset: 0, format: 'float32x2' }] },
      { arrayStride: 4, attributes: [{ shaderLocation: 4, offset: 0, format: 'uint32' }] },
      {
        arrayStride: PLANT_FLOATS * 4,
        stepMode: 'instance',
        attributes: [
          { shaderLocation: 5, offset: 0, format: 'float32x4' },
          { shaderLocation: 6, offset: 16, format: 'float32x4' },
          { shaderLocation: 7, offset: 32, format: 'float32x4' },
        ],
      },
    ];
    const make = (label: string, target: GPUColorTargetState | null, depthWrite: boolean, set: (p: GPURenderPipeline) => void) =>
      void device
        .createRenderPipelineAsync({
          label,
          layout: 'auto',
          vertex: { module: target ? module : peel, entryPoint: target ? 'vsPlant' : 'vsPeelPlant', buffers: buffers(!target) },
          fragment: target ? { module, entryPoint: 'fsMesh', targets: [target] } : { module: peel, entryPoint: 'fsPeel', targets: [] },
          primitive: { topology: 'triangle-list' },
          depthStencil: { format: depthFormat, depthWriteEnabled: depthWrite, depthCompare: compare },
        })
        .then(set, (e: unknown) => console.warn(`${label}: no pipeline`, e));
    make('plants', { format }, true, (p) => (this.pipeline = p));
    make('plants shell', { format, blend, writeMask: GPUColorWrite.ALL }, false, (p) => (this.shell = p));
    make('plants solid', { format, blend, writeMask: GPUColorWrite.ALL }, true, (p) => (this.solid = p));
    make('plants depth', { format, blend, writeMask: 0 }, true, (p) => (this.depth = p));
    make('plants peel', null, true, (p) => (this.peel = p));
    const wires = device.createShaderModule({ label: 'plants wire', code: WIRE_WGSL + WIRE_PLANT_WGSL_VS });
    const [shape, , , , tree] = buffers(true);
    void device
      .createRenderPipelineAsync({
        label: 'plants wire',
        layout: 'auto',
        vertex: { module: wires, entryPoint: 'vsWirePlant', buffers: [shape, tree] },
        fragment: { module: wires, entryPoint: 'fsWire', targets: [{ format, blend }] },
        primitive: { topology: 'line-list' },
        depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: compare },
      })
      .then((p) => (this.wire = p), (e: unknown) => console.warn('plants wire: no pipeline', e));
  }

  private free(): void {
    for (const b of [this.shapeBuf, this.colourBuf, this.uvBuf, this.tileBuf, this.indexBuf, this.treeBuf, this.tileTable, this.backed, this.edgeBuf]) b?.destroy();
    this.edgeBuf = null;
    this.edges = null;
    this.edgesWritten = 0;
    this.feed.reset();
    this.hides.reset();
    this.shapeBuf = this.colourBuf = this.uvBuf = this.tileBuf = this.indexBuf = this.treeBuf = this.tileTable = this.backed = null;
    this.groups.clear();
    this.bytes = 0;
  }

  /** The level's plants (or none): the shapes at once, the trees' buffer made empty and filled by `pump`. */
  set(plants: LevelPlants | null): void {
    if (plants === this.plants) return;
    this.free();
    this.plants = plants && plants.count ? plants : null;
    this.written = 0;
    this.textured = false;
    if (!this.plants) return;
    const s = plantShapes(this.plants);
    this.spans = s.spans;
    this.kindAt = s.kindAt;
    const make = (label: string, data: ArrayBufferView, usage: number) => {
      const b = this.device.createBuffer({ label, size: Math.max(16, Math.ceil(data.byteLength / 4) * 4), usage: usage | GPUBufferUsage.COPY_DST });
      this.device.queue.writeBuffer(b, 0, data as unknown as BufferSource);
      return b;
    };
    this.shapeBuf = make('plant shapes', s.vertices, GPUBufferUsage.VERTEX);
    this.colourBuf = make('plant colours', s.colours, GPUBufferUsage.VERTEX);
    // Without a texture a few bytes each, read as -1 and 0 (the `backed` flags): no 12 bytes a vertex for nothing.
    this.uvBuf = make('plant uvs', s.uvs ?? new Float32Array([-1, -1, -1, -1]), GPUBufferUsage.VERTEX);
    this.tileBuf = make('plant tiles', s.tiles ?? new Uint32Array(4), GPUBufferUsage.VERTEX);
    this.indexBuf = make('plant indices', s.indices, GPUBufferUsage.INDEX);
    this.rects = this.plants.tileRects ?? null;
    this.tileTable = make('plant tile table', this.plants.tileRects && s.tiles ? this.plants.tileRects : new Float32Array(4), GPUBufferUsage.STORAGE);
    this.backed = make('plant attributes', new Uint32Array([1, s.uvs ? 1 : 0, s.tiles && this.plants.tileRects ? 1 : 0, 0]), GPUBufferUsage.UNIFORM);
    this.textured = !!s.uvs;
    this.treeBuf = this.device.createBuffer({ label: 'plants', size: Math.max(16, this.plants.instances.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.bytes = [this.shapeBuf, this.colourBuf, this.uvBuf, this.tileBuf, this.indexBuf, this.treeBuf, this.tileTable].reduce((a, b) => a + b.size, 0);
  }

  /**
   * The same shapes and trees drawn from another atlas (`setLevelTextures`): only the tiles' places are written, at the
   * moment its texture takes the old one's place. Or with others of them hidden (`setLevelPlants`): `pump` writes that.
   */
  retile(plants: LevelPlants | null | undefined): void {
    if (!this.plants || !plants || plants === this.plants || !samePlantGeometry(this.plants, plants)) return;
    this.plants = plants;
    const rects = plants.tileRects;
    if (!rects || !this.tileTable || rects === this.rects) return;
    this.rects = rects;
    if (this.tileTable.size !== rects.byteLength) {
      this.bytes += rects.byteLength - this.tileTable.size;
      this.tileTable.destroy();
      this.tileTable = this.device.createBuffer({ label: 'plant tile table', size: Math.max(16, rects.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.groups.clear();
    }
    this.device.queue.writeBuffer(this.tileTable, 0, rects as unknown as BufferSource);
  }

  /** Whether trees are still to be written or a pipeline compiled (another frame is wanted). */
  get pending(): boolean {
    return !!this.plants && (this.written < this.plants.instances.byteLength || !this.pipeline || !this.shell || !this.solid || !this.depth || !this.peel);
  }

  /** Writes the next slice of the trees, `PLANT_UPLOAD_BYTES` at most; once all are there, what of them is hidden. */
  pump(): void {
    const p = this.plants;
    if (!p || !this.treeBuf) return;
    if (this.written >= p.instances.byteLength) {
      const q = this.device.queue;
      this.hides.apply(p, this.edgeBuf && !this.edgesPending ? this.edges : null, {
        tree: (i, rows) => q.writeBuffer(this.treeBuf!, i * PLANT_FLOATS * 4, rows as unknown as BufferSource),
        indices: (first, data) => q.writeBuffer(this.indexBuf!, first * 4, data as unknown as BufferSource),
        edges: (first, data) => q.writeBuffer(this.edgeBuf!, first * 4, data as unknown as BufferSource),
      });
      return;
    }
    const n = Math.min(PLANT_UPLOAD_BYTES, p.instances.byteLength - this.written);
    this.device.queue.writeBuffer(this.treeBuf, this.written, p.instances.buffer as ArrayBuffer, p.instances.byteOffset + this.written, n);
    this.written += n;
  }

  /**
   * The edge lines are shown this frame: they are built the first time (`plantEdges.ts`), then written a slice a
   * frame. Called once a frame while they are.
   */
  wantEdges(): void {
    if (!this.plants || !this.structures) return;
    if (!this.edges) {
      const e = this.feed.want(this.plants);
      if (!e || !e.indices.length) return;
      this.edges = e;
      this.edgeBuf = this.device.createBuffer({ label: 'plant edges', size: e.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      this.bytes += e.indices.byteLength;
    }
    const all = this.edges.indices;
    if (!this.edgeBuf || this.edgesWritten >= all.byteLength) return;
    const n = Math.min(PLANT_UPLOAD_BYTES, all.byteLength - this.edgesWritten);
    this.device.queue.writeBuffer(this.edgeBuf, this.edgesWritten, all.buffer as ArrayBuffer, all.byteOffset + this.edgesWritten, n);
    this.edgesWritten += n;
  }

  /** Whether edge lines asked for are still being built or written (another frame is wanted). */
  get edgesPending(): boolean {
    return this.feed.building || (!!this.edges && this.edgesWritten < this.edges.indices.byteLength);
  }

  /** The edges of `plan`'s structure draws, each of the shape drawn; `wire` and its group 0 already set. */
  drawEdges(pass: GPURenderPassEncoder, plan: PlantPlan): void {
    if (!this.shapeBuf || !this.treeBuf || !this.edgeBuf || !this.edges || this.edgesPending) return;
    pass.setVertexBuffer(0, this.shapeBuf);
    pass.setVertexBuffer(1, this.treeBuf);
    pass.setIndexBuffer(this.edgeBuf, 'uint32');
    const l = plan.list;
    for (let i = plan.split; i < plan.draws; i++) {
      const o = (this.kindAt[l[i * 4]] + l[i * 4 + 1]) * EDGE_SPAN;
      const count = this.edges.spans[o + 1];
      if (count > 0) pass.drawIndexed(count, l[i * 4 + 3], this.edges.spans[o], 0, l[i * 4 + 2]);
    }
  }

  /** Whether some kind is drawn as a structure. */
  get structures(): boolean {
    return !!this.plants && this.plants.firstStructure < this.plants.kinds.length;
  }

  /**
   * This frame's runs, or null with nothing (yet) to draw: the kinds drawn as plants when `plants`, those drawn as
   * structures when `structures` (`PlantPlan.split` between them).
   */
  plan(params: FrameParams, bias = 1, want: { plants: boolean; structures: boolean } = { plants: true, structures: true }): PlantPlan | null {
    const p = this.plants;
    if (!p || this.pending) return null;
    frustumPlanes(params.viewProj, this.planes);
    this.planner.plan(p, this.planes, { camera: params.cameraPos, ...plantPixels(params.proj, params.height, params.perspective), bias, ...want });
    return this.planner.draws ? this.planner : null;
  }

  /** Group 1 of one of the plants' pipelines: the level's atlas (or the placeholder), the tile table, the flags. */
  atlasGroup(pipeline: GPURenderPipeline, atlas: PlantAtlas): GPUBindGroup {
    const key: [GPUTexture | null, number | null, GPUTexture | null] = [atlas.texture, atlas.levels, atlas.surface];
    if (key.some((k, i) => k !== this.groupsFor[i])) {
      this.groups.clear();
      this.groupsFor = key;
    }
    let group = this.groups.get(pipeline);
    if (!group) {
      const peel = pipeline === this.peel;
      group = this.device.createBindGroup({
        label: 'plants atlas',
        layout: pipeline.getBindGroupLayout(1),
        entries: [
          { binding: 0, resource: atlas.levels ? atlas.texture.createView({ mipLevelCount: atlas.levels }) : atlas.texture.createView() },
          { binding: 1, resource: atlas.sampler },
          { binding: 2, resource: { buffer: this.tileTable! } },
          { binding: 3, resource: { buffer: this.backed! } },
          // The mesh shader reads the surface atlas (normal, roughness, metal); the peel does not.
          ...(peel ? [] : [{ binding: 4, resource: atlas.surface.createView() }]),
        ],
      });
      this.groups.set(pipeline, group);
    }
    return group;
  }

  /**
   * Draws `plan`'s draws `from` to `to` (`PlantPlan.split` parts plants from structures), `which` of their indices,
   * with the pipeline and both groups already set.
   */
  draw(pass: GPURenderPassEncoder, plan: PlantPlan, from: number, to: number, which: PlantIndices = 'all'): void {
    if (!this.shapeBuf || !this.colourBuf || !this.uvBuf || !this.tileBuf || !this.indexBuf || !this.treeBuf || from >= to) return;
    pass.setVertexBuffer(0, this.shapeBuf);
    pass.setVertexBuffer(1, this.colourBuf);
    pass.setVertexBuffer(2, this.uvBuf);
    pass.setVertexBuffer(3, this.tileBuf);
    pass.setVertexBuffer(4, this.treeBuf);
    pass.setIndexBuffer(this.indexBuf, 'uint32');
    const l = plan.list;
    for (let i = from; i < to; i++) {
      const o = (this.kindAt[l[i * 4]] + l[i * 4 + 1]) * PLANT_SPAN;
      const solid = this.spans[o + 1];
      const glass = this.spans[o + 2];
      const first = which === 'glass' ? this.spans[o] + solid : this.spans[o];
      const count = which === 'all' ? solid + glass : which === 'solid' ? solid : glass;
      if (count > 0) pass.drawIndexed(count, l[i * 4 + 3], first, 0, l[i * 4 + 2]);
    }
  }

  /** Whether any of `plan`'s structure draws has glass (`PlantShape.glass`). */
  anyGlass(plan: PlantPlan): boolean {
    const l = plan.list;
    for (let i = plan.split; i < plan.draws; i++) if (this.spans[(this.kindAt[l[i * 4]] + l[i * 4 + 1]) * PLANT_SPAN + 2] > 0) return true;
    return false;
  }

  destroy(): void {
    this.free();
    this.plants = null;
  }
}
