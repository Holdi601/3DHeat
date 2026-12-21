import { describe, expect, it } from 'vitest';
import { BARS_EXPOSURE, DEFAULT_EXPOSURE, autoExposure, peaksOf } from './exposure';

/** A field that is mostly empty with a lit region, like every real heat frame. */
function field(empty: number, lit: number[]): Float32Array {
  const out = new Float32Array(empty + lit.length);
  for (let i = 0; i < lit.length; i++) out[empty + i] = lit[i];
  return out;
}

describe('autoExposure', () => {
  it('places the reference percentile near the top of the ramp', () => {
    // 100 lit values from 1 to 100. The 98th percentile is 99.
    const lit = Array.from({ length: 100 }, (_, i) => i + 1);
    const r = autoExposure(field(0, lit));
    expect(r.saturation).not.toBeNull();
    // reference / target, so the reference lands at `target` on the ramp.
    expect(r.reference / r.saturation!).toBeCloseTo(DEFAULT_EXPOSURE.target, 3);
  });

  it('ignores the empty majority', () => {
    // The same lit values buried in a mostly empty frame must meter identically:
    // averaging in the empty part is what leaves a heatmap sitting at the bottom
    // of its own ramp.
    const lit = Array.from({ length: 100 }, (_, i) => i + 1);
    const dense = autoExposure(field(0, lit));
    const sparse = autoExposure(field(100_000, lit));
    expect(sparse.saturation).toBeCloseTo(dense.saturation!, 6);
    expect(sparse.coverage).toBeCloseTo(100 / 100_100, 6);
    expect(dense.coverage).toBeCloseTo(1, 6);
  });

  it('is not dragged around by a single freak pixel', () => {
    const lit = Array.from({ length: 500 }, () => 10);
    const withSpike = [...lit, 1e6];
    const a = autoExposure(field(1000, lit));
    const b = autoExposure(field(1000, withSpike));
    // One outlier in 500 must not move the exposure much; metering the maximum
    // instead would darken the whole image by five orders of magnitude.
    expect(b.saturation! / a.saturation!).toBeLessThan(1.5);
  });

  it('reports nothing to meter on an empty field', () => {
    expect(autoExposure(field(5000, [])).saturation).toBeNull();
    expect(autoExposure(new Float32Array(0)).saturation).toBeNull();
    expect(autoExposure(null).saturation).toBeNull();
  });

  it('treats values below epsilon as empty', () => {
    const r = autoExposure(field(0, [1e-9, 1e-9, 1e-9]));
    expect(r.saturation).toBeNull();
    expect(r.lit).toBe(0);
  });

  it('scales with the field, so twice the density needs twice the saturation', () => {
    const lit = Array.from({ length: 200 }, (_, i) => i + 1);
    const single = autoExposure(field(500, lit));
    const doubled = autoExposure(field(500, lit.map((v) => v * 2)));
    expect(doubled.saturation! / single.saturation!).toBeCloseTo(2, 4);
  });

  it('survives non-finite samples', () => {
    const out = new Float32Array([NaN, Infinity, -Infinity, 5, 6, 7, 8]);
    const r = autoExposure(out);
    expect(r.saturation).not.toBeNull();
    expect(Number.isFinite(r.saturation!)).toBe(true);
    // Infinity must not become the reference.
    expect(r.saturation!).toBeLessThan(100);
  });

  it('honours a custom percentile and target', () => {
    const lit = Array.from({ length: 100 }, (_, i) => i + 1);
    const low = autoExposure(field(0, lit), { percentile: 0.5, target: 0.5 });
    // Median of 1..100 is about 51, placed at half the ramp.
    expect(low.saturation!).toBeGreaterThan(95);
    expect(low.saturation!).toBeLessThan(110);
  });

  it('never returns a zero or negative saturation', () => {
    for (const vals of [[0.001], [1e-3, 1e-3], [0.5, 0.5, 0.5]]) {
      const r = autoExposure(field(10, vals));
      if (r.saturation !== null) expect(r.saturation).toBeGreaterThan(0);
    }
  });

  it('puts a realistic clustered field into the upper half of the ramp', () => {
    // Roughly what telemetry looks like: a long tail of low density with a small
    // dense core. The whole point is that the core does not end up invisible.
    const lit: number[] = [];
    for (let i = 0; i < 9000; i++) lit.push(1 + Math.random() * 5);
    for (let i = 0; i < 1000; i++) lit.push(40 + Math.random() * 60);
    const r = autoExposure(field(90_000, lit));
    const t = (v: number) => v / r.saturation!;
    // The dense core should land in the top half rather than the bottom quarter.
    expect(t(90)).toBeGreaterThan(0.5);
    // And the sparse tail should stay near the bottom, not wash out to white.
    expect(t(3)).toBeLessThan(0.15);
  });

  it('stands the bars up to the tallest: a small place ten times as hot is ten times as tall', () => {
    // 2,000 bars of background and 20 bars (1 %) of a hotspot ten times as dense: the picture's 98th percentile is
    // background, so the hotspot and the background stood all but equally tall (1 against 0.85).
    const bars: number[] = [];
    for (let i = 0; i < 2000; i++) bars.push(1 + (i % 10) * 0.01);
    for (let i = 0; i < 20; i++) bars.push(10);
    const height = (v: number, sat: number) => Math.min(1, v / sat);
    const before = autoExposure(Float32Array.from(bars)).saturation!;
    expect(height(10, before) / height(1, before)).toBeLessThan(1.3);
    const after = autoExposure(Float32Array.from(bars), BARS_EXPOSURE).saturation!;
    expect(height(10, after)).toBe(1);
    expect(height(10, after) / height(1, after)).toBeCloseTo(10, 5);
  });
});

