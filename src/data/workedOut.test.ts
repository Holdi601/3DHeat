/** Places a converter worked out (a strategy game's unit between two times its replay names it) are never shown as recorded ones. */
import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { MotionModel } from '../figures/motion';
import { VertexBuffer } from '../race/geometry';
import { WorkedOutMarks, type WorkedOutView } from '../figures/workedOutMarks';
import { matchOfRow } from './matchRows';
import { onlyRecorded, workedOutAt, workedOutRows } from './workedOut';
import { toggleRecorded } from '../ui/replay/WorkedOutNote';

const text = (name: string, values: string[]) => {
  const categories = [...new Set(values)];
  return { name, kind: 'category', data: Uint32Array.from(values, (v) => categories.indexOf(v)), min: 0, max: categories.length - 1, categories };
};

/** Unit 0 walks: recorded at 0 s and 10 s, by its orders between; unit 1 is a building, recorded all along. */
function match(from = ['recorded', 'order', 'order', 'recorded', 'recorded', 'recorded']): Dataset {
  const n = 6;
  return {
    name: 'made', count: n,
    px: Float32Array.of(0, 4, 8, 10, 50, 50), py: new Float32Array(n), pz: new Float32Array(n),
    time: Float32Array.of(0, 4, 8, 10, 0, 10),
    personId: Uint32Array.of(0, 0, 0, 0, 1, 1), personLabels: ['Marine 1', 'Barracks 1'], teamId: null, teamLabels: [], sessionId: null, sessionLabels: [],
    attrs: [text('event', Array(n).fill('position')), text('posFrom', from)], bounds: { min: [0, 0, 0], max: [50, 0, 0] },
  } as unknown as Dataset;
}

describe('worked-out places', () => {
  it('says of each moment whether the place is recorded, also between two samples', () => {
    const d = match();
    const rows = workedOutRows(d)!;
    const at = (p: number, t: number) => workedOutAt(d, rows, p, t);
    expect([at(0, 0), at(0, 2), at(0, 4), at(0, 9), at(0, 10)]).toEqual([false, true, true, true, false]);
    expect([at(1, 0), at(1, 5)]).toEqual([false, false]);
  });

  it('goes by the match shown where the same unit is in two matches on one clock', () => {
    const d = match(['recorded', 'order', 'recorded', 'order', 'recorded', 'recorded']);
    d.attrs.push(text('matchId', ['m1', 'm2', 'm1', 'm2', 'm1', 'm1']) as unknown as Dataset['attrs'][number]);
    const rows = workedOutRows(d)!;
    const [m1, m2] = [matchOfRow(d, 0), matchOfRow(d, 1)];
    expect([workedOutAt(d, rows, 0, 6, m1), workedOutAt(d, rows, 0, 9, m1), workedOutAt(d, rows, 0, 9, m2), workedOutAt(d, rows, 0, 2, m2)]).toEqual([false, false, true, false]);
  });

  it('is silent for data that says nothing of it, or whose places are all exact (played by the game itself)', () => {
    expect(workedOutRows({ ...match(), attrs: [] } as unknown as Dataset)).toBeNull();
    expect(workedOutRows(match(Array(6).fill('played')))).toBeNull();
    expect(onlyRecorded(match(Array(6).fill('played')))).toBeNull();
  });

  it('rings the units at a worked-out place, under them and in a light tone of their colour, and nobody else', () => {
    const d = match();
    const m = MotionModel.of(d)!;
    const marks = new WorkedOutMarks();
    const view: WorkedOutView = { t: 4, session: -1, pixelSize: () => 0.001, units: 1, colourOf: () => [1, 0, 0] };
    const out = new VertexBuffer();
    expect(marks.build(d, m, view, out)).toBe(1);
    const xs = Array.from({ length: out.count }, (_, i) => out.data[i * 7]);
    expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(4, 1);
    expect([out.data[3], out.data[4], out.data[5]]).toEqual([1, 0.5, 0.5]);
    expect(marks.build(d, m, { ...view, t: 10 }, new VertexBuffer())).toBe(0);
    expect(marks.build(d, m, { ...view, shown: () => false }, new VertexBuffer())).toBe(0);
    // As wide as the figure where that is wider.
    const wide = new VertexBuffer();
    marks.build(d, m, { ...view, halfOf: () => 6 }, wide);
    expect(Math.max(...Array.from({ length: wide.count }, (_, i) => wide.data[i * 7]))).toBeGreaterThan(9.9);
  });

  it('leaves them out of the heat at a click, and takes that back', () => {
    const only = onlyRecorded(match())!;
    expect(only).toEqual({ kind: 'categories', column: 'posFrom', allowed: [0] });
    const other = { kind: 'teams', allowed: [0] } as const;
    const on = toggleRecorded([{ ...other, allowed: [0] }], only);
    expect(on).toHaveLength(2);
    expect(toggleRecorded(on, only)).toEqual([{ kind: 'teams', allowed: [0] }]);
  });
});
