import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { abilityUses } from './abilityUses';

/** A made-up match: Bramblewick, a walking lantern, and Oskarine, a clockwork heron. */
type Row = [time: number, person: number, event: string, other: string, text: string, value: number, x: number];

function table(rows: Row[]): Dataset {
  const category = (name: string, words: string[]) => {
    const categories = [...new Set(words)];
    return { name, kind: 'category', categories, data: Uint32Array.from(words.map((w) => categories.indexOf(w))) };
  };
  return {
    id: 't', name: 't', count: rows.length, timeSorted: true,
    px: Float32Array.from(rows.map((r) => r[6])), py: new Float32Array(rows.length), pz: new Float32Array(rows.length),
    time: Float32Array.from(rows.map((r) => r[0])), personId: Uint32Array.from(rows.map((r) => r[1])),
    personLabels: ['Bramblewick', 'Oskarine'],
    attrs: [category('event', rows.map((r) => r[2])), category('other', rows.map((r) => r[3])), category('text', rows.map((r) => r[4])),
      { name: 'value', kind: 'number', data: Float32Array.from(rows.map((r) => r[5])) }],
  } as unknown as Dataset;
}

/** Number 71 is Bramblewick's ember ring: two casts right after their orders teach it. */
const learned: Row[] = [
  [1, 0, 'order', 'cast_position', '', 71, 50], [1.1, 0, 'ability', '', 'ember_ring', 2, 10],
  [5, 0, 'order', 'cast_position', '', 71, 60], [5.1, 0, 'ability', '', 'ember_ring', 2, 11],
];

describe('ability uses', () => {
  it('pairs a cast with the order that names its place', () => {
    const u = abilityUses(table([...learned, [9, 0, 'order', 'cast_position', '', 71, 90], [10, 0, 'order', 'move_to_position', '', NaN, 0], [11, 0, 'ability', '', 'ember_ring', 3, 12]]));
    expect(u).toHaveLength(3);
    expect(u[2]).toMatchObject({ time: 11, start: 9, level: 3, kind: 'ability', placeRow: 4 });
  });

  it('leaves start and place empty where no order fits', () => {
    const u = abilityUses(table([...learned, [20, 0, 'order', 'cast_position', '', 88, 70], [20.1, 0, 'ability', '', 'lamp_oil', 1, 12], [30, 0, 'ability', '', 'ember_ring', 2, 12]]));
    expect(u.slice(2).map((x) => [x.start, x.placeRow])).toEqual([[null, -1], [null, -1]]);
  });

  it("never takes another player's order", () => {
    const u = abilityUses(table([...learned, [40, 0, 'order', 'cast_position', '', 71, 90], [40.1, 1, 'ability', '', 'ember_ring', 1, 5]]));
    expect(u[2]).toMatchObject({ person: 1, start: null, placeRow: -1 });
  });

  it('keeps the unit hit and the kind of a row apart', () => {
    const u = abilityUses(table([[1, 0, 'ability', 'hero_oskarine', 'lamp_oil', 4, 0], [2, 1, 'ability', 'movement', 'stilt_hop', 24, 0], [3, 1, 'ability', 'ability', 'gear_gust', 34, 0]]));
    expect(u.map((x) => [x.kind, x.target, x.level])).toEqual([['ability', 'hero_oskarine', 4], ['movement', '', 0], ['ability', '', 0]]);
  });

  it("takes the hero's own heading for the way a cone or a line went: the table's look columns are that once loaded", () => {
    const d = { ...table([[1, 0, 'ability', '', 'lamp_oil', 1, 0], [2, 0, 'ability', '', 'lamp_oil', 1, 0]]), yaw: Float32Array.from([Math.PI / 2, 0]), pitch: new Float32Array(2) } as Dataset;
    const u = abilityUses(d);
    expect(u[0].dir?.map((x) => Math.round(x * 1000) / 1000 + 0)).toEqual([1, 0, 0]);
    // Nought both ways is a row that says none.
    expect(u[1].dir).toBeUndefined();
  });

  it('is empty for a table without abilities', () => {
    expect(abilityUses(table([[1, 0, 'shot', '', '', 0, 0]]))).toEqual([]);
  });
});
