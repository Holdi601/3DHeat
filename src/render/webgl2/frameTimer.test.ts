import { describe, expect, it } from 'vitest';
import { GlFrameTimer } from './frameTimer';

/** A WebGL2 context with timer queries: each query's result is the nanoseconds set for it when it ends. */
function fakeGl() {
  const results = new Map<object, number>();
  let next = 0;
  let open: object | null = null;
  const ext = { TIME_ELAPSED_EXT: 1, GPU_DISJOINT_EXT: 2 };
  const gl = {
    QUERY_RESULT_AVAILABLE: 10,
    QUERY_RESULT: 11,
    getExtension: () => ext,
    createQuery: () => ({}),
    deleteQuery: () => {},
    beginQuery: (_t: number, q: object) => (open = q),
    endQuery: () => {
      results.set(open!, next);
      open = null;
    },
    getQueryParameter: (q: object, p: number) => (p === 10 ? true : results.get(q)),
    getParameter: () => false,
    flush: () => {},
  };
  return { gl: gl as unknown as WebGL2RenderingContext, cost: (ns: number) => (next = ns) };
}

describe('GlFrameTimer', () => {
  it('reads a frame by pass: the named passes, and the rest between them', () => {
    const { gl, cost } = fakeGl();
    const t = new GlFrameTimer(gl);
    t.enabled = true;
    t.begin();
    cost(1e6); // before the scene
    t.timePass('scene', () => cost(4e6));
    cost(0);
    t.timeHeat(() => cost(2e6));
    cost(0);
    t.timePass('composite', () => cost(3e6));
    cost(5e5);
    t.end();
    t.begin(); // reads the frame before
    expect(t.frames.ms[0]).toBeCloseTo(4 + 2 + 3 + 1 + 0 + 0.5, 5);
    expect(t.heatFrames.ms[0]).toBeCloseTo(2, 5);
    const f = t.passFrames.frames[0];
    expect(f.scene).toBeCloseTo(4, 5);
    expect(f.heat).toBeCloseTo(2, 5);
    expect(f.composite).toBeCloseTo(3, 5);
    expect(f.rest).toBeCloseTo(1.5, 5);
  });

  it('draws a pass untimed while frames are not timed', () => {
    const { gl } = fakeGl();
    const t = new GlFrameTimer(gl);
    let drew = 0;
    t.timePass('scene', () => drew++);
    expect(drew).toBe(1);
    expect(t.passFrames.n).toBe(0);
  });
});
