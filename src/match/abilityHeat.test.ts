import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { rootOf } from '../state/lineage';
import { abilitiesUsed, castDataset, castsOf, chosen } from './abilityHeat';

/** Bramblewick (0) and Oskarine (1), made up. Z is up in the table, as the hints say; y is drawn negated. */
type Row = [time: number, person: number, event: string, other: string, text: string, x: number, to?: [number, number, number]];

function table(rows: Row[], points = true): Dataset {
  const category = (name: string, words: string[]) => {
    const categories = [...new Set(words)];
    return { name, kind: 'category', categories, data: Uint32Array.from(words.map((w) => categories.indexOf(w))) };
  };
  const n = rows.length;
  return {
    id: 't', name: 't', count: n, timeSorted: true, axes: { up: 'z', flipX: false, flipY: true, flipZ: false, scale: 1 }, bounds: { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 },
    px: Float32Array.from(rows.map((r) => r[5])), py: new Float32Array(n), pz: new Float32Array(n),
    time: Float32Array.from(rows.map((r) => r[0])), personId: Uint32Array.from(rows.map((r) => r[1])), personLabels: ['A', 'B'],
    attrs: [category('event', rows.map((r) => r[2])), category('other', rows.map((r) => r[3])), category('text', rows.map((r) => r[4])),
      ...(points ? (['toX', 'toY', 'toZ'] as const).map((name, i) => ({ name, kind: 'number', data: Float32Array.from(rows.map((r) => r[6]?.[i] ?? NaN)) })) : [])],
  } as unknown as Dataset;
}

const d = table([
  [1, 0, 'ability', '', 'ember_ring', 10, [100, 200, 5]],
  [2, 0, 'damage', 'creep_moth', 'ember_ring', 10],
  [3, 0, 'damage', 'hero_oskarine', 'ember_ring', 10],
  [9, 0, 'ability', '', 'ember_ring', 11, [110, 210, 5]],
  [9.5, 1, 'damage', 'hero_bramblewick', 'ember_ring', 50],
  [13, 0, 'damage', 'hero_oskarine', 'ember_ring', 12],
  [20, 1, 'ability', 'creep_moth', 'gear_gust', 50],
  [21, 1, 'ability', 'movement', 'stilt_hop', 50],
]);

describe('heat of abilities', () => {
  it('says what a cast hit only where the table does', () => {
    // The second ring: another hero's damage and damage 4 s later are not its own.
    expect(castsOf(d).map((c) => [c.ability, c.hit])).toEqual([['ember_ring', 'hero'], ['ember_ring', 'none'], ['gear_gust', 'unit']]);
  });

  it('chooses by ability, hero and what was hit', () => {
    const all = castsOf(d);
    expect(chosen(all, { ability: 'ember_ring', person: -1, hit: 'any' })).toHaveLength(2);
    expect(chosen(all, { ability: '', person: 1, hit: 'any' })).toHaveLength(1);
    expect(chosen(all, { ability: '', person: -1, hit: 'none' }).map((c) => c.row)).toEqual([3]);
    expect(abilitiesUsed(all)).toEqual([{ ability: 'ember_ring', count: 2 }, { ability: 'gear_gust', count: 1 }]);
  });

  it('stands where the hero was, or where it landed, in the axes of the data', () => {
    const all = castsOf(d);
    const cast = castDataset(d, all, 'cast');
    expect([cast.data.count, cast.without, [...cast.data.px]]).toEqual([3, 0, [10, 11, 50]]);
    const landed = castDataset(d, all, 'landed');
    expect([landed.data.count, landed.without]).toEqual([2, 1]);
    expect([[...landed.data.px], [...landed.data.py], [...landed.data.pz]]).toEqual([[100, 110], [5, 5], [-200, -210]]);
    expect(landed.data.bounds).toMatchObject({ minX: 100, maxX: 110, minZ: -210, maxZ: -200 });
    expect(landed.data.time).toHaveLength(2);
    expect(rootOf(landed.data)).toBe(d);
    // A list a session, as long as the table by chance, is no column of it.
    const sessionStart = new Float32Array(d.count);
    expect(castDataset({ ...d, sessionStart }, all, 'cast').data.sessionStart).toBe(sessionStart);
    // The loaded data is as it was.
    expect([d.count, d.px[0]]).toEqual([8, 10]);
  });

  it('knows no point where the table has none', () => {
    const old = table([[1, 0, 'ability', '', 'ember_ring', 10]], false);
    expect(castDataset(old, castsOf(old), 'landed')).toMatchObject({ without: 1, data: { count: 0 } });
  });
});
