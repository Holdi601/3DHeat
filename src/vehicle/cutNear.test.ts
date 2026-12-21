import { describe, expect, it } from 'vitest';
import { cutNearSteps } from './cutNear';
import { triangleArea } from './heatScale';
import { splatHeat, whole, type HeatMesh, type Splat } from './surface';

/** A flat side 8 m long and 2 m high (facing +z) of two triangles. */
function side(): HeatMesh {
  const p = [0, 0, 8, 0, 8, 2, 0, 0, 8, 2, 0, 2];
  const pos = new Float32Array(18), nrm = new Float32Array(18), base = new Float32Array(24).fill(0.5);
  for (let v = 0; v < 6; v++) {
    pos.set([p[v * 2], p[v * 2 + 1], 0], v * 3);
    nrm.set([0, 0, 1], v * 3);
  }
  return { count: 6, pos, nrm, base, fixed: new Uint8Array(6), min: [0, 0, 0], max: [8, 2, 0], edge: 8 };
}
const hit = (x: number, y: number): Splat => ({ p: [x, y, 0], n: [0, 0, 1], weight: 1 });
const area = (m: HeatMesh) => {
  let a = 0;
  for (let i = 0; i < m.count * 3; i += 9) a += triangleArea(m.pos, i, i + 3, i + 6);
  return a;
};

describe('the surface cut finer near the hits', () => {
  it('makes one hit on a coarse side round, and keeps the surface', () => {
    const sigma = 0.1;
    const m = whole(cutNearSteps(side(), [hit(5, 1)], sigma));
    expect(area(m)).toBeCloseTo(16, 3);
    expect(m.count / 3).toBeGreaterThan(200);
    expect(m.count / 3).toBeLessThan(5000);
    // Every triangle at the hit is small; those far off are left as large as they may be.
    let largestNear = 0, largest = 0;
    for (let i = 0; i < m.count * 3; i += 9) {
      const len = Math.max(...[0, 1, 2].map((c) => Math.hypot(m.pos[i + c * 3] - m.pos[i + ((c + 1) % 3) * 3], m.pos[i + c * 3 + 1] - m.pos[i + ((c + 1) % 3) * 3 + 1])));
      const away = Math.hypot((m.pos[i] + m.pos[i + 3] + m.pos[i + 6]) / 3 - 5, (m.pos[i + 1] + m.pos[i + 4] + m.pos[i + 7]) / 3 - 1);
      if (away < 2 * sigma) largestNear = Math.max(largestNear, len);
      largest = Math.max(largest, len);
    }
    expect(largestNear).toBeLessThanOrEqual(sigma / 2 + 1e-6);
    expect(largest).toBeGreaterThan(0.5);
    // The heat at each corner is the bell curve's; over the round of a corner's distance nothing is missing.
    const heat = splatHeat(m, [hit(5, 1)], sigma);
    const turned = new Set<number>();
    for (let v = 0; v < m.count; v++) {
      const dx = m.pos[v * 3] - 5, dy = m.pos[v * 3 + 1] - 1, d = Math.hypot(dx, dy);
      if (Math.abs(d - sigma) < sigma / 3) {
        expect(heat[v]).toBeCloseTo(Math.exp(-(d * d) / (2 * sigma * sigma)), 3);
        turned.add(Math.floor(((Math.atan2(dy, dx) + Math.PI) / (2 * Math.PI)) * 8) % 8);
      }
    }
    expect(turned.size).toBe(8);
  });

  it('stays small with hits all over, and is the mesh itself where there is nothing to cut', () => {
    const all = Array.from({ length: 400 }, (_, i) => hit((i * 0.37) % 8, (i * 0.61) % 2));
    const m = whole(cutNearSteps(side(), all, 0.02));
    expect(m.count / 3).toBeLessThan(100_000);
    expect(area(m)).toBeCloseTo(16, 2);
    const s = side();
    expect(whole(cutNearSteps(s, [], 0.1))).toBe(s);
    expect(whole(cutNearSteps(s, [hit(5, 1)], 40))).toBe(s);
  });
});
