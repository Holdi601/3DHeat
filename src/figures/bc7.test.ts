import { describe, expect, it } from 'vitest';
import { bc7Bytes, decodeBc7, encodeBc7 } from './bc7';
import { splitKept } from './skinWorker';
import { SKIN_LEVELS, surfaceSize, type SkinRef } from './skinLayout';

/** A made-up picture of `w` x `h`. */
function picture(w: number, h: number, at: (x: number, y: number) => readonly number[]): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.set(at(x, y), (y * w + x) * 4);
  return out;
}
const furthest = (a: Uint8Array, b: Uint8Array) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);
const round = (p: Uint8Array, w: number, h: number) => {
  const packed = encodeBc7(p, w, h);
  expect(packed.length).toBe(bc7Bytes(w, h));
  return decodeBc7(packed, w, h);
};

describe('BC7', () => {
  it('keeps one colour as it is, see-through ones too', () => {
    for (const c of [[0, 0, 0, 255], [255, 255, 255, 255], [200, 30, 90, 255], [17, 130, 244, 0], [90, 91, 92, 128]]) {
      const p = picture(8, 8, () => c);
      expect(furthest(round(p, 8, 8), p), String(c)).toBeLessThanOrEqual(1);
    }
  });

  it('keeps a slope of colours and a hard edge of two', () => {
    const slope = picture(32, 32, (x, y) => [40 + x * 4, 200 - y * 3, 90 + x, 255]);
    expect(furthest(round(slope, 32, 32), slope)).toBeLessThanOrEqual(8);
    const edge = picture(16, 16, (x, y) => (x + y < 14 ? [250, 240, 230, 255] : [20, 30, 60, 255]));
    expect(furthest(round(edge, 16, 16), edge)).toBeLessThanOrEqual(2);
  });

  it('writes levels smaller than a block whole', () => {
    for (const [w, h] of [[1, 1], [2, 1], [3, 5], [6, 2]] as const) {
      const p = picture(w, h, () => [120, 60, 30, 255]);
      expect(furthest(round(p, w, h), p), `${w} x ${h}`).toBeLessThanOrEqual(1);
    }
  });
});

describe('a kept atlas', () => {
  const skin: SkinRef = { key: 'lantern', at: '/u/lantern', tag: 't', w: 64, h: 32, cells: [], surface: true };
  const sizes = [[64, 32], [surfaceSize(64, 32).w, surfaceSize(64, 32).h]].flatMap(([w, h]) => Array.from({ length: SKIN_LEVELS }, (_, l) => bc7Bytes(Math.max(1, w >> l), Math.max(1, h >> l))));

  it('comes back level by level, and is refused at another size', () => {
    const file = new Uint8Array(sizes.reduce((a, b) => a + b, 0));
    let at = 0;
    for (const [i, n] of sizes.entries()) file.fill(i + 1, at, (at += n));
    const a = splitKept(file, skin)!;
    expect([...a.levels, ...a.surface!].map((l) => [l.length, l[0], l[l.length - 1]])).toEqual(sizes.map((n, i) => [n, i + 1, i + 1]));
    expect(a.packed).toBe(true);
    expect(splitKept(file.subarray(1), skin)).toBeNull();
    expect(splitKept(file, { ...skin, surface: false })).toBeNull();
  });
});
