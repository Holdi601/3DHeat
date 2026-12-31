import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { teamHeatLab } from '../colors';
import { buildSplitTable } from '../filterTables';
import type { Dataset } from '../../state/types';
import { columnSplitSigns, tileChannelWeights, tileSides, type ChannelRules } from './channels';
import { kernelRadius, KERNEL_CELLS, selectTiles } from './lod';
import { decodeTile, toHalf, TILE } from './tileFormat';

const rules = (over: Partial<ChannelRules>): ChannelRules => ({
  names: ['red', 'blue'],
  groups: null,
  mode: 'heat',
  teamSign: null,
  positive: [],
  negative: [],
  visibility: {},
  splitMode: 0,
  splitScale: [1, 1],
  teamColors: false,
  ...over,
});

describe('heat tile channels', () => {
  it('plain heat sums the channels (no weights)', () => {
    expect(tileChannelWeights(rules({}))).toBeNull();
    expect(tileChannelWeights(rules({ names: ['only'] }))).toBeNull();
  });

  it('a hidden group weighs 0; groups found by label in the rows', () => {
    const w = tileChannelWeights(rules({ groups: ['blue', 'red'], teamSign: new Int8Array([0, 1]) }))!;
    // Channel 0 is "red" = group 1 (shown), channel 1 "blue" = group 0 (hidden).
    expect(Array.from(w.w)).toEqual([1, 0]);
  });

  it('the difference signs each side and scales it; tiles alone use the side lists', () => {
    const w = tileChannelWeights(
      rules({
        names: ['a', 'b', 'c'],
        mode: 'heat-difference',
        positive: [0],
        negative: [2],
        splitScale: [1, 0.5],
      }),
    )!;
    expect(Array.from(w.w)).toEqual([1, 0, -0.5]);
  });

  it('team colours carry the group colour as the splat does', () => {
    const w = tileChannelWeights(rules({ names: ['a', 'b'], teamColors: true, mode: 'heat-teams' }))!;
    expect(w.components).toBe(4);
    const [L, a, b] = teamHeatLab(1, 2);
    expect(Array.from(w.w.slice(4))).toEqual(Array.from(new Float32Array([1, a, b, L])));
    // Channels named after sides take the sides' colours, in any order (data/sideColours.ts).
    const of = (names: string[]) => tileChannelWeights(rules({ names, teamColors: true, mode: 'heat-teams' }))!.w;
    const [red, blue] = [of(['red', 'blue']), of(['blue', 'red'])];
    expect(Array.from(red.slice(4))).toEqual(Array.from(blue.slice(0, 4)));
    expect(Array.from(red.slice(0, 4))).toEqual(Array.from(blue.slice(4)));
  });

  it('the other channel: on no side of the difference, neutral in team colours, never a group', () => {
    const names = ['blue', 'red', ''];
    // Tiles alone, no side lists: the named channels split as the store's default (first half +).
    const d = tileChannelWeights(rules({ names, other: true, mode: 'heat-difference' }))!;
    expect(Array.from(d.w)).toEqual([1, -1, 0]);
    const t = tileChannelWeights(rules({ names: ['a', 'b', ''], other: true, mode: 'heat-teams', teamColors: true }))!;
    // Two groups' colours, as with two named channels; the other one without hue.
    expect(Array.from(t.w.slice(4, 8))).toEqual(Array.from(new Float32Array([1, teamHeatLab(1, 2)[1], teamHeatLab(1, 2)[2], teamHeatLab(1, 2)[0]])));
    expect(Array.from(t.w.slice(8))).toEqual(Array.from(new Float32Array([1, 0, 0, 0.7])));
    // With rows: found by label; the other channel is no group even when a group is named "".
    const g = tileChannelWeights(rules({ names, other: true, groups: ['red', ''], teamSign: new Int8Array([0, 0]) }));
    expect(Array.from(g!.w)).toEqual([1, 0, 1]);
    // Plain heat: the sum, no weights.
    expect(tileChannelWeights(rules({ names, other: true }))).toBeNull();
  });

  it('decodes a split tile with weights, one component and four', () => {
    const bytes = new Uint8Array(readFileSync(resolve(__dirname, '../../../native/vectors/tiles/tile.bin')));
    // Cell 1 holds 3 and 4 in the two channels.
    const one = decodeTile(bytes, {
      components: 1,
      w: new Float32Array([1, -1]),
      key: 'd',
    });
    expect(one.counts[1]).toBe(-1);
    const four = decodeTile(bytes, {
      components: 4,
      w: new Float32Array([1, 0.5, 0, 0.7, 1, -0.5, 0, 0.7]),
      key: 't',
    });
    expect(four.amp).toBeGreaterThan(0);
    expect(four.counts[1]).toBe(7);
    expect(four.rgba![4]).toBe(toHalf(7 / four.amp!));
    expect(four.rgba![5]).toBe(toHalf((3 * 0.5 - 4 * 0.5) / four.amp!));
    // Weights for another channel count are ignored: summed.
    expect(decodeTile(bytes, { components: 1, w: new Float32Array([2]), key: 'x' }).counts[1]).toBe(7);
  });

  it('half floats round as the GPU reads them', () => {
    expect(toHalf(1)).toBe(0x3c00);
    expect(toHalf(-2)).toBe(0xc000);
    expect(toHalf(0.5)).toBe(0x3800);
    expect(toHalf(65504)).toBe(0x7bff);
    expect(toHalf(1e9)).toBe(0x7c00);
    expect(toHalf(2 ** -24)).toBe(1);
  });
});

