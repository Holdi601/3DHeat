import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ModelResponse } from './modelWorker';
import { compactGeometry, compactSets } from './simplify';

/** Numbers that look random and are the same every time. */
function rng(seed: number): () => number {
  let s = seed;
  return () => ((s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0) / 2 ** 32;
}

function columns(count: number) {
  const fill = <T extends Float32Array | Uint16Array | Uint32Array>(a: T, by: number): T => a.map((_, i) => i * by) as T;
  return {
    vertices: fill(new Float32Array(count * 6), 1),
    colours: fill(new Float32Array(count * 3), 0.5),
    uvs: fill(new Float32Array(count * 2), 0.25),
    uvTiles: fill(new Uint16Array(count), 1),
    blend: fill(new Uint32Array(count), 3),
  };
}

describe('compactSets', () => {
  it('gives the numbers and columns compactGeometry gives for the sets one after another', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const r = rng(seed);
      const count = 1 + Math.floor(r() * 60);
      // Few or many of the vertices used, in any order.
      const sets = Array.from({ length: 4 }, () => new Uint32Array(Math.floor(r() * 40) * 3).map(() => Math.floor(r() * count)));
      const all = new Uint32Array(sets.reduce((a, s) => a + s.length, 0));
      let at = 0;
      for (const s of sets) {
        all.set(s, at);
        at += s.length;
      }
      const c = columns(count);
      const want = compactGeometry(c.vertices, all, c.colours, c.uvs, c.uvTiles, c.blend);
      const got = compactSets(columns(count), sets);
      expect(sets.flatMap((s) => [...s])).toEqual([...want.indices]);
      for (const k of ['vertices', 'colours', 'uvs', 'uvTiles', 'blend'] as const) {
        expect(got[k]).toEqual(want[k]);
        // Handed over whole: nothing beside it in its store.
        expect(got[k]!.buffer.byteLength).toBe(got[k]!.byteLength);
      }
      for (let v = 0; v < count; v++) expect(got.map[v] === -1).toBe(!all.includes(v));
    }
  });

  it('makes no second copy of a level whose vertices are all used', () => {
    const c = columns(4);
    const set = new Uint32Array([3, 1, 0, 0, 1, 2]);
    const got = compactSets(c, [set]);
    expect(got.vertices).toBe(c.vertices);
    expect(got.colours).toBe(c.colours);
    expect([...set]).toEqual([0, 1, 2, 2, 1, 3]);
    expect(got.vertices[0]).toBe(18);
  });

  it('leaves out columns the vertices have none of, or too little', () => {
    const got = compactSets({ ...columns(3), colours: null, uvs: new Float32Array(2) }, [new Uint32Array([2, 1, 0])]);
    expect(got.colours).toBeNull();
    expect(got.uvs).toBeNull();
  });
});

describe('the model worker', () => {
  const said: Array<{ r: ModelResponse; transfer: Transferable[] }> = [];
  const self = { postMessage: (r: ModelResponse, transfer: Transferable[] = []) => void said.push({ r, transfer }), onmessage: null as null | ((e: MessageEvent) => Promise<void>) };
  beforeAll(async () => {
    vi.stubGlobal('self', self);
    await import('./modelWorker');
  });
  afterAll(() => vi.unstubAllGlobals());

  it('hands a level over with its sets in one numbering, the glass behind the structures', async () => {
    const quad = (y: number, x = 0) => [x, y, 0, x, y, 4, x + 4, y, 0, x + 4, y, 4].flat();
    const wall = [0, 0, 0, 0, 5, 0, 4, 0, 0, 4, 5, 0];
    const places = [quad(0), wall, wall.map((v, i) => (i % 3 === 2 ? 2 : v)), quad(1, 20)];
    const idx = new Uint16Array([0, 1, 2, 2, 1, 3]);
    const bin = new Uint8Array(4 * 48 + 12);
    places.forEach((p, i) => bin.set(new Uint8Array(new Float32Array(p).buffer), i * 48));
    bin.set(new Uint8Array(idx.buffer), 192);
    const json = {
      asset: { version: '2.0' },
      scenes: [{ nodes: [0, 1, 2, 3] }],
      // The glass before the wall in the file.
      nodes: [{ mesh: 1, name: 'structure:window' }, { mesh: 0, name: 'ground:g' }, { mesh: 2, name: 'structure:wall' }, { mesh: 3, name: 'water:lake' }],
      materials: [{ extras: { kind: 'glass' } }],
      meshes: [0, 1, 2, 3].map((i) => ({ primitives: [{ attributes: { POSITION: i }, indices: 4, ...(i === 1 ? { material: 0 } : {}) }] })),
      accessors: [...[0, 1, 2, 3].map((i) => ({ bufferView: 0, byteOffset: i * 48, componentType: 5126, count: 4, type: 'VEC3' })), { bufferView: 1, componentType: 5123, count: 6, type: 'SCALAR' }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 192 }, { buffer: 0, byteOffset: 192, byteLength: 12 }],
      buffers: [{ byteLength: 204, uri: `data:application/octet-stream;base64,${Buffer.from(bin).toString('base64')}` }],
    };
    await self.onmessage!({ data: { id: 1, file: new File([JSON.stringify(json)], 'a.gltf'), targetTriangles: Infinity } } as MessageEvent);
    // After the level, the surface index the follow camera's wall check reads (`levelIndex.ts`).
    expect(said[said.length - 1].r.kind).toBe('index');
    const last = said[said.length - 2];
    expect(last.r.kind).toBe('done');
    const m = last.r as Extract<ModelResponse, { kind: 'done' }>;
    expect([...m.groundIndices]).toEqual([0, 1, 2, 2, 1, 3]);
    expect([...m.structureIndices]).toEqual([4, 5, 6, 6, 5, 7, 8, 9, 10, 10, 9, 11]);
    expect(m.structureGlass).toBe(6);
    expect([...m.waterIndices]).toEqual([12, 13, 14, 14, 13, 15]);
    const at = (v: number) => [...m.vertices.subarray(v * 6, v * 6 + 3)];
    expect([at(3), at(7), at(11), at(15)]).toEqual([[4, 0, 4], [4, 5, 2], [4, 5, 0], [24, 1, 4]]);
    // The wall's edges, in the same numbering; the window has none.
    expect([...m.structureEdges]).toEqual([4, 5, 4, 6, 5, 6, 5, 7, 6, 7]);
    // Each store handed over once and whole.
    expect(new Set(last.transfer).size).toBe(last.transfer.length);
    for (const a of [m.vertices, m.groundIndices, m.structureIndices, m.waterIndices]) {
      expect(last.transfer).toContain(a.buffer);
      expect(a.buffer.byteLength).toBe(a.byteLength);
    }
  });
});
