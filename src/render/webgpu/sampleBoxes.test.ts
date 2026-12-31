import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Dataset } from '../../state/types';
import { BLOCK_ROWS, SampleBoxes } from '../sampleBoxes';
import { GpuSampleBoxes } from './sampleBoxes';

const N = BLOCK_ROWS + 5;
const dataset = { count: N, px: new Float32Array(N), py: new Float32Array(N), pz: new Float32Array(N), yaw: null, pitch: null, personId: new Uint32Array(N) } as unknown as Dataset;

beforeAll(() => {
  vi.stubGlobal('GPUBufferUsage', { INDEX: 1, COPY_DST: 2, STORAGE: 4 });
});

describe('the raw samples on the card', () => {
  it('compiles their pipeline in the background, and asks for frames until it draws', async () => {
    // Compiled where first drawn it held the switch to the raw samples for up to 0.9 s.
    let ready: (p: unknown) => void = () => {};
    const pipeline = { getBindGroupLayout: () => ({}) };
    const device = {
      createShaderModule: () => ({}),
      createBuffer: () => ({ destroy: () => {} }),
      queue: { writeBuffer: () => {} },
      createBindGroup: () => ({}),
      createRenderPipeline: () => {
        throw new Error('compiled in the frame');
      },
      createRenderPipelineAsync: vi.fn(() => new Promise((r) => (ready = r))),
    } as unknown as GPUDevice;
    const card = new GpuSampleBoxes(device, { box: { format: 'rgba16float' }, look: { format: 'rgba16float' }, depth: { format: 'depth32float', depthCompare: 'greater' } });
    const s = new SampleBoxes();
    let drawn = 0;
    const pass = { setPipeline: () => {}, setBindGroup: () => {}, setIndexBuffer: () => {}, drawIndexed: () => drawn++, draw: () => {} } as unknown as GPURenderPassEncoder;
    const frame = () => {
      s.frame({ owner: card, dataset, list: null, lo: 0, hi: N, look: [], shown: () => true, colours: new Float32Array(3), keep: null, room: 1e9 });
      card.upload(s);
      card.draw(pass, s, 'box', () => ({}) as GPUBindGroup);
    };
    for (let i = 0; i < 5; i++) frame();
    expect(drawn).toBe(0);
    expect(s.filling).toBe(true);
    expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(1);
    ready(pipeline);
    await Promise.resolve();
    await Promise.resolve();
    frame();
    expect(drawn).toBe(2);
    expect(s.filling).toBe(false);
  });
});
