import { describe, expect, it } from 'vitest';
import { indicesMessage, LEVEL_INDICES, LEVEL_MESH, meshMessage } from './levelMessages';

const words = (parts: Uint8Array[]) => {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.byteLength;
  }
  return new Uint32Array(all.buffer);
};

describe('level messages to the native viewport', () => {
  it("says how many of the structure indices are glass, in the head's last word", () => {
    const m = { vertices: new Float32Array(18), indices: new Uint32Array([0, 1, 2]), structureIndices: new Uint32Array([0, 1, 2, 2, 1, 0]), structureGlass: 3 };
    const w = words(meshMessage(0, m));
    expect(w[0]).toBe(LEVEL_MESH);
    expect(w[5]).toBe(6);
    expect(w[11]).toBe(3);
    // Never more than the structures have.
    expect(words(meshMessage(0, { ...m, structureGlass: 9 }))[11]).toBe(6);
    expect(words(meshMessage(0, { ...m, structureGlass: undefined }))[11]).toBe(0);
  });

  it('puts the glass after the sets of a new simplification', () => {
    const msg = indicesMessage({ ground: new Uint32Array([0, 1, 2]), structure: new Uint32Array([3, 4, 5, 6, 7, 8]), glass: 3, edges: new Uint32Array([3, 4]) });
    const w = new Uint32Array(msg.buffer);
    expect(Array.from(w.subarray(0, 4))).toEqual([LEVEL_INDICES, 3, 6, 2]);
    expect(w.length).toBe(4 + 3 + 6 + 2 + 1);
    expect(w[w.length - 1]).toBe(3);
  });
});
