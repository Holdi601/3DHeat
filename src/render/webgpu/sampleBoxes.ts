import { BOX_WORDS, type SampleBoxes } from '../sampleBoxes';

/** The attributes of a kept box (`BOX_WORDS`) for the cubes' shader, or the look lines' (whose first is one lower). */
export function boxAttributes(first: number): GPUVertexAttribute[] {
  return [
    { shaderLocation: first, offset: 0, format: 'float32x3' },
    { shaderLocation: first + 1, offset: 12, format: 'unorm8x4' },
    { shaderLocation: first + 2, offset: 16, format: 'float32x2' },
  ];
}

/** The raw samples' boxes on the card, a buffer a block (`render/sampleBoxes.ts`). */
export class GpuSampleBoxes {
  private bufs = new Map<number, GPUBuffer>();

  constructor(private readonly device: GPUDevice) {}

  /** What came since the last frame goes up, what is over goes. */
  upload(s: SampleBoxes): void {
    for (const id of s.takeGone()) {
      this.bufs.get(id)?.destroy();
      this.bufs.delete(id);
    }
    for (const { block } of s.draws) {
      if (!block.data) continue;
      const buf = this.device.createBuffer({ label: 'sample boxes', size: block.data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      this.device.queue.writeBuffer(buf, 0, block.data as Uint32Array<ArrayBuffer>);
      this.bufs.set(block.id, buf);
      s.took(block);
    }
  }

  /** `draw` once a block with its boxes bound as vertex buffer 1. */
  each(pass: GPURenderPassEncoder, s: SampleBoxes, draw: (count: number) => void): void {
    for (const d of s.draws) {
      const buf = this.bufs.get(d.block.id);
      if (!buf) continue;
      pass.setVertexBuffer(1, buf, d.first * BOX_WORDS * 4);
      draw(d.count);
    }
  }

  destroy(): void {
    for (const b of this.bufs.values()) b.destroy();
    this.bufs.clear();
  }
}
