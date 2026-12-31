/**
 * The bind groups holding the scene's uniforms, one a pipeline and offset.
 * By the pipeline itself, not by a name: each has a layout of its own
 * (`layout: 'auto'`), and a group made for one drawn with another loses the
 * whole frame, black and without a word on the page.
 */
export class SceneGroups {
  private groups = new WeakMap<GPURenderPipeline, Map<number, GPUBindGroup>>();

  constructor(
    private readonly device: GPUDevice,
    private readonly uniforms: (offset: number) => GPUBufferBinding,
  ) {}

  get(pipeline: GPURenderPipeline, offset: number): GPUBindGroup {
    let own = this.groups.get(pipeline);
    if (!own) this.groups.set(pipeline, (own = new Map()));
    let g = own.get(offset);
    if (!g) {
      g = this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: this.uniforms(offset) }] });
      own.set(offset, g);
    }
    return g;
  }

  /** The uniforms' buffer is another one: every group is made again. */
  clear(): void {
    this.groups = new WeakMap();
  }
}
