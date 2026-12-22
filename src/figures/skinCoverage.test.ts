/**
 * A hair card's levels keep its coverage (`keepCoverage`): box-filtered halvings average thin strands' alpha under the
 * cut, so far off the hair thinned out and the head showed through it in pale patches (Snake's hair, 2026-12-22).
 */
import { describe, expect, it } from 'vitest';
import { halve, keepCoverage } from './skinWorker';
import type { SkinCell } from './skinLayout';

const W = 64, H = 64, G = 8;
/** A cell of thin strands, 48 x 48 at (8, 8) in a 64 x 64 atlas: a few texels wide each, soft-edged. */
function strands(): Uint8Array {
  const px = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      px.set([40, 30, 25], o);
      const s = Math.sin(x * 1.3 + y * 0.21) * 0.5 + 0.5;
      px[o + 3] = Math.round(255 * Math.min(1, s ** 6 * 1.8));
    }
  return px;
}
function chain(top: Uint8Array): Uint8Array[] {
  const out = [top];
  let lv = { data: top, w: W, h: H };
  for (let l = 1; l < 5; l++) out.push((lv = halve(lv.data, lv.w, lv.h, true)).data);
  return out;
}
const share = (px: Uint8Array, l: number, cut: number) => {
  const lw = W >> l;
  const x0 = 8 >> l, n = 48 >> l;
  let k = 0;
  for (let y = x0; y < x0 + n; y++) for (let x = x0; x < x0 + n; x++) if (px[(y * lw + x) * 4 + 3] >= cut) k++;
  return k / (n * n);
};

describe('cut-out levels', () => {
  const cell: SkinCell = { src: 0, png: true, x: 8, y: 8, w: 48, h: 48, tint: [1, 1, 1, 1], cut: 0.5 };
  it('thin out without it', () => {
    const levels = chain(strands());
    expect(share(levels[0], 0, 128)).toBeGreaterThan(0.15);
    expect(share(levels[3], 3, 128)).toBeLessThan(share(levels[0], 0, 128) / 2);
  });
  it('keep the share of the cell that stands at every level', () => {
    const levels = chain(strands());
    const full = share(levels[0], 0, 128);
    keepCoverage(levels, W, H, [cell], G);
    for (let l = 1; l < 5; l++) expect(Math.abs(share(levels[l], l, 128) - full)).toBeLessThan(0.12);
  });
  it('leave cells without a cut, and the colours, as they were', () => {
    const levels = chain(strands());
    const before = levels.map((l) => l.slice());
    keepCoverage(levels, W, H, [{ ...cell, cut: undefined }], G);
    expect(levels).toEqual(before);
    keepCoverage(levels, W, H, [cell], G);
    for (let l = 0; l < 5; l++) for (let o = 0; o < levels[l].length; o += 4) expect([...levels[l].subarray(o, o + 3)]).toEqual([...before[l].subarray(o, o + 3)]);
  });
});
