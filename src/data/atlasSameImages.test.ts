import { describe, expect, it } from 'vitest';
import { sameImages } from './atlas';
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
});
