import { describe, expect, it } from 'vitest';
import { AMBIENT, GROUND_COLOR, shade, SKY_COLOR, SUN_COLOR, SUN_DIR } from '../figures/light';
import { surfaceLightGlsl, surfaceLightRef, surfaceLightWgsl, surfaceNormalRef } from './surfaceLight';

describe('surface light', () => {
  const up: [number, number, number] = [0, 1, 0];
  // A floor: +x is +u, +z is +v (the image's down) across one pixel each way.
  const dp1: [number, number, number] = [1, 0, 0];
  const dp2: [number, number, number] = [0, 0, 1];

  it('builds the tangent frame from derivatives, glTF green up', () => {
    const flat = surfaceNormalRef(up, dp1, dp2, [0.1, 0], [0, 0.1], [0.5, 0.5]);
    expect(flat[1]).toBeCloseTo(1, 6);
    const right = surfaceNormalRef(up, dp1, dp2, [0.1, 0], [0, 0.1], [1, 0.5]);
    expect(right[0]).toBeGreaterThan(0.99);
    // Green up = towards the top of the image = -v = -z here.
    const top = surfaceNormalRef(up, dp1, dp2, [0.1, 0], [0, 0.1], [0.5, 0.85]);
    expect(top[2]).toBeLessThan(-0.5);
    expect(top[1]).toBeGreaterThan(0.2);
    // Mirrored texture (u runs along -x): the bump turns with it.
    const mirrored = surfaceNormalRef(up, dp1, dp2, [-0.1, 0], [0, 0.1], [1, 0.5]);
    expect(mirrored[0]).toBeLessThan(-0.99);
    // The screen's y the other way up (WebGL2 against WebGPU): the same normal.
    const flipped = surfaceNormalRef(up, dp1, [0, 0, -1], [0.1, 0], [0, -0.1], [0.5, 0.85]);
    for (let c = 0; c < 3; c++) expect(flipped[c]).toBeCloseTo(top[c], 6);
    // No texture change across the pixel: the surface's own normal.
    expect(surfaceNormalRef(up, dp1, dp2, [0, 0], [0, 0], [1, 0.5])).toEqual(up);
  });

  it('is the figures light for a rough, non-metal surface', () => {
    const base: [number, number, number] = [0.5, 0.4, 0.3];
    for (const n of [[0, 1, 0], [1, 0, 0], [0, 0, -1], [0.6, 0.8, 0]] as [number, number, number][]) {
      const old = shade(base, n, 0);
      const now = surfaceLightRef(base, n, [0, 0.6, 0.8], SUN_DIR, 1, 0, 1, SUN_COLOR, SKY_COLOR, GROUND_COLOR, AMBIENT);
      // `shade` puts it through its knee; under the knee the two agree within a few hundredths.
      for (let c = 0; c < 3; c++) if (old[c] < 0.69) expect(Math.abs(now[c] - old[c])).toBeLessThan(0.04);
    }
  });

  it('gives a smooth metal a coloured highlight towards the sun and keeps it bounded', () => {
    const base: [number, number, number] = [0.9, 0.6, 0.2];
    const n: [number, number, number] = [0, 1, 0];
    // The view mirrored from the sun about the normal: right in the highlight.
    const v: [number, number, number] = [-SUN_DIR[0], SUN_DIR[1], -SUN_DIR[2]];
    const hot = surfaceLightRef(base, n, v, SUN_DIR, 0.2, 1, 1, SUN_COLOR, SKY_COLOR, GROUND_COLOR, AMBIENT);
    const rough = surfaceLightRef(base, n, v, SUN_DIR, 0.9, 1, 1, SUN_COLOR, SKY_COLOR, GROUND_COLOR, AMBIENT);
    expect(hot[0]).toBeGreaterThan(rough[0]);
    expect(hot[0] / hot[2]).toBeGreaterThan(2);
    for (const x of hot) expect(x).toBeLessThan(8);
    // Occlusion darkens only the ambient part.
    const dark = surfaceLightRef(base, n, v, SUN_DIR, 0.9, 0, 0, SUN_COLOR, SKY_COLOR, GROUND_COLOR, AMBIENT);
    const lit = surfaceLightRef(base, n, v, SUN_DIR, 0.9, 0, 1, SUN_COLOR, SKY_COLOR, GROUND_COLOR, AMBIENT);
    expect(dark[0]).toBeGreaterThan(0.2);
    expect(dark[0]).toBeLessThan(lit[0]);
  });

  it('writes both shading languages', () => {
    for (const s of [surfaceLightWgsl(), surfaceLightGlsl()]) for (const fn of ['surfaceNormal', 'surfaceSpecular', 'surfaceLight']) expect(s).toContain(fn);
  });
});
