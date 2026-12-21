import { frustumPlanes } from '../worldTiles';
import { PLANT_FLOATS, PLANT_UPLOAD_BYTES, PLANT_WGSL_VS, PlantPlan, plantPixels, plantShapes, type LevelPlants } from '../plants';
import type { FrameParams } from '../types';
import { MESH_NATIVE_WGSL } from './shaders';

/**
 * A level's plants on WebGPU (`../plants.ts`); the WebGL2 renderer's `plants.ts` does the same. The shapes in one
 * vertex, colour and index buffer, the trees in one instance buffer written a slice a frame when the level arrives
 * (nothing read back, nothing written per frame), then the patches in view (`PlantPlan`) as instanced draws from
 * their first tree. The pipeline is the level mesh's (`fsMesh`) with the plants' vertex stage, solid and
 * depth-writing as the ground; the caller binds its scene uniforms and a plain atlas group.
 */
export class GpuPlants {
  /** Null until compiled: made in the background (`createRenderPipelineAsync`), so a level's arrival holds no frame. */
  pipeline: GPURenderPipeline | null = null;
  private shapeBuf: GPUBuffer | null = null;
  private colourBuf: GPUBuffer | null = null;
  private indexBuf: GPUBuffer | null = null;
  private treeBuf: GPUBuffer | null = null;
  private plants: LevelPlants | null = null;
  private spans: Uint32Array = new Uint32Array(0);
  private kindAt: Uint32Array = new Uint32Array(0);
  private written = 0;
  private readonly planner = new PlantPlan();
  private readonly planes = new Float32Array(20);
  bytes = 0;

  constructor(
    private readonly device: GPUDevice,
    format: GPUTextureFormat,
    depthFormat: GPUTextureFormat,
    compare: GPUCompareFunction,
  ) {
    const module = device.createShaderModule({ label: 'plants', code: MESH_NATIVE_WGSL + PLANT_WGSL_VS });
    void device.createRenderPipelineAsync({
      label: 'plants',
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vsPlant',
        buffers: [
          {
            arrayStride: 24,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
            ],
          },
          { arrayStride: 12, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x3' }] },
          {
            arrayStride: PLANT_FLOATS * 4,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 5, offset: 0, format: 'float32x4' },
              { shaderLocation: 6, offset: 16, format: 'float32x4' },
              { shaderLocation: 7, offset: 32, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: { module, entryPoint: 'fsMesh', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: compare },
    }).then(
      (p) => {
        this.pipeline = p;
      },
      (e: unknown) => console.warn('plants: no pipeline', e),
    );
  }

  private free(): void {
    for (const b of [this.shapeBuf, this.colourBuf, this.indexBuf, this.treeBuf]) b?.destroy();
    this.shapeBuf = this.colourBuf = this.indexBuf = this.treeBuf = null;
    this.bytes = 0;
  }

  /** The level's plants (or none): the shapes at once, the trees' buffer made empty and filled by `pump`. */
  set(plants: LevelPlants | null): void {
    if (plants === this.plants) return;
    this.free();
    this.plants = plants && plants.count ? plants : null;
    this.written = 0;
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
    this.indexBuf = make('plant indices', s.indices, GPUBufferUsage.INDEX);
    this.treeBuf = this.device.createBuffer({ label: 'plants', size: Math.max(16, this.plants.instances.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.bytes = this.shapeBuf.size + this.colourBuf.size + this.indexBuf.size + this.treeBuf.size;
  }

  /** Whether trees are still to be written (another frame is wanted). */
  get pending(): boolean {
    return !!this.plants && (this.written < this.plants.instances.byteLength || !this.pipeline);
  }

  /** Writes the next slice of the trees, `PLANT_UPLOAD_BYTES` at most. */
  pump(): void {
    const p = this.plants;
    if (!p || !this.treeBuf || this.written >= p.instances.byteLength) return;
    const n = Math.min(PLANT_UPLOAD_BYTES, p.instances.byteLength - this.written);
    this.device.queue.writeBuffer(this.treeBuf, this.written, p.instances.buffer as ArrayBuffer, p.instances.byteOffset + this.written, n);
    this.written += n;
  }

  /** This frame's runs, or null with nothing (yet) to draw. */
  plan(params: FrameParams, bias = 1): PlantPlan | null {
    const p = this.plants;
    if (!p || this.pending || !this.pipeline) return null;
    frustumPlanes(params.viewProj, this.planes);
    this.planner.plan(p, this.planes, { camera: params.cameraPos, ...plantPixels(params.proj, params.height, params.perspective), bias });
    return this.planner.draws ? this.planner : null;
  }

  /** Draws `plan` with the pipeline and its bind groups already set. */
  draw(pass: GPURenderPassEncoder, plan: PlantPlan): void {
    if (!this.shapeBuf || !this.colourBuf || !this.indexBuf || !this.treeBuf) return;
    pass.setVertexBuffer(0, this.shapeBuf);
    pass.setVertexBuffer(1, this.colourBuf);
    pass.setVertexBuffer(2, this.treeBuf);
    pass.setIndexBuffer(this.indexBuf, 'uint32');
    const l = plan.list;
    for (let i = 0; i < plan.draws; i++) {
      const o = (this.kindAt[l[i * 4]] + l[i * 4 + 1]) * 2;
      pass.drawIndexed(this.spans[o + 1], l[i * 4 + 3], this.spans[o], 0, l[i * 4 + 2]);
    }
  }

  destroy(): void {
    this.free();
    this.plants = null;
  }
}
