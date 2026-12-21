import { describe, expect, it } from 'vitest';
import { flipStats, pageSource, quantile, smoothDeviation } from './qa-metrics.mjs';

const frame = (w, h, f) => {
  const a = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const v = f(i % w, Math.floor(i / w));
    a.set([v, v, v, 255], i * 4);
  }
  return a;
};

describe('qa-all-games measures', () => {
  it('a still picture drawn the same every frame does not flicker', () => {
    const f = frame(32, 16, (x, y) => (x * 7 + y * 3) % 256);
    expect(flipStats([f, f, f, f])).toEqual({ flipFrac: 0, changedFrac: 0 });
  });

  it('a floor that flips between two colours every frame flickers', () => {
    const a = frame(32, 16, (x, y) => (y >= 8 ? 200 : 50));
    const b = frame(32, 16, (x, y) => (y >= 8 && x < 16 ? 90 : y >= 8 ? 200 : 50));
    const s = flipStats([a, b, a, b, a]);
    // Half of the floor (a quarter of the picture) flips back every frame.
    expect(s.flipFrac).toBeCloseTo(0.25, 5);
  });

  it('a picture moving one way changes pixels without flipping them back', () => {
    const fs = [0, 1, 2, 3, 4].map((k) => frame(64, 8, (x) => (x < 20 + k * 6 ? 30 : 220)));
    const s = flipStats(fs);
    expect(s.changedFrac).toBeGreaterThan(0);
    expect(s.flipFrac).toBe(0);
  });

  it('a unit on a smooth curve at uneven frame times is on its path', () => {
    let t = 0;
    const tr = [];
    for (let i = 0; i < 120; i++) {
      t += i % 3 ? 0.016 : 0.033;
      tr.push({ t, x: 400 + 200 * Math.cos(t / 3), y: 300 + 200 * Math.sin(t / 3), yaw: t / 3 });
    }
    const d = smoothDeviation([tr]);
    expect(d.px99).toBeLessThan(0.1);
    expect(d.deg99).toBeLessThan(0.1);
  });

  it('a unit that jumps back and forth is found, with its heading', () => {
    const tr = Array.from({ length: 100 }, (_, i) => ({ t: i / 60, x: 100 + i * 2 + (i % 2 ? 4 : 0), y: 200, yaw: i % 2 ? 0.2 : 0 }));
    const d = smoothDeviation([tr]);
    expect(d.px99).toBeGreaterThanOrEqual(3.9);
    expect(d.deg99).toBeGreaterThan(10);
  });

  it('a heading across the +-180 degree seam is no jitter', () => {
    const tr = Array.from({ length: 50 }, (_, i) => ({ t: i, x: i, y: 0, yaw: Math.PI - 0.05 + i * 0.002 }));
    expect(smoothDeviation([tr]).deg99).toBeLessThan(0.01);
  });

  it('quantiles, and the page source defines every measure', () => {
    expect(quantile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(quantile([], 0.99)).toBe(0);
    const g = {};
    new Function('globalThis', pageSource)(g);
    expect(Object.keys(g.__qa)).toEqual(['quantile', 'flipStats', 'smoothDeviation']);
    expect(g.__qa.quantile([1, 2, 3], 0.99)).toBe(3);
  });
});
