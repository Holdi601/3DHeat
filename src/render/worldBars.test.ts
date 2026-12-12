import { describe, expect, it } from 'vitest';
import { barArea, barHeightInverse, barHeightOf, barLayout, barLogRange, barOneRow, barTallest, barVerts, barWidth, BARS_MAX, collapseBars, COLUMN_VERTS, hexCentre, hexOf, HEX_VERTS, worldRadiusFor } from './worldBars';
import { worldHeatKind, WorldHeatFrames, type WorldFrameInput } from './worldHeat';

const grid = (nx: number, ny: number, nz: number, edges?: number[]) => ({
  nx,
  ny,
  nz,
  cell: 1,
  yEdges: Float32Array.from(edges ?? Array.from({ length: ny + 1 }, (_, i) => i)),
});

describe('bar layout', () => {
  it('makes a bar the heat radius across, in whole field cells', () => {
    const l = barLayout({ nx: 300, nz: 90, cell: 2 }, 6, BARS_MAX);
    expect(l).toEqual({ k: 3, nx: 100, nz: 30, width: 6, hex: false });
  });
  it('widens the bars rather than hold more than the most', () => {
    const l = barLayout({ nx: 4000, nz: 4000, cell: 1 }, 1, 65536);
    expect(l.nx * l.nz).toBeLessThanOrEqual(65536);
    expect(l.k).toBeGreaterThan(1);
    expect(l.width).toBe(l.k);
  });
  it('stands the tallest bar a share of the map, times the height asked', () => {
    expect(barTallest({ nx: 100, nz: 50, cell: 2 }, 1)).toBeCloseTo(24);
    expect(barTallest({ nx: 100, nz: 50, cell: 2 }, 2)).toBeCloseTo(48);
    // Against the action's size when it is given: a battle 2 km across in a grid of 37 km.
    expect(barTallest({ nx: 740, nz: 700, cell: 50 }, 1, 2000)).toBeCloseTo(240);
  });
  it("puts the log scale's foot at a bar of one row and its top at the tallest", () => {
    const lay = { width: 10, hex: false };
    expect(barArea(lay)).toBe(100);
    expect(barArea({ width: 10, hex: true })).toBeCloseTo(86.6, 1);
    // One row's mass 50 over 100 m²: a bar of one row holds 0.5; a top of 5,000 is 10,000 rows.
    const one = barOneRow(50, lay);
    expect(one).toBe(0.5);
    const r = barLogRange(5000, one);
    expect(r).toBe(10_000);
    const h = (rows: number) => barHeightOf((rows * one) / 5000, true, r);
    expect(h(10_000)).toBeCloseTo(1, 6);
    expect(h(0)).toBe(0);
    // Each tenfold is about a quarter of the height here (four decades): the places a spawn dwarfs still stand up.
    expect(h(1000) - h(100)).toBeCloseTo(h(100) - h(10), 1);
    expect(h(10)).toBeGreaterThan(0.2);
    // Linear: twice the heat, twice as tall, the top at the tallest.
    expect(barHeightOf(0.25, false, r)).toBe(0.25);
    expect(barHeightOf(3, false, r)).toBe(1);
    for (const x of [0, 0.1, 0.5, 0.9, 1]) expect(barHeightOf(barHeightInverse(x, true, r), true, r)).toBeCloseTo(x, 6);
    // Nothing known of one row: a thousand to one.
    expect(barLogRange(5000, 0)).toBe(1000);
  });
  it("counts the shapes' vertices", () => {
    expect(barVerts('columns')).toBe(COLUMN_VERTS);
    expect(barVerts('hexagons')).toBe(HEX_VERTS);
  });
  it('tiles hexagons over the grid: every field cell in exactly one, the one its middle is nearest', () => {
    const g = { nx: 97, nz: 61, cell: 1 };
    const lay = barLayout(g, 5, BARS_MAX, true);
    expect(lay.hex).toBe(true);
    let n = 0;
    for (let z = 0; z < g.nz; z++) {
      for (let x = 0; x < g.nx; x++) {
        const [hx, hz] = hexOf(x + 0.5, z + 0.5, lay.k, lay.nx, lay.nz);
        expect(hx >= 0 && hz >= 0 && hx < lay.nx && hz < lay.nz).toBe(true);
        const [cx, cz] = hexCentre(hx, hz, lay.k);
        const d = Math.hypot(x + 0.5 - cx, z + 0.5 - cz);
        for (let oz = hz - 1; oz <= hz + 1; oz++) {
          for (let ox = hx - 1; ox <= hx + 1; ox++) {
            if (ox < 0 || oz < 0 || ox >= lay.nx || oz >= lay.nz) continue;
            const [px, pz] = hexCentre(ox, oz, lay.k);
            expect(d).toBeLessThanOrEqual(Math.hypot(x + 0.5 - px, z + 0.5 - pz) + 1e-6);
          }
        }
        n++;
      }
    }
    expect(n).toBe(g.nx * g.nz);
  });
  it('folds into hexagons with every row once: an even field stays even, one hot cell lights one hexagon', () => {
    const g = grid(40, 1, 30);
    const lay = barLayout(g, 4, BARS_MAX, true);
    const even = new Float32Array(40 * 30 * 4);
    for (let i = 0; i < 40 * 30; i++) even[i * 4] = 2;
    const all = collapseBars(even, g, lay, null, 1);
    expect(all.length).toBeGreaterThan(30);
    for (const b of all) expect(b.v[0]).toBeCloseTo(2);
    const one = new Float32Array(40 * 30 * 4);
    one[(17 * 40 + 23) * 4] = 5;
    const lit = collapseBars(one, g, lay, null, 1);
    expect(lit).toHaveLength(1);
    expect([lit[0].bx, lit[0].bz]).toEqual(hexOf(23.5, 17.5, lay.k, lay.nx, lay.nz));
  });
});

