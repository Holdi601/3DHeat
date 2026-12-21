import { describe, expect, it } from 'vitest';
import { areaSine, boxArea, cellArea, cellCentre, cellOf, cellSize, EARTH_AREA, latOfAreaSine, MAX_ORDER, orderFor, ringArea } from './cells';

function lcg(seed: number) {
  let s = seed;
  return () => ((s = (s * 48271) % 2147483647) - 1) / 2147483646;
}

describe('the grid of equal areas', () => {
  it('gives every cell its own middle back, at every order', () => {
    for (const order of [0, 1, 2, 3, 4]) {
      for (let k = 0; k < 12 * 4 ** order; k++) {
        const [la, lo] = cellCentre(order, k);
        expect(cellOf(order, la, lo)).toBe(k);
      }
    }
    const rnd = lcg(7);
    for (const order of [8, 14, 15, 16, 19, MAX_ORDER]) {
      for (let i = 0; i < 400; i++) {
        const k = Math.floor(rnd() * 12 * 4 ** order);
        const [la, lo] = cellCentre(order, k);
        expect(cellOf(order, la, lo)).toBe(k);
      }
    }
  });

  it('nests: a place is in the cell its coarser cells hold', () => {
    const rnd = lcg(3);
    for (let i = 0; i < 3000; i++) {
      const la = (Math.asin(rnd() * 2 - 1) * 180) / Math.PI;
      const lo = rnd() * 360 - 180;
      const fine = cellOf(MAX_ORDER, la, lo);
      for (const o of [0, 3, 9, 15, 18]) expect(cellOf(o, la, lo)).toBe(Math.floor(fine / 4 ** (MAX_ORDER - o)));
    }
  });

  it('holds places at the poles, the date line and the equator', () => {
    for (const [la, lo] of [[90, 0], [-90, 12], [89.9999999, -180], [0, 180], [0, -180], [0, 0], [41.8, 90], [-41.8, -90]] as const) {
      const k = cellOf(9, la, lo);
      expect(k).toBeGreaterThanOrEqual(0);
      expect(k).toBeLessThan(12 * 4 ** 9);
      const [a, b] = cellCentre(9, k);
      expect(Math.abs(a - la)).toBeLessThan(0.2);
      if (Math.abs(la) < 80) expect(Math.min(Math.abs(b - lo), 360 - Math.abs(b - lo))).toBeLessThan(0.3);
    }
  });

  it('really has equal areas: places spread evenly over the ellipsoid fill every cell alike', () => {
    // An even lattice in (longitude, area sine) is even over the surface.
    const order = 2;
    const n = new Float64Array(12 * 4 ** order);
    const R = 960;
    for (let j = 0; j < R; j++) {
      const la = latOfAreaSine(((j + 0.5) / R) * 2 - 1);
      for (let i = 0; i < R; i++) n[cellOf(order, la, ((i + 0.5) / R) * 360 - 180)]++;
    }
    const mean = (R * R) / n.length;
    for (const v of n) expect(Math.abs(v / mean - 1)).toBeLessThan(0.02);
  });

  it('knows sizes and areas', () => {
    expect(EARTH_AREA / 1e12).toBeCloseTo(510.0656, 3);
    expect(cellArea(3) * 4).toBeCloseTo(cellArea(2), -3);
    expect(cellSize(9) / 1000).toBeGreaterThan(12);
    expect(cellSize(9) / 1000).toBeLessThan(13);
    expect(orderFor(12_700)).toBe(9);
    expect(latOfAreaSine(areaSine(61.234))).toBeCloseTo(61.234, 7);
    // One degree by one degree at the equator, against the sum of thin strips with the ellipsoid's own radii.
    let strips = 0;
    const e2 = 1 - (6356752.314245179 / 6378137) ** 2;
    for (let i = 0; i < 1000; i++) {
      const s = Math.sin(((i + 0.5) / 1000) * (Math.PI / 180));
      strips += ((6378137 ** 2 * (1 - e2)) / (1 - e2 * s * s) ** 2) * Math.sqrt(1 - s * s) * (Math.PI / 180) ** 2 * 1e-3;
    }
    const DEGREE = strips / 1e6;
    expect(DEGREE).toBeCloseTo(12308.46, 1);
    expect(boxArea(0, 1, 10, 11) / 1e6).toBeCloseTo(DEGREE, 1);
    expect(ringArea([10, 0, 11, 0, 11, 1, 10, 1]) / 1e6).toBeCloseTo(DEGREE, 1);
    expect(ringArea([10, 0, 10, 1, 11, 1, 11, 0])).toBeLessThan(0);
    // Across the date line.
    expect(ringArea([179.5, 0, -179.5, 0, -179.5, 1, 179.5, 1]) / 1e6).toBeCloseTo(DEGREE, 1);
  });
});
