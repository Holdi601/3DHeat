import { afterEach, describe, expect, it } from 'vitest';
import { lanes } from '../cut/draw';
import { useReplayStore } from '../state/replayStore';
import { Engine } from './engine';

/** The units a cut takes away are not drawn, but they are in the match: the counts, the list's card and the way to them need to know where. */
interface Seam {
  cutNow: unknown;
  underNow: unknown;
  liveTracks: { person: number }[];
  cutUnits: { person: number; y: number }[];
  volumesLive(): boolean;
  filterCubes(cubes: Float32Array, count: number, stride: number, rows: Int32Array, poses: null, posed: null): number;
  trackOf(p: number): { person: number; y: number } | undefined;
}
const STRIDE = 8;
const at = (heights: number[]) => {
  const cubes = new Float32Array(heights.length * STRIDE);
  heights.forEach((y, i) => cubes.set([i, y, 0], i * STRIDE));
  return cubes;
};
const engine = (): Seam => Object.assign(Object.create(Engine.prototype), { cutNow: { level: null, data: lanes({ minY: 2, maxY: 5 }) }, underNow: null, dataset: { personId: Uint16Array.of(10, 11, 12, 13) }, volumesLive: () => false, liveTracks: [], cutUnits: [] }) as Seam;
const rows = () => Int32Array.of(0, 1, 2, 3);

afterEach(() => useReplayStore.setState({ follow: null }));

describe('the units the cut takes away', () => {
  it('are named with their place, and the ones left are drawn', () => {
    const e = engine();
    const cubes = at([0, 3, 9, 4]);
    expect(e.filterCubes(cubes, 4, STRIDE, rows(), null, null)).toBe(2);
    expect(e.cutUnits.map((x) => [x.person, x.y])).toEqual([[10, 0], [12, 9]]);
    expect([cubes[0], cubes[STRIDE]]).toEqual([1, 3]);
    e.liveTracks = [{ person: 11 }, { person: 13 }];
    expect([e.trackOf(12)?.y, e.trackOf(11)?.person, e.trackOf(99)]).toEqual([9, 11, undefined]);
  });

  it('never are the one followed, and none are left over from a cut taken off', () => {
    const e = engine();
    useReplayStore.setState({ follow: 12 });
    expect(e.filterCubes(at([0, 3, 9, 4]), 4, STRIDE, rows(), null, null)).toBe(3);
    expect(e.cutUnits.map((x) => x.person)).toEqual([10]);
    e.cutNow = null;
    expect(e.filterCubes(at([0, 3, 9, 4]), 4, STRIDE, rows(), null, null)).toBe(4);
    expect(e.cutUnits).toEqual([]);
  });

  it('above the ground go too while only the under ground is shown', () => {
    const e = engine();
    e.underNow = { at: (_x: number, y: number) => y < 3.5 };
    expect(e.filterCubes(at([0, 3, 9, 4]), 4, STRIDE, rows(), null, null)).toBe(1);
    expect(e.cutUnits).toHaveLength(3);
  });
});