describe('the fold into bars', () => {
  it('takes every cell under a bar once, its hottest layer, so every row counts', () => {
    const g = grid(4, 3, 2);
    const field = new Float32Array(4 * 3 * 2 * 4);
    const put = (x: number, j: number, z: number, v: number) => (field[((z * 3 + j) * 4 + x) * 4] = v);
    // A row spread up three layers by the fold (1, then 0.5 either side): counted at its own layer, not thrice.
    put(1, 1, 0, 1);
    put(1, 0, 0, 0.5);
    put(1, 2, 0, 0.5);
    put(2, 0, 1, 3);
    const bars = collapseBars(field, g, { k: 2, nx: 2, nz: 1, width: 2, hex: false }, null, 10);
    expect(bars).toHaveLength(2);
    const [a, b] = bars;
    // Bar 0 covers x 0..1, z 0..1: one cell of 1 among four.
    expect(a.v[0]).toBeCloseTo(0.25);
    expect(b.v[0]).toBeCloseTo(0.75);
    const total = bars.reduce((s, x) => s + x.v[0] * 4, 0);
    expect(total).toBeCloseTo(4);
  });
  it('stands a bar on the floor its heat is on, or on the ground when asked', () => {
    // Two floors: layers 0..2 and 10..12 (a thick empty layer between); the heat on the upper floor.
    const g = grid(1, 3, 1, [0, 2, 10, 12]);
    const field = new Float32Array(3 * 4);
    field[2 * 4] = 1;
    const [up] = collapseBars(field, g, { k: 1, nx: 1, nz: 1, width: 1, hex: false }, null, 0.5);
    // Layer 2's centre (11), half a layer down at most half a spot (0.5): 10.5.
    expect(up.base).toBeCloseTo(10.5);
    const [flat] = collapseBars(field, g, { k: 1, nx: 1, nz: 1, width: 1, hex: false }, -3, 0.5);
    expect(flat.base).toBeCloseTo(-3);
  });
  it("keeps the difference's sign and leaves out bars with no heat", () => {
    const g = grid(2, 1, 1);
    const field = Float32Array.of(-2, 0, 0, 0, 0, 0, 0, 0);
    const bars = collapseBars(field, g, { k: 1, nx: 2, nz: 1, width: 1, hex: false }, null, 1);
    expect(bars).toHaveLength(1);
    expect(bars[0].v[0]).toBe(-2);
  });
});

