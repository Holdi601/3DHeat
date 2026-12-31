/**
 * The capture zones' discs in WebGPU (`zoneShaders.ts`): the vertices
 * uploaded when they are a new array, the zones' state written into a small
 * buffer a frame, which grows with the zones. On the ground in the scene pass (depth tested, not
 * written), or without depth (`xray`): over the finished picture, or in the
 * scene under the units (`FrameParams.objectivesUnder`).
 */

/** Where a draw goes: on the ground, through it under the units, or over the picture. */
export type ZoneSlot = 'ground' | 'under' | 'top';

import { GPU_DEPTH_TEST } from '../depth';
import type { FrameParams } from '../types';
import { ZONE_MIN_PX, ZONE_UNIFORM_BYTES, ZONE_VERTEX_FLOATS, ZONE_WGSL } from '../zoneShaders';

type ZoneDraw = NonNullable<FrameParams['objectiveZones']>;

interface Slot {
  pipeline: GPURenderPipeline;
  uniforms: GPUBuffer;
  /** Made again with a larger `state` buffer. */
  group: GPUBindGroup | null;
}

export class GpuZones {
  private buffer: GPUBuffer | null = null;
  private data: Float32Array | null = null;
  private state: GPUBuffer | null = null;
  private readonly slots: Record<ZoneSlot, Slot>;
  private readonly staging = new Float32Array(ZONE_UNIFORM_BYTES / 4);

  /**
   * Made with its pipelines compiled off the GPU's main thread (`createRenderPipelineAsync`): compiled where they
   * were first drawn, as a match finished loading, they held the browser's GPU process and its frames.
   */
  static async create(device: GPUDevice, sceneFormat: GPUTextureFormat, depthFormat: GPUTextureFormat, canvasFormat: GPUTextureFormat): Promise<GpuZones> {
    const d = GpuZones.descriptors(device, sceneFormat, depthFormat, canvasFormat);
    const [ground, under, top] = await Promise.all([d.ground, d.under, d.top].map((x) => device.createRenderPipelineAsync(x)));
    return new GpuZones(device, sceneFormat, depthFormat, canvasFormat, { ground, under, top });
  }

  /** The three slots' pipelines: on the ground, under the units, over the picture. */
  private static descriptors(
    device: GPUDevice,
    sceneFormat: GPUTextureFormat,
    depthFormat: GPUTextureFormat,
    canvasFormat: GPUTextureFormat,
  ): Record<ZoneSlot, GPURenderPipelineDescriptor> {
    const module = device.createShaderModule({ label: 'zones', code: ZONE_WGSL });
    const desc = (label: string, format: GPUTextureFormat, depth: GPUCompareFunction | null): GPURenderPipelineDescriptor => ({
      label,
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vsZone',
        buffers: [
          {
            arrayStride: ZONE_VERTEX_FLOATS * 4,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: {
        module,
        entryPoint: 'fsZone',
        targets: [
          {
            format,
            blend: {
              color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
              alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list' },
      // In the scene pass the depth attachment is there either way; under the units it is not tested.
      ...(depth ? { depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: depth } } : {}),
    });
    return {
      ground: desc('zones on the ground', sceneFormat, GPU_DEPTH_TEST),
      under: desc('zones under the units', sceneFormat, 'always'),
      top: desc('zones over the picture', canvasFormat, null),
    };
  }

  /** `made`: the pipelines compiled ahead (`create`); without, compiled here. */
  constructor(
    private readonly device: GPUDevice,
    sceneFormat: GPUTextureFormat,
    depthFormat: GPUTextureFormat,
    canvasFormat: GPUTextureFormat,
    made?: Record<ZoneSlot, GPURenderPipeline>,
  ) {
    const d = made ? null : GpuZones.descriptors(device, sceneFormat, depthFormat, canvasFormat);
    const make = (slot: ZoneSlot): Slot => {
      const pipeline = made ? made[slot] : device.createRenderPipeline(d![slot]);
      const uniforms = device.createBuffer({ label: `${pipeline.label} uniforms`, size: ZONE_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      return { pipeline, uniforms, group: null };
    };
    this.slots = { ground: make('ground'), under: make('under'), top: make('top') };
  }

  /** Uploads what the draw needs; call before the pass that draws (`draw`). */
  prepare(params: FrameParams, z: ZoneDraw, slot: ZoneSlot): void {
    if (!z.count) return;
    if (this.data !== z.verts || !this.buffer) {
      const bytes = z.count * ZONE_VERTEX_FLOATS * 4;
      if (!this.buffer || this.buffer.size < bytes) {
        this.buffer?.destroy();
        this.buffer = this.device.createBuffer({ label: 'zones', size: bytes, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      }
      this.device.queue.writeBuffer(this.buffer, 0, z.verts.buffer, z.verts.byteOffset, bytes);
      this.data = z.verts;
    }
    const u = this.staging;
    u.set(params.viewProjRel, 0);
    u[16] = (params.proj[5] * params.height) / 2;
    u[17] = ZONE_MIN_PX * (globalThis.devicePixelRatio || 1);
    u[18] = slot === 'ground' ? 0 : z.xray;
    u[19] = 0;
    u.set(params.origin, 20);
    const s = this.slots[slot];
    this.device.queue.writeBuffer(s.uniforms, 0, u);
    if (!this.state || this.state.size < z.state.byteLength) {
      this.state?.destroy();
      this.state = this.device.createBuffer({ label: "zones' state", size: Math.max(1024, z.state.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      for (const x of Object.values(this.slots)) x.group = null;
    }
    this.device.queue.writeBuffer(this.state, 0, z.state.buffer, z.state.byteOffset, z.state.byteLength);
    s.group ??= this.device.createBindGroup({
      layout: s.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: s.uniforms } },
        { binding: 1, resource: { buffer: this.state } },
      ],
    });
  }

  draw(pass: GPURenderPassEncoder, z: ZoneDraw, slot: ZoneSlot): void {
    if (!z.count || !this.buffer) return;
    const s = this.slots[slot];
    if (!s.group) return;
    pass.setPipeline(s.pipeline);
    pass.setBindGroup(0, s.group);
    pass.setVertexBuffer(0, this.buffer);
    pass.draw(z.count);
  }

  dispose(): void {
    this.buffer?.destroy();
    this.state?.destroy();
    for (const s of Object.values(this.slots)) s.uniforms.destroy();
  }
}
