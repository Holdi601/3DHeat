import { describe, expect, it } from 'vitest';
import { buffersIn } from './transferables';

describe('a worker result handed over, not copied', () => {
  it('finds the typed arrays a few levels into objects and arrays, each buffer once', () => {
    const shared = new Float32Array(8);
    const runs = { ground: new Uint32Array(4), structure: null, water: shared.subarray(2), nav: shared };
    const plants = { instances: new Float32Array(3), kinds: [{ shapes: [{ vertices: new Float32Array(6), name: 'tree' }] }] };
    const found = buffersIn([plants, runs, null, 'text', new Blob(['x'])]);
    expect(found.size).toBe(4);
    expect(found.has(shared.buffer)).toBe(true);
    expect(found.has(plants.kinds[0].shapes[0].vertices.buffer)).toBe(true);
  });

  it('stops at its depth', () => {
    const deep = { a: { b: { c: { d: { e: { f: { g: new Uint8Array(1) } } } } } } };
    expect(buffersIn(deep).size).toBe(0);
    expect(buffersIn(deep, new Set(), 8).size).toBe(1);
  });
});