describe('the bars meter', () => {
  it('finds the tallest bar on a grid of more bars than samples', () => {
    // 500 x 400 bars in rows padded to 512, one tall bar anywhere: every fifth texel alone met it one time in five.
    for (const at of [0, 1, 3, 777, 99_999, 199_999]) {
      const src = new Float32Array(512 * 400).fill(1);
      // The padding is not a bar.
      for (let y = 0; y < 400; y++) src.fill(1e6, y * 512 + 500, y * 512 + 512);
      src[Math.floor(at / 500) * 512 + (at % 500)] = 50;
      const peaks = peaksOf(src, 40_000, 500, 512);
      expect(peaks.length).toBeLessThanOrEqual(40_000);
      expect(autoExposure(peaks, BARS_EXPOSURE).saturation).toBe(50);
    }
  });

  it('is the bars themselves on a small grid, sign and stray values aside', () => {
    expect([...peaksOf([1, -4, NaN, 2], 100)]).toEqual([1, 4, 0, 2]);
  });
});

describe('a dense battle in a wide view keeps its detail', () => {
  /** A 400 x 250 picture of round sprites at `spots` (x, y, heat), each `r` pixels wide (the last one `last`), with a sprite's long faint tail. */
  const field = (spots: [number, number, number][], r: number, last = r) => {
    const f = new Float32Array(400 * 250);
    for (const [n, [x, y, v]] of spots.entries()) for (let j = 0; j < 250; j++) for (let i = 0; i < 400; i++) f[j * 400 + i] += v * Math.exp(-((i - x) ** 2 + (j - y) ** 2) / (n === spots.length - 1 ? last * last : r * r));
    return f;
  };
  const shown = (v: number, sat: number) => 1 - Math.exp(-v / sat);

  it('leaves the densest places apart, however little of the picture they are', () => {
    // Four places close together, a few per cent of the picture, up to four times as hot as each other, in a picture that a faint haze lights throughout.
    const f = field([[185, 110, 1000], [215, 110, 500], [185, 140, 250], [215, 140, 800]], 10);
    for (let i = 0; i < f.length; i++) f[i] += 0.05;
    const e = autoExposure(f);
    const seen = [...f].filter((v) => shown(v, e.saturation!) > 0.02);
    // Under a twentieth of what is seen at the top of the ramp, and the two hottest places not one colour.
    expect(seen.filter((v) => shown(v, e.saturation!) > 0.9).length / seen.length).toBeLessThan(0.05);
    expect(shown(1000, e.saturation!) - shown(500, e.saturation!)).toBeGreaterThan(0.1);
    // Before: the haze was counted, and the whole battle lay past the top.
    const before = autoExposure(f, { visible: 0 }).saturation!;
    expect(shown(500, before)).toBeGreaterThan(0.95);
  });

  it('one place a hundred times hotter than the rest does not blacken the rest', () => {
    const spots: [number, number, number][] = [];
    for (let k = 0; k < 60; k++) spots.push([20 + ((k * 67) % 360), 20 + ((k * 41) % 210), 8 + (k % 5)]);
    const e = autoExposure(field([...spots, [200, 125, 1000]], 12, 4));
    expect(shown(10, e.saturation!)).toBeGreaterThan(0.2);
    // Even where the hot places are enough of the picture to pull it up: at most twice the plain percentile.
    const paths = field([...spots.map(([x, y]) => [x, y, 1] as [number, number, number]), [80, 60, 300], [200, 125, 500], [320, 190, 1000]], 12);
    expect(autoExposure(paths).saturation! / autoExposure(paths, { visible: 0 }).saturation!).toBeLessThanOrEqual(2.0001);
  });
});
