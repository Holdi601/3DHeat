import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CaptureTarget } from './captureTarget';

describe('the picture a frame is read back from', () => {
  beforeAll(() => {
    vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 1, COPY_SRC: 2 });
    vi.stubGlobal('GPUBufferUsage', { COPY_DST: 1, MAP_READ: 2 });
  });
  afterAll(() => vi.unstubAllGlobals());

  it('is made again when only the height of the view changed', () => {
    const made: { size: number[]; destroyed: boolean }[] = [];
    const device = {
      createTexture: (d: { size: number[] }) => {
        const t = { size: d.size, destroyed: false, destroy: () => (t.destroyed = true) };
        made.push(t);
        return t;
      },
      createBuffer: (d: { size: number }) => ({ size: d.size, destroy: () => {} }),
    } as unknown as GPUDevice;
    const c = new CaptureTarget(device, 'bgra8unorm');
    c.ensure(944, 584);
    c.ensure(944, 584);
    expect(made.length).toBe(1);
    c.ensure(944, 628);
    expect(made.map((m) => m.size)).toEqual([[944, 584], [944, 628]]);
    expect(made[0].destroyed).toBe(true);
    expect((c.buffer as unknown as { size: number }).size).toBe(3840 * 628);
    expect([c.width, c.height, c.stride]).toEqual([944, 628, 3840]);
  });
});
