import { describe, expect, it } from 'vitest';
import { changedShare } from './level-drawn.mjs';

const pic = (px) => ({ width: 2, height: 2, rgba: Uint8Array.from(px.flatMap((v) => [v, v, v, 255])) });

describe('the share of a picture the level fills', () => {
  it('counts the pixels that differ plainly', () => {
    expect(changedShare(pic([20, 20, 20, 20]), pic([20, 20, 20, 20]))).toBe(0);
    expect(changedShare(pic([90, 90, 20, 20]), pic([20, 20, 20, 20]))).toBe(50);
  });
  it('a shimmer of the heat behind it is not the level', () => {
    expect(changedShare(pic([22, 24, 20, 20]), pic([20, 20, 20, 20]))).toBe(0);
  });
  it('refuses pictures of two sizes', () => {
    expect(() => changedShare(pic([0, 0, 0, 0]), { width: 1, height: 1, rgba: new Uint8Array(4) })).toThrow('two sizes');
  });
});
