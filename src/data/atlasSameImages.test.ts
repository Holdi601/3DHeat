import { describe, expect, it } from 'vitest';
import { sameBytes, sameImages } from './atlas';
import type { RawImage } from './modelParse';

const img = (bytes: number[], extra: Partial<RawImage> = {}): RawImage => ({ mime: 'image/jpeg', bytes: new Uint8Array(bytes), ...extra });

describe('atlas: the same picture kept many times draws from one cell', () => {
  it('points every byte-for-byte copy at the first', () => {
    const images = [img([1, 2, 3]), img([1, 2, 4]), img([1, 2, 3]), img([9]), img([1, 2, 3])];
    expect(Array.from(sameImages(Int16Array.from([0, 1, 2, 3, 4, -1]), images))).toEqual([0, 1, 0, 3, 0, -1]);
  });

  it('keeps apart copies drawn another way: cut out, clamped, other surface maps, another type', () => {
    const images = [
      img([5, 5]),
      img([5, 5], { cutoff: 0.5 }),
      img([5, 5], { repeatU: false }),
      img([5, 5], { surface: { normalScale: 1, rough: 0.5, metal: 0, normal: 7 } }),
      img([5, 5], { mime: 'image/png' }),
    ];
    expect(Array.from(sameImages(Int16Array.from([0, 1, 2, 3, 4]), images))).toEqual([0, 1, 2, 3, 4]);
  });

  it('gives back the array itself where nothing is the same, and leaves images no vertex draws alone', () => {
    const of = Int16Array.from([0, 1]);
    expect(sameImages(of, [img([1]), img([2]), img([1])])).toBe(of);
  });

  it('compares bytes four at a time where they line up, one at a time where not, the same answer', () => {
    const buf = new Uint8Array(64).map((_, k) => k * 7);
    const a = buf.subarray(1, 41);
    const b = new Uint8Array(48);
    b.set(a, 5);
    expect(sameBytes(a, b.subarray(5, 45))).toBe(true);
    const c = new Uint8Array(41);
    c.set(a, 1);
    expect(sameBytes(a, c.subarray(1))).toBe(true);
    c[30] ^= 1;
    expect(sameBytes(a, c.subarray(1))).toBe(false);
    expect(sameBytes(a, a.subarray(0, 39))).toBe(false);
  });
});