describe('heat tile LOD with a kernel', () => {
  it('refines no finer than the sprite needs', () => {
    const vp = new Float32Array([1 / 1000, 0, 0, 0, 0, 0, -1 / 1000, 0, 0, 1 / 1000, 0, 0, 0, 0, 0.5, 1]);
    const view = {
      viewProj: vp,
      cameraPos: new Float32Array([0, 100, 0]),
      perspective: false,
      pxPerUnit: 1,
      cellPx: 0.01,
      maxTiles: 4096,
    };
    const p = { x0: -1000, y0: -1000, size: 2000, leafLevel: 5 };
    const place = { sx: 1, sz: 1, ground: 0 };
    const deepest = (k?: { radius: number; minPx: number; maxPx: number }) => Math.max(...selectTiles(p, place, { ...view, kernel: k }).map((t) => t.level));
    expect(deepest()).toBe(5);
    // Radius 4: cells of 2000 / 2^l / 256 stop at 2-4 cells a radius.
    const l = deepest({ radius: 4, minPx: 0, maxPx: 0 });
    const cell = 2000 / (1 << l) / TILE;
    expect(l).toBeLessThan(5);
    expect(4 / cell).toBeGreaterThanOrEqual(KERNEL_CELLS / 2);
    expect(4 / cell).toBeLessThanOrEqual(KERNEL_CELLS);
    // The pixel clamp widens the sprite: 8 px at 1 px a unit is 8 units.
    expect(kernelRadius({ radius: 1, minPx: 8, maxPx: 0 }, 1, false, 1)).toBe(8);
    expect(kernelRadius({ radius: 100, minPx: 0, maxPx: 10 }, 2, true, 4)).toBe(20);
  });
  it('weighs a rate map into its three sums by side, unscaled', () => {
    const r = { names: ['a', 'b', 'c', ''], groups: null, mode: 'heat-difference', teamSign: null, positive: [0], negative: [1, 2], visibility: {}, splitMode: 0, splitScale: [2, 0.5] as [number, number], teamColors: false, other: true, rate: true };
    const w = tileChannelWeights(r)!;
    expect(w.components).toBe(4);
    expect(w.rate).toBe(true);
    // (either side, the + side, either side, 0) per channel; the other channel on neither.
    expect(Array.from(w.w)).toEqual([1, 1, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 0, 0, 0, 0]);
    expect(Array.from(tileSides(r)!)).toEqual([1, -1, -1, 0]);
    expect(tileSides({ ...r, mode: 'heat-teams' })).toBe(null);
  });

  it('signs a pyramid split by another column as the rows of each value or range are signed', () => {
    // A text column: the pyramid's most common values, then the other channel (on neither side).
    const pyr = { names: ['ak', 'awp', 'm4', ''], other: true, splitColumn: 'weapon' };
    const byLabels = { kind: 'categories' as const, column: 'weapon', positive: [1], negative: [0, 2], labels: ['awp', 'ak', 'knife'] };
    expect(Array.from(columnSplitSigns(byLabels, pyr, null)!)).toEqual([1, -1, 0, 0]);
    // A load's rows (no labels): by the column's categories, the same as the rows' sign table.
    const cats = ['', 'm4', 'ak', 'awp'];
    const rule = { kind: 'categories' as const, column: 'weapon', positive: [2], negative: [3, 0] };
    const ds = { attrs: [{ name: 'weapon', kind: 'category', categories: cats, data: new Float32Array(0), min: 0, max: 3 }] } as unknown as Dataset;
    const rows = buildSplitTable(ds, rule).sign!;
    const signs = columnSplitSigns(rule, pyr, cats)!;
    pyr.names.slice(0, 3).forEach((n, c) => expect(signs[c]).toBe(rows[cats.indexOf(n)]));
    expect(signs[3]).toBe(0);
    // The rows' table follows the labels too: a rule chosen on tiles signs a load's rows by value.
    expect(Array.from(buildSplitTable(ds, byLabels).sign!)).toEqual([0, 0, 1, -1]);
    // Another column's pyramid (or a group split): nothing to sign.
    expect(columnSplitSigns(byLabels, { ...pyr, splitColumn: 'team' }, null)).toBeNull();
    expect(columnSplitSigns({ kind: 'teams' }, pyr, null)).toBeNull();
    // A numeric column by its two ranges (+ first, ends in order); other ranges than drawn: not yet.
    const ranged = { names: ['0..5', '5..9', ''], other: true, splitColumn: 'hp', splitRanges: [[0, 5], [5, 9]] as [number, number][] };
    expect(Array.from(columnSplitSigns({ kind: 'range', column: 'hp', positive: [5, 0], negative: [5, 9] }, ranged, null)!)).toEqual([1, -1, 0]);
    expect(columnSplitSigns({ kind: 'range', column: 'hp', positive: [0, 4], negative: [5, 9] }, ranged, null)).toBeNull();
  });

  it('weighs a column split as the difference of its sides, scaled per side, or as the rate sums', () => {
    const columnSigns = new Int8Array([1, -1, 0]);
    const r = rules({ names: ['a', 'b', ''], mode: 'heat-difference', splitMode: 1, other: true, columnSigns, splitScale: [2, 0.5] });
    expect(Array.from(tileChannelWeights(r)!.w)).toEqual([2, -0.5, 0]);
    expect(Array.from(tileSides(r)!)).toEqual([1, -1, 0]);
    const rate = tileChannelWeights({ ...r, rate: true })!;
    expect(rate.rate).toBe(true);
    expect(Array.from(rate.w)).toEqual([1, 1, 1, 0, 1, 0, 1, 0, 0, 0, 0, 0]);
    // Not a difference: the plain heat.
    expect(tileChannelWeights({ ...r, mode: 'heat-simple' })).toBeNull();
  });
});
