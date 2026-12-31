import { beforeAll, describe, expect, it, vi } from 'vitest';
import { PipelinesAhead } from './ahead';
import { GpuBoxes } from './boxes';
import { GpuPost } from './post';
import { GpuRanges } from './ranges';
import { GpuSpawnMarks } from './spawnMarks';
import { GpuTerrain } from './terrain';
import { GpuVolumeContours } from './volumeContours';

beforeAll(() => {
  const flags = new Proxy({}, { get: () => 1 });
  for (const g of ['GPUBufferUsage', 'GPUTextureUsage', 'GPUShaderStage', 'GPUColorWrite']) vi.stubGlobal(g, flags);
});

/** A device that counts what is made on it. */
function device() {
  const n = { now: 0, ahead: 0, buffers: 0, textures: 0 };
  const thing = () => ({ createView: () => ({}), destroy: () => {}, getBindGroupLayout: () => ({}) });
  class Device {
    limits = { maxTextureArrayLayers: 256 };
    queue = { writeBuffer: () => {}, writeTexture: () => {} };
    createShaderModule() {
      // As a native object's methods: only on the object itself.
      if (!(this instanceof Device) || Object.getPrototypeOf(this) !== Device.prototype) throw new TypeError('Illegal invocation');
      return thing();
    }
    createBindGroupLayout = thing;
    createPipelineLayout = thing;
    createBindGroup = thing;
    createSampler = thing;
    createBuffer = () => (n.buffers++, thing());
    createTexture = () => (n.textures++, thing());
    createRenderPipeline = () => (n.now++, thing());
    createRenderPipelineAsync = async (d: { label: string }) => (n.ahead++, { ...thing(), label: d.label });
  }
  return { gpu: new Device() as unknown as GPUDevice, n };
}
const settle = () => new Promise((r) => setTimeout(r, 0));
const passes: Record<string, [(d: GPUDevice) => unknown, number]> = {
  terrain: [(d) => new GpuTerrain(d, 'rgba16float', 'depth32float', 'greater', {} as GPUBlendState), 1],
  boxes: [(d) => new GpuBoxes(d, 'rgba16float', 'depth32float', 'greater', {} as GPUBlendState), 4],
  ranges: [(d) => new GpuRanges(d, 'rgba16float', 'depth32float'), 3],
  spawnMarks: [(d) => new GpuSpawnMarks(d, 'bgra8unorm'), 2],
  volumeContours: [(d) => new GpuVolumeContours(d, 'bgra8unorm'), 1],
  post: [(d) => new GpuPost(d, 'bgra8unorm'), 3],
};

// Each of them held the GPU process, and every frame with it, where it was first drawn.
describe('passes first drawn later', () => {
  for (const [name, [make, count]] of Object.entries(passes))
    it(`${name}: its pipelines are compiled ahead, and nothing else of it made`, async () => {
      const { gpu, n } = device();
      const pass = new PipelinesAhead(gpu).plan(make);
      await settle();
      expect(n).toEqual({ now: 0, ahead: count, buffers: 0, textures: 0 });
      expect(pass()).toBeInstanceOf(Object);
      expect(n.now).toBe(0);
      expect(n.buffers + n.textures).toBeGreaterThan(0);
    });

  it('asked for before they are ready, it compiles them there', () => {
    const { gpu, n } = device();
    new PipelinesAhead(gpu).plan(passes.boxes[0])();
    expect(n.now).toBe(4);
  });

  it('hands each pass its own, in the order it asks', async () => {
    const { gpu } = device();
    const pass = new PipelinesAhead(gpu).plan((d) => new GpuBoxes(d, 'rgba16float', 'depth32float', 'greater', {} as GPUBlendState));
    await settle();
    const b = pass() as unknown as Record<string, { label: string }>;
    expect([b.shell.label, b.solid.label, b.depth.label, b.peel.label]).toEqual(['boxes shell', 'boxes solid', 'boxes depth', 'boxes peel']);
  });

  it('nothing more is compiled once the renderer is gone', async () => {
    const { gpu, n } = device();
    new PipelinesAhead(gpu, () => false).plan(passes.boxes[0]);
    await settle();
    expect(n.ahead).toBe(0);
  });
});
