import { describe, expect, it } from 'vitest';
import { IndexUpload, onlyIndicesChanged, onlyTexturesChanged } from './levelIndices';
import type { Level } from './level';

const model = (): Level =>
  ({
    kind: 'model',
    name: 'm',
    vertices: new Float32Array(6),
    indices: new Uint32Array(3),
    structureIndices: new Uint32Array(0),
    structureEdges: new Uint32Array(0),
  }) as unknown as Level;

describe('level index swap', () => {
  it('knows a new simplification from a new level', () => {
    const a = model();
    expect(onlyIndicesChanged(a, { ...a, indices: new Uint32Array(3) } as Level)).toBe(true);
    expect(onlyIndicesChanged(a, { ...a, opacity: 0.5 } as Level)).toBe(false);
    expect(onlyIndicesChanged(a, { ...a, vertices: new Float32Array(6), indices: new Uint32Array(3) } as Level)).toBe(false);
    expect(onlyIndicesChanged(null, a)).toBe(false);
  });

  it('writes every set in slices of the budget, none for an empty set', () => {
    const sets = [Uint32Array.from({ length: 10 }, (_, i) => i), new Uint32Array(0), Uint32Array.from([7, 8, 9])];
    const out = new Map<number, number[]>();
    const up = new IndexUpload(sets, (n) => {
      const id = out.size;
      out.set(id, new Array<number>(n).fill(-1));
      return id;
    });
    expect(up.buffers).toEqual([0, null, 1]);
    const write = (b: number, at: number, d: Uint32Array) => {
      expect(d.length).toBeLessThanOrEqual(4);
      out.get(b)!.splice(at, d.length, ...d);
    };
    let steps = 0;
    while (!up.step(write, 4)) steps++;
    expect(steps).toBe(3);
    expect(out.get(0)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(out.get(1)).toEqual([7, 8, 9]);
  });
});

describe('level texture swap', () => {
  const textured = (): Level => ({ ...model(), uvs: new Float32Array(6), tileRects: new Float32Array(4), atlas: new Blob(['a']), surface: null }) as unknown as Level;

  it('puts new textures on the meshes drawn only when nothing but the textures changed', () => {
    const a = textured();
    const b = { ...a, atlas: new Blob(['b']), surface: new Blob(['s']), tileRects: new Float32Array(8) } as Level;
    expect(onlyTexturesChanged(a, b)).toBe(true);
    // Not for a setting, other coordinates, other geometry, a level without an atlas, or a tile table gained.
    expect(onlyTexturesChanged(a, { ...a, structureOpacity: 0.5 } as Level)).toBe(false);
    expect(onlyTexturesChanged(a, { ...b, uvs: new Float32Array(6) } as Level)).toBe(false);
    expect(onlyTexturesChanged(a, { ...b, indices: new Uint32Array(3) } as Level)).toBe(false);
    expect(onlyTexturesChanged({ ...a, atlas: null } as Level, b)).toBe(false);
    expect(onlyTexturesChanged({ ...a, tileRects: null } as Level, b)).toBe(false);
    expect(onlyTexturesChanged(a, null)).toBe(false);
  });
});
