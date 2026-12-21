/** The people behind walls (`peopleThrough.ts`) on WebGPU: the engine's list, and the ones among the units the graphics card places. */

import { INSTANCE_STRIDE } from '../../figures/instances';
import { PEOPLE_BLOB_WGSL, PERSON_STRIDE, VERTS_A_PERSON } from '../peopleThrough';

export class GpuPeople {
  private list: GPURenderPipeline | null = null;
  private placed: GPURenderPipeline | null = null;
  private buffer: GPUBuffer | null = null;

  /** Its pipelines are compiled off the frame: nobody is drawn for the frames until they are there. */
  constructor(
    private readonly device: GPUDevice,
    colorFormat: GPUTextureFormat,
    depthFormat: GPUTextureFormat,
    blend: GPUBlendState,
  ) {
    const module = device.createShaderModule({ label: 'people', code: PEOPLE_BLOB_WGSL });
    const make = (entryPoint: string, stride: number, attributes: number) =>
      device.createRenderPipelineAsync({
        label: 'people',
        layout: 'auto',
        vertex: { module, entryPoint, buffers: [{ arrayStride: stride * 4, stepMode: 'instance', attributes: Array.from({ length: attributes }, (_, k) => ({ shaderLocation: k, offset: k * 16, format: 'float32x4' as const })) }] },
        fragment: { module, entryPoint: 'fsPeople', targets: [{ format: colorFormat, blend }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: 'always' },
      });
    const failed = (err: unknown) => console.warn('people behind walls: pipeline failed to compile', err);
    make('vsPeople', PERSON_STRIDE, 2).then((p) => (this.list = p), failed);
    make('vsPlaced', INSTANCE_STRIDE, 4).then((p) => (this.placed = p), failed);
  }

  /** `group`: the scene uniform's group for a pipeline. `placed`: draws the placed units' instances (`GpuTracks.drawPeople`). */
  draw(pass: GPURenderPassEncoder, people: { data: Float32Array; count: number } | null, placed: ((pass: GPURenderPassEncoder) => void) | null, group: (p: GPURenderPipeline, key: string) => GPUBindGroup): void {
    if (people?.count && this.list) {
      const bytes = people.count * PERSON_STRIDE * 4;
      if (!this.buffer || this.buffer.size < bytes) {
        this.buffer?.destroy();
        this.buffer = this.device.createBuffer({ label: 'people', size: Math.max(4096, bytes * 2), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      }
      this.device.queue.writeBuffer(this.buffer, 0, people.data.buffer, people.data.byteOffset, bytes);
      pass.setPipeline(this.list);
      pass.setBindGroup(0, group(this.list, 'people'));
      pass.setVertexBuffer(0, this.buffer);
      pass.draw(VERTS_A_PERSON, people.count);
    }
    if (placed && this.placed) {
      pass.setPipeline(this.placed);
      pass.setBindGroup(0, group(this.placed, 'peoplePlaced'));
      placed(pass);
    }
  }

  dispose(): void {
    this.buffer?.destroy();
    this.buffer = null;
  }
}
