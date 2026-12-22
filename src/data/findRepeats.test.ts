import { describe, expect, it } from 'vitest';
import { findRepeats } from './modelParse';

/**
 * Ground as a game's terrain is: a 2 m grid with heights in 1/32 m (round numbers, the low bits of every coordinate
 * zero), two triangles a square, `copies` times over: the same faces placed again on the same spot.
 */
function grid(side: number, copies: number): { pos: Float32Array; idx: Uint32Array } {
  const verts = (side + 1) * (side + 1);
  const pos = new Float32Array(verts * 3 * copies);
  const idx: number[] = [];
  for (let c = 0; c < copies; c++) {
    const base = c * verts;
    for (let z = 0; z <= side; z++)
      for (let x = 0; x <= side; x++) pos.set([x * 2, -60 + ((x * 13 + z * 7) % 300) / 32, z * 2], (base + z * (side + 1) + x) * 3);
    for (let z = 0; z < side; z++)
      for (let x = 0; x < side; x++) {
        const a = base + z * (side + 1) + x;
        const b = a + 1;
        const d = a + side + 1;
        idx.push(a, d, b, b, d, d + 1);
      }
  }
  return { pos, idx: new Uint32Array(idx) };
}

describe('findRepeats', () => {
  it('looks at a few slots a triangle on a map of round numbers, so a big map reads in seconds', () => {
    // 320,000 triangles. The FNV hash before looked at 4.5 slots a triangle here, and more the bigger the ground:
    // the whole of a 15M-triangle island took 286 s to read.
    const { pos, idx } = grid(400, 1);
    const r = findRepeats(idx, pos);
    expect(r.repeats).toBe(0);
    expect(r.probes / (idx.length / 3)).toBeLessThan(1.5);
  });

  it('finds every face placed twice on one spot, and only those', () => {
    const { pos, idx } = grid(60, 2);
    const nt = idx.length / 3;
    const r = findRepeats(idx, pos);
    expect(r.repeats).toBe(nt / 2);
    // The first copy is kept, the second dropped.
    expect(r.drop!.subarray(0, nt / 2).every((d) => d === 0)).toBe(true);
    expect(r.drop!.subarray(nt / 2).every((d) => d === 1)).toBe(true);
    expect(r.probes / nt).toBeLessThan(1.5);
  });

  it('keeps a face wound the other way (back to back), and finds one written from another corner', () => {
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]);
    // the face, the same from its second corner, and the face turned round
    const idx = new Uint32Array([0, 1, 2, 1, 2, 0, 0, 2, 1]);
    const r = findRepeats(idx, pos);
    expect(r.repeats).toBe(1);
    expect([...r.drop!]).toEqual([0, 1, 0]);
  });
});
