import { describe, expect, it } from 'vitest';
import { PLATE, blockHeight, COLOUR_STEPS, regionValues, shareOf, VALUE_LOOK, valueColour } from './choropleth';
import { emptyTally } from './data';
import type { RegionInfo, TableMeta } from './dataHost';

const table: TableMeta = {
  kind: 'regions',
  name: 'made up',
  set: 'countries',
  columns: ['cars', 'people'],
  times: ['2020', '2021'],
  rows: [
    { region: 'A', time: 0, values: [10, 5] },
    { region: 'A', time: 1, values: [20, 5] },
    { region: 'B', time: 1, values: [30, 0] },
    { region: 'C', time: 1, values: [NaN, 4] },
    // Two rows of one country in one year belong together.
    { region: 'A', time: 1, values: [2, 6] },
  ],
  unknown: [],
};

describe('countries by value', () => {
  it('takes the chosen column and year', () => {
    const v = regionValues({ ...VALUE_LOOK, time: 1 }, table, null, null, {})!;
    expect([...v.of]).toEqual([['A', 22], ['B', 30]]);
    expect(regionValues({ ...VALUE_LOOK, time: 0 }, table, null, null, {})!.of.size).toBe(1);
  });

  it('divides by a column or by the area, and leaves out what cannot be divided', () => {
    const per = regionValues({ ...VALUE_LOOK, time: 1, per: 1 }, table, null, null, {})!;
    expect([...per.of]).toEqual([['A', 2]]);
    const regions = { countries: [{ id: 'A', area: 2e6 }, { id: 'B', area: 10e6 }] as RegionInfo[] };
    const area = regionValues({ ...VALUE_LOOK, time: 1, per: 'area' }, table, null, null, regions)!;
    expect([...area.of]).toEqual([['A', 11], ['B', 3]]);
    // Without the areas yet there is nothing to show, rather than something wrong.
    expect(regionValues({ ...VALUE_LOOK, time: 1, per: 'area' }, table, null, null, {})).toBeNull();
  });

  it('counts rows per country', () => {
    const rows = { set: 'countries' as const, ids: ['A', 'B'], tallies: [{ rows: 4, valued: 4, sum: 10, min: 1, max: 5 }, emptyTally()], none: emptyTally(), measure: { kind: 'avg' as const, column: 0 } };
    expect([...regionValues({ ...VALUE_LOOK, source: 'rows' }, null, null, rows, {})!.of]).toEqual([['A', 2.5]]);
  });

  it('gives colours by rank or evenly, equal values one colour', () => {
    const rows = (areas: number[]) => regionValues({ ...VALUE_LOOK, source: 'rows' }, null, null, { set: 'countries', ids: ['A', 'B', 'C', 'D'], tallies: [2, 1000, 1, 2].map((sum) => ({ rows: 1, valued: 1, sum, min: sum, max: sum })), none: emptyTally(), measure: { kind: 'sum', column: 0 } }, { countries: ['A', 'B', 'C', 'D'].map((id, i) => ({ id, area: areas[i] }) as RegionInfo) })!;
    const s = rows([1e9, 1e9, 1e9, 1e9]);
    expect([...s.sorted]).toEqual([1, 2, 2, 1000]);
    // A hundred islets do not push the large ones into one colour: what counts is how much land each step covers.
    const land = rows([4e12, 4e12, 1e6, 4e12]);
    expect(shareOf(2, land, 'rank')).toBeCloseTo(4 / 10, 2);
    expect(shareOf(1, s, 'rank')).toBe(0);
    expect(shareOf(2, s, 'rank')).toBeCloseTo(0.5);
    expect(shareOf(1000, s, 'rank')).toBe(1);
    expect(shareOf(500, s, 'even')).toBeCloseTo(0.5);
    expect(new Set(Array.from({ length: 500 }, (_, i) => valueColour(i / 499, 'sea').join())).size).toBe(COLOUR_STEPS + 1);
  });

  it('raises blocks in proportion', () => {
    const s = Float64Array.of(-5, 10, 40);
    expect(blockHeight(40, s, 800)).toBe(PLATE + 800_000);
    expect(blockHeight(10, s, 800)).toBe(PLATE + 200_000);
    expect(blockHeight(-5, s, 800)).toBe(0);
    expect(blockHeight(40, s, 0)).toBe(0);
  });
});
