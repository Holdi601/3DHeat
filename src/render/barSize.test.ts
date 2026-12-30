import { beforeEach, describe, expect, it } from 'vitest';
import { AUTO_BARS, autoBarWidth, barSizeFor, niceWidth, niceWidthDown, niceWidthUp, saveBarSize, savedBarSize, stepBarSize } from './barSize';

/** Rows in a few busy places (a town) and a few far ones (airfields) over a wide map. */
function battle(seed = 7) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const n = 200_000;
  const px = new Float32Array(n);
  const pz = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (i % 50 === 0) {
      // Airfields 18 km out.
      px[i] = (i % 100 === 0 ? -18_000 : 18_000) + rnd() * 300;
      pz[i] = 18_000 * (rnd() - 0.5);
    } else {
      // The town: 2 km across.
      px[i] = rnd() * 2000;
      pz[i] = rnd() * 2000;
    }
  }
  return { px, pz, n };
}

describe('the first bar width comes from where the rows are (2026-12-20)', () => {
  it('a battle 37 km wide with a town 2 km across gets bars sized for the town', () => {
    const b = battle();
    const w = autoBarWidth(b.px, b.pz, b.n);
    // The old first value was a 120th of the whole extent: 300 m.
    expect(w).toBeLessThan(80);
    expect(w).toBeGreaterThan(10);
    expect(niceWidth(w)).toBe(w);
  });
  it('the same data, the same width', () => {
    const b = battle();
    expect(autoBarWidth(b.px, b.pz, b.n)).toBe(autoBarWidth(b.px, b.pz, b.n));
  });
  it('few rows: bars wide enough that each holds several', () => {
    const px = Float32Array.from({ length: 40 }, (_, i) => (i * 37) % 1000);
    const pz = Float32Array.from({ length: 40 }, (_, i) => (i * 91) % 1000);
    const w = autoBarWidth(px, pz, 40);
    expect(w).toBeGreaterThan(50);
  });
  it('no rows or one place: a width all the same', () => {
    expect(autoBarWidth([], [], 0)).toBe(1);
    expect(autoBarWidth([5, 5], [5, 5], 2)).toBe(1);
    expect(AUTO_BARS).toBeGreaterThan(500);
  });
});

describe('the width series and its keys', () => {
  it('steps through 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10', () => {
    const seen = [1];
    for (let i = 0; i < 10; i++) seen.push(niceWidthUp(seen[seen.length - 1]));
    expect(seen.map((v) => Number(v.toPrecision(6)))).toEqual([1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]);
    expect(niceWidthDown(10)).toBe(8);
    expect(niceWidthDown(1)).toBeCloseTo(0.8, 9);
    expect(niceWidth(23)).toBe(25);
  });
  it('a key press goes one step from any width, up or down', () => {
    expect(stepBarSize(25, 1)).toBe(30);
    expect(stepBarSize(25, -1)).toBe(20);
    expect(stepBarSize(23, 1)).toBe(25);
    expect(stepBarSize(23, -1)).toBe(20);
    expect(stepBarSize(10, 1, 3)).toBe(20);
  });
});

describe('a width set is kept for its dataset', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
  });
  it('comes back with the same data, not with other data', () => {
    const b = battle();
    const d = { name: 'match a', count: b.n, px: b.px, pz: b.pz };
    expect(savedBarSize(d)).toBeNull();
    saveBarSize(d, 12.5);
    expect(barSizeFor(d)).toBe(12.5);
    expect(barSizeFor({ ...d, name: 'match b' })).toBe(autoBarWidth(b.px, b.pz, b.n));
  });
});

describe('autoBarWidth looks no further than it needs', () => {
  /** The width as it was found before the early stop: every sampled row in every width tried. */
  function slow(px: Float32Array, pz: Float32Array): number {
    const n = px.length;
    const stride = Math.max(1, Math.floor(n / 65_536));
    const xs: number[] = [];
    const zs: number[] = [];
    for (let i = 0; i < n; i += stride) {
      xs.push(px[i]);
      zs.push(pz[i]);
    }
    const x0 = Math.min(...xs);
    const z0 = Math.min(...zs);
    const span = Math.max(Math.max(...xs) - x0, Math.max(...zs) - z0);
    const cells = new Set<number>();
    for (let w = niceWidth(span / 4096); w < span; w = niceWidthUp(w)) {
      cells.clear();
      for (let i = 0; i < xs.length; i++) cells.add(Math.floor((xs[i] - x0) / w) * 1_048_576 + Math.floor((zs[i] - z0) / w));
      if (cells.size <= AUTO_BARS && xs.length / cells.size >= 4) return w;
    }
    return niceWidth(span / 8);
  }

  it('gives the width a look at every row gave', () => {
    let seed = 3;
    const rnd = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);
    for (const [n, spread] of [[200, 50], [5_000, 900], [70_000, 4_000], [70_000, 30], [300_000, 12_000]]) {
      const px = Float32Array.from({ length: n }, () => (rnd() - 0.5) * spread * (rnd() < 0.1 ? 8 : 1));
      const pz = Float32Array.from({ length: n }, () => (rnd() - 0.5) * spread);
      expect(autoBarWidth(px, pz, n), `${n} ${spread}`).toBe(slow(px, pz));
    }
  });
});
