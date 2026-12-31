import { afterEach, describe, expect, it, vi } from 'vitest';
import { putTogether, takeApart, type Hole } from './bufferPieces';
import { ModelLoader } from './modelLoader';
import { packParts } from './partTable';
import { shapeOf } from './shapeHash';

/** As it goes from a worker to the page: the pieces one by one, then the rest with its holes. */
function sent<T extends object>(value: T, buffers: ArrayBuffer[], least: number): { got: T; pieces: number; copied: number } {
  const { rest, holes, pieces } = takeApart(value, buffers, least);
  const came = pieces.map((b) => structuredClone(b, { transfer: [b] }));
  const left = buffers.filter((b) => b.byteLength > 0);
  const last = structuredClone({ rest, holes }, { transfer: left });
  putTogether(last.holes, came);
  return { got: last.rest, pieces: pieces.length, copied: pieces.filter((b) => b.byteLength > 0).length };
}

describe('a big result in pieces', () => {
  it('comes together as it was, what is shared still shared', () => {
    const vertices = new Float32Array(600).map((_, i) => i);
    const runs = new Uint32Array(vertices.buffer, 400, 50);
    const small = new Uint16Array([1, 2, 3]);
    const shape = { vertices, name: 'a crate', small };
    const value = { id: 3, vertices, none: null, plants: { shapes: [shape, shape], runs }, words: ['a', 'b'], when: new Date(5) };
    const want = structuredClone(value);
    const { got, pieces, copied } = sent(value, [vertices.buffer, small.buffer], 1000);
    expect(got).toEqual(want);
    // One big buffer, handed over whole; the small one went with the rest.
    expect([pieces, copied]).toEqual([1, 0]);
    expect(got.plants.shapes[0]).toBe(got.plants.shapes[1]);
    expect(got.vertices).toBe(got.plants.shapes[0].vertices);
    expect(got.plants.runs.buffer).toBe(got.vertices.buffer);
  });

  it('leaves the value itself as it was, and one without big buffers alone', () => {
    const big = new Uint8Array(5000);
    const value = { a: { big }, b: { big: new Uint8Array(10) } };
    const { rest } = takeApart(value, [big.buffer], 1000);
    expect(value.a.big).toBe(big);
    expect(rest).not.toBe(value);
    expect(rest.b).toBe(value.b);
    expect(takeApart(value, [big.buffer], 1e6)).toEqual({ rest: value, holes: [], pieces: [] });
  });
});

describe('the model loader', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks for the next piece of a level only when a frame was drawn', async () => {
    const posted: unknown[] = [];
    let worker!: { onmessage: (ev: { data: unknown }) => void };
    vi.stubGlobal('Worker', class {
      constructor() {
        worker = this as unknown as typeof worker;
      }
      postMessage = (m: unknown) => posted.push(m);
      terminate = () => {};
    });
    vi.useFakeTimers();
    const frames: (() => void)[] = [];
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f));
    try {
      const loader = new ModelLoader();
      const loading = loader.load({ name: 'a.glb' } as never, 1000);
      const id = (posted[0] as { id: number }).id;
      const vertices = new Float32Array([1, 2, 3, 0, 1, 0]);
      worker.onmessage({ data: { id, kind: 'piece', buffer: vertices.buffer } });
      vi.advanceTimersByTime(5);
      expect(posted.length).toBe(1);
      frames.shift()!();
      vi.advanceTimersByTime(0);
      expect(posted[1]).toEqual({ next: 1 });
      // A hidden page draws nothing: the level comes all the same.
      const indices = new Uint32Array([0, 0, 0]);
      worker.onmessage({ data: { id, kind: 'piece', buffer: indices.buffer } });
      vi.advanceTimersByTime(200);
      expect(posted[2]).toEqual({ next: 2 });
      const hole = (key: string, piece: number, type: Hole['type'], length: number) => ({ holder: null, key, piece, view: piece, type, offset: 0, length });
      worker.onmessage({ data: { id, kind: 'done', shape: 'abc', vertices: null, groundIndices: null, parts: packParts([], [], []), holes: [hole('vertices', 0, 'Float32Array', 6), hole('groundIndices', 1, 'Uint32Array', 3)] } });
      const level = await loading;
      expect([...level.vertices]).toEqual([1, 2, 3, 0, 1, 0]);
      expect([...level.indices]).toEqual([0, 0, 0]);
      expect(shapeOf(level.vertices)).toBe('abc');
    } finally {
      vi.useRealTimers();
    }
  });
});