describe('bars as a world heat kind', () => {
  it('is drawn where the paint is, but never for the rate map', () => {
    expect(worldHeatKind('bars', true, 'heat-difference', false, false, true)).toBe('bars');
    expect(worldHeatKind('bars', true, 'heat-simple', false, true, true)).toBeNull();
    expect(worldHeatKind('bars', true, 'team', false, false, true)).toBeNull();
  });
  it("shares the paint's grid, so switching between them keeps the field", () => {
    const f = new WorldHeatFrames();
    const input = (kind: 'surface' | 'bars'): WorldFrameInput => ({
      kind,
      projectDown: false,
      dataset: {
        id: 'd',
        count: 8,
        bounds: { minX: 0, maxX: 100, minY: 0, maxY: 10, minZ: 0, maxZ: 100 },
        py: new Float32Array(8),
      },
      radius: 5,
      kernel: { centre: 1, edge: 0, falloff: 1, smooth: false, curve: null },
      kernelKey: 'k',
      channels: 1,
      stamp: false,
      sig: 's',
      windowKey: 'w',
      rowLo: 0,
      rowHi: 8,
      growing: false,
      now: 0,
      weight: 1,
      budgetBytes: 64 * 1024 * 1024,
      limits: { maxBinding: 1 << 30, max3D: 2048 },
      volume: { opacity: 1, band: null, slab: null },
      bars: { style: 'hexagons', height: 1, sharpness: 2, ground: null },
    });
    const a = f.frame(input('surface'), () => []);
    expect(a.draw.bars).toBeNull();
    const b = f.frame(input('bars'), () => []);
    expect(b.draw.gridKey).toBe(a.draw.gridKey);
    expect(b.draw.reset).toBe(false);
    expect(b.draw.bars?.style).toBe('hexagons');
  });
});

// User test 2026-12-12 (H1): the heat's radius changed the bars' height; the grain and the height are sliders of
// their own.
describe("the bars' width is their own", () => {
  it('a bar is its own width across, whatever the heat radius', () => {
    const g = { nx: 600, nz: 600, cell: 1 };
    for (const radius of [0.5, 2, 9, 40]) {
      const h = { radius, barSize: 6 };
      expect(barWidth(h)).toBe(6);
      expect(worldRadiusFor('bars', h)).toBe(6);
      expect(barLayout(g, worldRadiusFor('bars', h), BARS_MAX).width).toBeCloseTo(6, 6);
    }
  });
  it('the paint and the cloud keep the heat radius', () => {
    expect(worldRadiusFor('surface', { radius: 3, barSize: 6 })).toBe(3);
    expect(worldRadiusFor('volume', { radius: 3, barSize: 6 })).toBe(3);
  });
  it('settings saved before the slider: the radius, as it was', () => {
    expect(barWidth({ radius: 4 })).toBe(4);
    expect(barWidth({ radius: 4, barSize: 0 })).toBe(4);
  });
  it("one bar's heat does not move with the heat radius", () => {
    // The tallest bar's height is set from the action's span and the height slider, the bar of one row from the
    // bars' own width: neither reads the heat radius.
    const lay = barLayout({ nx: 600, nz: 600, cell: 1 }, worldRadiusFor('bars', { radius: 1, barSize: 6 }), BARS_MAX, true);
    const lay2 = barLayout({ nx: 600, nz: 600, cell: 1 }, worldRadiusFor('bars', { radius: 30, barSize: 6 }), BARS_MAX, true);
    expect(barOneRow(10, lay)).toBe(barOneRow(10, lay2));
    expect(barTallest({ nx: 600, nz: 600, cell: 1 }, 1, 500)).toBe(barTallest({ nx: 600, nz: 600, cell: 1 }, 1, 500));
  });
});
