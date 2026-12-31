import { describe, expect, it } from 'vitest';
import { SceneGroups } from './sceneGroups';

const pipeline = () => {
  const layout = {};
  return { getBindGroupLayout: () => layout } as unknown as GPURenderPipeline;
};

describe('the scene bind groups', () => {
  it('are of the layout of the pipeline they are drawn with, also for two pipelines at one offset', () => {
    // The raw samples' cubes took the group made for the live cubes: the whole view went black.
    let made = 0;
    const device = { createBindGroup: (d: GPUBindGroupDescriptor) => (made++, { layout: d.layout }) } as unknown as GPUDevice;
    const groups = new SceneGroups(device, (offset) => ({ buffer: {} as GPUBuffer, offset, size: 16 }));
    const cube = pipeline();
    const kept = pipeline();
    const layoutOf = (g: GPUBindGroup) => (g as unknown as { layout: unknown }).layout;
    expect(layoutOf(groups.get(cube, 256))).toBe(cube.getBindGroupLayout(0));
    expect(layoutOf(groups.get(kept, 256))).toBe(kept.getBindGroupLayout(0));
    // Made once a pipeline and offset, and again only when the uniforms' buffer is another one.
    const first = groups.get(kept, 256);
    expect(groups.get(kept, 256)).toBe(first);
    expect(made).toBe(2);
    groups.get(kept, 512);
    expect(made).toBe(3);
    groups.clear();
    expect(groups.get(kept, 256)).not.toBe(first);
  });
});
