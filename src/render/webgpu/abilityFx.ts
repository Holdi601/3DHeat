/** Abilities' areas and effects in WebGPU (`abilityFxShaders.ts`): one instanced draw under the units, one over them. */

import { GPU_DEPTH_TEST } from '../depth';
import type { AbilityFxDraw } from '../abilityFx';
import { FX_FLOATS, FX_UNIFORM_FLOATS, FX_WGSL, fxUniforms } from '../abilityFxShaders';
import type { FrameParams } from '../types';

const ATTRS: GPUVertexAttribute[] = Array.from({ length: FX_FLOATS / 4 }, (_, i) => ({ shaderLocation: i, offset: i * 16, format: 'float32x4' as const }));

export class GpuAbilityFx {
  private readonly uniforms: GPUBuffer;
  private readonly group: GPUBindGroup;
  private readonly bufs: [GPUBuffer | null, GPUBuffer | null] = [null, null];
  private readonly staging = new Float32Array(FX_UNIFORM_FLOATS);

  /** Its pipelines compiled off the GPU's main thread: at the first cast of a match they would hold the frame. */
  static async create(device: GPUDevice, sceneFormat: GPUTextureFormat, depthFormat: GPUTextureFormat): Promise<GpuAbilityFx> {
    const layout = device.createBindGroupLayout({ label: 'abilities', entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }] });
    const module = device.createShaderModule({ label: 'abilities', code: FX_WGSL });
    // Out comes light and cover apart, so that a glow only adds and smoke covers, in one draw.
    const blend: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' };
    const make = (label: string, vs: string, fs: string, depthCompare: GPUCompareFunction) =>
      device.createRenderPipelineAsync({
        label,
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module, entryPoint: vs, buffers: [{ arrayStride: FX_FLOATS * 4, stepMode: 'instance', attributes: ATTRS }] },
        fragment: { module, entryPoint: fs, targets: [{ format: sceneFormat, blend: { color: blend, alpha: blend } }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare },
      });
    const [ground, air] = await Promise.all([make("abilities' ground", 'vsGround', 'fsGround', 'always'), make("abilities' effects", 'vsAir', 'fsAir', GPU_DEPTH_TEST)]);
    return new GpuAbilityFx(device, layout, ground, air);
  }

  private constructor(
    private readonly device: GPUDevice,
    layout: GPUBindGroupLayout,
    private readonly ground: GPURenderPipeline,
    private readonly air: GPURenderPipeline,
  ) {
    this.uniforms = device.createBuffer({ label: "abilities' view", size: FX_UNIFORM_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.group = device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: this.uniforms } }] });
  }

  /** Hands over the frame's instances; before the pass that draws them. */
  prepare(params: FrameParams, fx: AbilityFxDraw): void {
    this.device.queue.writeBuffer(this.uniforms, 0, fxUniforms(params, this.staging));
    this.upload(0, fx.ground, fx.groundCount);
    this.upload(1, fx.air, fx.airCount);
  }

  private upload(at: 0 | 1, data: Float32Array, count: number): void {
    if (!count) return;
    const bytes = count * FX_FLOATS * 4;
    let b = this.bufs[at];
    if (!b || b.size < bytes) {
      b?.destroy();
      b = this.bufs[at] = this.device.createBuffer({ label: 'abilities', size: Math.max(4096, 2 ** Math.ceil(Math.log2(bytes))), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    }
    this.device.queue.writeBuffer(b, 0, data.buffer, data.byteOffset, bytes);
  }

  /** `over` false: the ground, right after the level and before the units; true: the effects, among what is see-through. */
  draw(pass: GPURenderPassEncoder, fx: AbilityFxDraw, over: boolean): void {
    const count = over ? fx.airCount : fx.groundCount;
    const buf = this.bufs[over ? 1 : 0];
    if (!count || !buf) return;
    pass.setPipeline(over ? this.air : this.ground);
    pass.setBindGroup(0, this.group);
    pass.setVertexBuffer(0, buf);
    pass.draw(6, count);
  }

  dispose(): void {
    this.uniforms.destroy();
    for (const b of this.bufs) b?.destroy();
  }
}
