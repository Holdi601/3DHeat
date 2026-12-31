import { boxIndices, SIDE_INDICES, type SampleBoxes } from '../sampleBoxes';
import { SAMPLE_BOX_WGSL } from './shaders';

/** The boxes' pipeline, or their look lines'. */
type Kind = 'box' | 'look';

/** The raw samples' boxes on the card, a buffer a block (`render/sampleBoxes.ts`), read by the vertex shader itself. */
export class GpuSampleBoxes {
  private readonly bufs = new Map<number, { buf: GPUBuffer; groups: Partial<Record<Kind, GPUBindGroup>> }>();
  private readonly module: GPUShaderModule;
  private readonly indices: GPUBuffer;
  /** Null until compiled: made in the background, so the switch to the raw samples holds no frame. */
  private readonly made: Partial<Record<Kind, GPURenderPipeline | null>> = {};

  constructor(
    private readonly device: GPUDevice,
    private readonly targets: { box: GPUColorTargetState; look: GPUColorTargetState; depth: Omit<GPUDepthStencilState, 'depthWriteEnabled'> },
  ) {
    this.module = device.createShaderModule({ label: 'sample boxes', code: SAMPLE_BOX_WGSL });
    const idx = boxIndices();
    this.indices = device.createBuffer({ label: 'sample box indices', size: idx.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.indices, 0, idx);
    this.pipeline('box');
  }

  /** The kind's pipeline, asked for once; null while it is compiled. */
  private pipeline(kind: Kind): GPURenderPipeline | null {
    const had = this.made[kind];
    if (had !== undefined) return had;
    this.made[kind] = null;
    const box = kind === 'box';
    const desc: GPURenderPipelineDescriptor = {
      label: `sample ${kind}`,
      layout: 'auto',
      vertex: { module: this.module, entryPoint: box ? 'vsBox' : 'vsBoxLook' },
      fragment: { module: this.module, entryPoint: box ? 'fsBox' : 'fsBoxLook', targets: [this.targets[kind]] },
      primitive: { topology: box ? 'triangle-list' : 'line-list' },
      depthStencil: { ...this.targets.depth, depthWriteEnabled: box },
    };
    this.device.createRenderPipelineAsync(desc).then(
      (p) => (this.made[kind] = p),
      (e: unknown) => {
        this.failed = true;
        console.error(`${desc.label}: no pipeline`, e);
      },
    );
    return null;
  }

  private failed = false;

  /** What came since the last frame goes up, what is over goes. */
  upload(s: SampleBoxes): void {
    for (const id of s.takeGone()) {
      this.bufs.get(id)?.buf.destroy();
      this.bufs.delete(id);
    }
    for (const { block } of s.draws) {
      if (!block.data) continue;
      const buf = this.device.createBuffer({ label: 'sample boxes', size: block.data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.device.queue.writeBuffer(buf, 0, block.data as Uint32Array<ArrayBuffer>);
      this.bufs.set(block.id, { buf, groups: {} });
      s.took(block);
    }
  }

  /** Draws what `s` names of the blocks; `scene`: the scene's uniforms for the pipeline. Nothing, and frames asked for (`compiling`), until it is compiled. */
  draw(pass: GPURenderPassEncoder, s: SampleBoxes, kind: Kind, scene: (p: GPURenderPipeline) => GPUBindGroup): void {
    const p = this.pipeline(kind);
    if (!p) {
      s.compiling = !this.failed;
      return;
    }
    pass.setPipeline(p);
    pass.setBindGroup(0, scene(p));
    if (kind === 'box') pass.setIndexBuffer(this.indices, 'uint32');
    for (const d of s.draws) {
      const b = this.bufs.get(d.block.id);
      if (!b) continue;
      pass.setBindGroup(1, (b.groups[kind] ??= this.device.createBindGroup({ layout: p.getBindGroupLayout(1), entries: [{ binding: 0, resource: { buffer: b.buf } }] })));
      if (kind === 'box') pass.drawIndexed(d.count * SIDE_INDICES, 1, d.first * SIDE_INDICES);
      else pass.draw(d.count * 2, 1, d.first * 2);
    }
  }

  destroy(): void {
    for (const b of this.bufs.values()) b.buf.destroy();
    this.bufs.clear();
    this.indices.destroy();
  }
}
