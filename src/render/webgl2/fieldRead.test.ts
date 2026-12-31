import { describe, expect, it } from 'vitest';
import { FieldReader, gridSize } from './fieldRead';

/** A context that writes down its calls; the fence passes after `polls` looks at it. */
function fakeGl(polls: number) {
  const calls: string[] = [];
  let looks = 0;
  let bytes = 0;
  const names: Record<string, unknown> = {
    clientWaitSync: () => (calls.push('clientWaitSync'), ++looks > polls ? 'CONDITION_SATISFIED' : 'TIMEOUT_EXPIRED'),
    getBufferSubData: (_t: unknown, _o: number, to: Float32Array) => {
      calls.push('getBufferSubData');
      bytes += to.byteLength;
      to.fill(2);
    },
    isContextLost: () => false,
  };
  const gl = new Proxy(names, {
    get: (o, k: string) => {
      if (k in o) return o[k];
      // Constants by their own name; every other call returns a new object.
      return /^[A-Z0-9_]+$/.test(k) ? k : () => (calls.push(k), {});
    },
  });
  return { gl: gl as unknown as WebGL2RenderingContext, calls, bytes: () => bytes };
}

const FBO = {} as WebGLFramebuffer;

describe('FieldReader', () => {
  it('fetches the few texels asked for of a big target, not the target', async () => {
    const f = fakeGl(3);
    const r = (await new FieldReader(f.gl, true, async () => {}).read(FBO, 2560, 1440, 40_000))!;
    expect(r.w * r.h).toBeLessThanOrEqual(40_000);
    expect(r.w * r.h).toBeGreaterThan(38_000);
    expect(f.bytes()).toBe(r.w * r.h * 16);
    expect(f.calls.filter((c) => c === 'blitFramebuffer')).toHaveLength(1);
    // Whatever box a pass left on: the whole field is metered.
    expect(f.calls.indexOf('disable')).toBeGreaterThanOrEqual(0);
    expect(f.calls.indexOf('disable')).toBeLessThan(f.calls.indexOf('blitFramebuffer'));
  });

  it('asks nothing of the context that waits for the queue: no errors, no parameters, no read before the fence passed', async () => {
    const f = fakeGl(5);
    const reader = new FieldReader(f.gl, true, async () => {});
    for (let i = 0; i < 3; i++) await reader.read(FBO, 1600, 900, 40_000);
    for (const c of ['getError', 'getParameter', 'finish', 'checkFramebufferStatus', 'getFramebufferAttachmentParameter']) expect(f.calls).not.toContain(c);
    const read = f.calls.indexOf('getBufferSubData');
    expect(f.calls.slice(0, read).filter((c) => c === 'clientWaitSync')).toHaveLength(6);
    // The small target and the buffer are made once.
    expect(f.calls.filter((c) => c === 'texStorage2D')).toHaveLength(1);
    expect(f.calls.filter((c) => c === 'bufferData')).toHaveLength(1);
  });

  it('reads a small target, or a whole one, as it is', async () => {
    const f = fakeGl(0);
    const reader = new FieldReader(f.gl, true, async () => {});
    expect(await reader.read(FBO, 100, 50, 40_000)).toMatchObject({ w: 100, h: 50 });
    expect(await reader.read(FBO, 1600, 900, Infinity)).toMatchObject({ w: 1600, h: 900 });
    expect(f.calls).not.toContain('blitFramebuffer');
  });

  it('gives null while another read is under way', async () => {
    const f = fakeGl(2);
    const reader = new FieldReader(f.gl, true, async () => {});
    const first = reader.read(FBO, 100, 50, 1000);
    expect(await reader.read(FBO, 100, 50, 1000)).toBeNull();
    expect(await first).not.toBeNull();
  });
});

describe('gridSize', () => {
  it('keeps the shape and never passes the most asked for', () => {
    for (const [w, h, max] of [[2560, 1440, 40_000], [3840, 300, 40_000], [5000, 1, 100], [7, 9000, 5000]]) {
      const g = gridSize(w, h, max);
      expect(g.w * g.h).toBeLessThanOrEqual(max);
      expect(g.w).toBeGreaterThan(0);
      expect(g.h).toBeGreaterThan(0);
    }
  });
});
