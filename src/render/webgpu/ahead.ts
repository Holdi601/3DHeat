/**
 * Passes first drawn long after the start (a tiled terrain, the engagement ranges, spawn marks, ...) with their
 * pipelines compiled in the background from the start: compiled where first drawn, each held the browser's GPU
 * process, and with it every frame, for tens of milliseconds and more.
 *
 * `make` is the pass's constructor as it is. It is run once with a device that only takes down the pipelines it asks
 * for (no buffer, no texture is made), and when the pass is needed once more with the real one, which hands it the
 * compiled ones. Asked for before they are ready, it compiles them there, as before.
 */
export class PipelinesAhead {
  /** One pass's pipelines at a time: a start compiles enough of its own. */
  private line: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly device: GPUDevice,
    private readonly wanted: () => boolean = () => true,
  ) {}

  plan<T>(make: (device: GPUDevice) => T): () => T {
    let made: GPURenderPipeline[] | null = null;
    this.line = this.line
      .then(async () => {
        if (!this.wanted()) return;
        const asked: GPURenderPipelineDescriptor[] = [];
        make(noting(this.device, asked));
        made = await Promise.all(asked.map((d) => this.device.createRenderPipelineAsync(d)));
      })
      .catch((e: unknown) => {
        if (this.wanted()) console.error('WebGPU: pipelines compiled ahead', e);
      });
    return () => make(made ? handing(this.device, made) : this.device);
  }
}

/** What a pipeline's descriptor is made of: really made. Everything else is a stand-in. */
const REAL = new Set<PropertyKey>(['createShaderModule', 'createBindGroupLayout', 'createPipelineLayout', 'limits', 'features']);

/** An object that takes any call and hands out another of its kind. */
function standIn(): unknown {
  const f = () => standIn();
  return new Proxy(f, { get: (_, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => 0 : standIn()) });
}

function noting(device: GPUDevice, asked: GPURenderPipelineDescriptor[]): GPUDevice {
  return new Proxy(device, {
    get(d, k) {
      if (k === 'createRenderPipeline')
        return (desc: GPURenderPipelineDescriptor) => {
          asked.push(desc);
          return standIn();
        };
      return REAL.has(k) ? own(d, k) : standIn();
    },
  });
}

function handing(device: GPUDevice, made: readonly GPURenderPipeline[]): GPUDevice {
  let n = 0;
  return new Proxy(device, {
    get(d, k) {
      // Past the constructor's own, a pipeline is compiled as anywhere.
      if (k === 'createRenderPipeline') return (desc: GPURenderPipelineDescriptor) => (n < made.length ? made[n++] : d.createRenderPipeline(desc));
      return own(d, k);
    },
  });
}

/** A native object's member, its methods called on the object itself and not on the proxy. */
function own(d: GPUDevice, k: PropertyKey): unknown {
  const v = Reflect.get(d, k, d) as unknown;
  return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(d) : v;
}
