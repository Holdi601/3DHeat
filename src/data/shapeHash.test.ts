import { describe, expect, it } from 'vitest';
import { rememberShape, shapeHash, shapeOf } from './shapeHash';

describe("a level's shape hash", () => {
  it('is the same for the same arrays and changes with any value, length or missing array', () => {
    const v = new Float32Array([1, 2, 3, 4, 5, 6]);
    const i = new Uint32Array([0, 1, 2]);
    const base = shapeHash([v, null, i]);
    expect(shapeHash([new Float32Array(v), null, new Uint32Array(i)])).toBe(base);
    const moved = new Float32Array(v);
    moved[4] = 5.0001;
    expect(shapeHash([moved, null, i])).not.toBe(base);
    expect(shapeHash([v, null, new Uint32Array([0, 1, 2, 0])])).not.toBe(base);
    expect(shapeHash([v, new Float32Array(0), i])).not.toBe(base);
    // Arrays of odd byte length or offset (16-bit tiles) count every byte.
    const tiles = new Uint16Array([1, 2, 3]);
    const other = new Uint16Array([1, 2, 4]);
    expect(shapeHash([tiles])).not.toBe(shapeHash([other]));
    const big = new Uint16Array([9, 1, 2, 3]);
    expect(shapeHash([big.subarray(1)])).toBe(shapeHash([tiles]));
  });

  it('is kept by the vertex array it was made with', () => {
    const v = new Float32Array(3);
    expect(shapeOf(v)).toBeUndefined();
    rememberShape(v, 'abc');
    expect(shapeOf(v)).toBe('abc');
    expect(shapeOf(new Float32Array(3))).toBeUndefined();
  });
});
