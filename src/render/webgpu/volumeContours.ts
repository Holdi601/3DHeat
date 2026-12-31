/**
 * Where the volumes cut the level, in WebGPU (`render/volumeContours.ts`): one
 * fullscreen draw over the scene's depth inside the composite pass, blended
 * over the picture. Two small uniform buffers, written each frame it draws.
 */

import { GPU_VOLUMES, VOL_TEX_ROWS, VOL_TEX_WIDTH, volumeTexels } from '../../volumes/gpu';
import { GPU_DEPTH_CLEAR } from '../depth';
import type { FrameParams } from '../types';
import { CONTOUR_UNIFORM_BYTES as CONTOUR_BYTES, invert4, volumeContourWgsl, type VolumeContourDraw } from '../volumeContours';

export class GpuVolumeContours {
  private readonly pipeline: GPURenderPipeline;
  private readonly volumes: GPUTexture;
  private readonly volumesView: GPUTextureView;
  private readonly uniforms: GPUBuffer;
  private block: Float32Array | null = null;
  private group: GPUBindGroup | null = null;
  private groupDepth: GPUTextureView | null = null;
  private readonly staging = new Float32Array(CONTOUR_BYTES / 4);
  private readonly inv = new Float32Array(16);

  constructor(
    private readonly device: GPUDevice,
    format: GPUTextureFormat,
  ) {
    const module = device.createShaderModule({ label: 'volume contours', code: volumeContourWgsl() });
    this.pipeline = device.createRenderPipeline({
      label: 'volume contours',
      layout: 'auto',
      vertex: { module, entryPoint: 'vsContour' },
      fragment: {
        module,
        entryPoint: 'fsContour',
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
    });
    // A texture, not a uniform block: see `volumes/gpu.ts`.
    this.volumes = device.createTexture({ label: 'volume contours: volumes', size: [VOL_TEX_WIDTH, VOL_TEX_ROWS], format: 'rgba32uint', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    this.volumesView = this.volumes.createView();
    this.uniforms = device.createBuffer({ label: 'volume contours', size: CONTOUR_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  /** Writes what the draw needs; call before the pass. */
  prepare(params: FrameParams, c: VolumeContourDraw, depth: GPUTextureView, width: number, height: number): void {
    // The same object while nothing changes (`volumeContourDraw`): the block goes up once.
    if (this.block !== c.block) {
      this.device.queue.writeTexture({ texture: this.volumes }, volumeTexels(c.block) as unknown as BufferSource, { bytesPerRow: VOL_TEX_WIDTH * 16 }, [VOL_TEX_WIDTH, VOL_TEX_ROWS]);
      this.block = c.block;
    }
    const u = this.staging;
    const at = GPU_VOLUMES.volumes * 4;
    u.set(c.colors, 0);
    u.set(invert4(params.viewProjRel, this.inv), at);
    u[at + 16] = width;
    u[at + 17] = height;
    u[at + 18] = GPU_DEPTH_CLEAR;
    u[at + 19] = params.origin[0];
    // The canvas is the whole target here: it starts at 0, 0 (two lanes that stay 0).
    u[at + 22] = params.origin[1];
    u[at + 23] = params.origin[2];
    this.device.queue.writeBuffer(this.uniforms, 0, u);
    if (this.groupDepth !== depth || !this.group) {
      this.group = this.device.createBindGroup({
        label: 'volume contours',
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.volumesView },
          { binding: 1, resource: { buffer: this.uniforms } },
          { binding: 2, resource: depth },
        ],
      });
      this.groupDepth = depth;
    }
  }

  draw(pass: GPURenderPassEncoder): void {
    if (!this.group) return;
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.group);
    pass.draw(3);
  }

  dispose(): void {
    this.volumes.destroy();
    this.uniforms.destroy();
  }
}
