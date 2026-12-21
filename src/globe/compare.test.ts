import { describe, expect, it } from 'vitest';
import { areaLines, turnBack, turnTo } from './compare';
import { geodeticToEcef, surfaceDistance, WGS84, type Vec3d } from './geodesy';
import type { Mat3 } from './glCommon';

const D = Math.PI / 180;
const unit = (lat: number, lon: number) => [Math.cos(lat * D) * Math.cos(lon * D), Math.cos(lat * D) * Math.sin(lon * D), Math.sin(lat * D)];
const go = (m: Mat3, lat: number, lon: number) => {
  const v = unit(lat, lon);
  const o = [0, 1, 2].map((r) => m[r] * v[0] + m[3 + r] * v[1] + m[6 + r] * v[2]);
  return [Math.asin(o[2]) / D, Math.atan2(o[1], o[0]) / D];
};
const near = (a: number[], b: number[]) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i], 6));

describe('a shape moved over the earth', () => {
  it('goes where it is put, with north still up', () => {
    const m = turnTo([60, 20], [0, -50]);
    near(go(m, 60, 20), [0, -50]);
    // Straight north of the middle stays straight north, as far away as before.
    near(go(m, 65, 20), [5, -50]);
    near(turnBack(m, 5, -50), [65, 20]);
  });

  it('keeps its size and form', () => {
    const m = turnTo([60, 20], [-10, 130], 0.7);
    const a = [[60, 20], [70, 25], [58, 31]];
    const angle = (p: number[], q: number[]) => {
      const u = unit(p[0], p[1]);
      const v = unit(q[0], q[1]);
      return Math.acos(u[0] * v[0] + u[1] * v[1] + u[2] * v[2]);
    };
    const b = a.map(([la, lo]) => go(m, la, lo));
    for (const [i, j] of [[0, 1], [1, 2], [0, 2]]) expect(angle(b[i], b[j])).toBeCloseTo(angle(a[i], a[j]), 9);
  });

  it('turns with the view when it is held in it', () => {
    // North of the shape points east when the view heads east.
    const p = go(turnTo([10, 10], [0, 0], Math.PI / 2), 11, 10);
    near(p, [0, 1]);
  });

  it('along its own latitude only the longitude changes', () => {
    near(go(turnTo([47, 2], [47, 100]), 51, -4), [51, 94]);
  });
});

describe('the lines of an area', () => {
  it('lie on their parallel, all the way round', () => {
    const l = areaLines([40, 50], null, null);
    expect(l.length / 12).toBe(7200);
    const p: Vec3d = [0, 0, 0];
    geodeticToEcef(WGS84, 40, 0, 0, p);
    for (let i = 0; i < 3600; i++) expect(l[i * 12 + 2] + l[i * 12 + 5]).toBeCloseTo(p[2], 3);
    // The straight pieces leave the round line by hardly anything.
    expect(surfaceDistance(WGS84, 40, 0, 40, 0.1)).toBeLessThan(9000);
  });

  it('close round a box and a drawn area', () => {
    for (const l of [areaLines(null, null, [0, 0, 10, 0, 5, 8]), areaLines(null, null, [170, 0, 190, 0, 190, 5])]) {
      const n = l.length / 12;
      for (let c = 0; c < 6; c++) expect(l[c]).toBe(l[(n - 1) * 12 + 6 + c]);
    }
    expect(areaLines([1, 2], [3, 4], null).length / 12).toBe(2 * 10 + 2 * 2);
    expect(areaLines(null, null, null).length).toBe(0);
  });
});
