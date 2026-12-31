import { describe, expect, it } from 'vitest';
import { tableToBlock, type MemoryTable } from './tableIngest';
import { FewNumbers, Words } from './words';
import { DEFAULT_AXIS_MAPPING, type ColumnMapping } from '../state/types';

const table = (): MemoryTable => ({
  columns: ['X', 'Y', 'Z', 'Time', 'Who', 'Side', 'Near', 'Unused'],
  data: [
    Float64Array.of(1, 2, 3),
    Float64Array.of(4, 5, 6),
    Float64Array.of(7, 8, 9),
    Float64Array.of(0, 1, 2),
    new Words(Uint8Array.of(1, 0, 1), ['b', 'a']),
    ['red', 'blue', 'red'],
    new FewNumbers(3, Uint32Array.of(1), Float64Array.of(0.5)),
    Float64Array.of(1, 1, 1),
  ],
  numeric: [true, true, true, true, false, false, true, true],
  rows: 3,
});
const mapping: ColumnMapping = {
  x: 'X', y: 'Y', z: 'Z', lookMode: 'none', yaw: null, pitch: null, dirX: null, dirY: null, dirZ: null,
  angleUnit: 'degrees', personId: 'Who', teamId: 'Side', sessionId: 'Who', time: 'Time', timeUnit: 'seconds',
  extra: ['Side', 'Near', 'X', 'Missing'], extraNumeric: {}, delimiter: ',', axes: { ...DEFAULT_AXIS_MAPPING },
};

describe('a table into a block', () => {
  it('reads every kind of column', () => {
    const b = tableToBlock(table(), new File([], 'a'), mapping, () => {});
    expect([b.personLabels, [...b.personIds!]]).toEqual([['a', 'b'], [0, 1, 0]]);
    expect([b.teamLabels, [...b.teamIds!]]).toEqual([['red', 'blue'], [0, 1, 0]]);
    expect(b.attrs.map((a) => [a.name, a.kind, [...a.data]])).toEqual([
      ['Side', 'category', [0, 1, 0]],
      ['Near', 'number', [NaN, 0.5, NaN]],
      ['X', 'number', [1, 2, 3]],
    ]);
  });

  it('a spent table lets go of a column with its last use, and gives the same block', () => {
    const t = table();
    const b = tableToBlock(t, new File([], 'a'), mapping, () => {}, 1, {}, true);
    expect(t.data.every((d) => d.length === 0)).toBe(true);
    const kept = table();
    expect(b).toEqual(tableToBlock(kept, new File([], 'a'), mapping, () => {}));
    expect(kept.data.every((d) => d.length === 3)).toBe(true);
  });
});
