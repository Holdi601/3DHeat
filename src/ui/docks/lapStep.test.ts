import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMO_CARS, syntheticLap } from '../../race/synthetic';
import { raceClock, useRaceStore } from '../../state/raceStore';
import { useShell } from '../shell/shellStore';
import { markKeyLive } from '../viewShortcuts';
import { raceMarks, useRaceMarks } from '../../race/marks';
import { compareWith, lapsShown, othersIn, raceJump, raceStops, stepLap, swapLaps, toggleRaceMark } from './lapStep';
import { useJump } from './jump';

vi.mock('../shell/kit', async (real) => ({ ...(await real<typeof import('../shell/kit')>()), toast: () => {} }));
vi.mock('../viewKeys', async (real) => ({ ...(await real<typeof import('../viewKeys')>()), viewHasKeys: () => true }));

const ids = () => useRaceStore.getState().laps.map((l) => l.id);
const now = () => {
  const at = lapsShown(useRaceStore.getState());
  return [at.watched, at.against];
};

beforeEach(() => {
  const car = DEMO_CARS[0];
  const s = useRaceStore.getState();
  s.clearLaps();
  // The third is the fastest, the first the slowest.
  s.addLaps([
    syntheticLap(car, { overslow: { corner: 4, factor: 0.7 }, brakeEarly: { corner: 2, metres: 45 } }, 'a'),
    syntheticLap(car, { overslow: { corner: 4, factor: 0.85 } }, 'b'),
    syntheticLap(car, {}, 'c'),
    syntheticLap(car, { overslow: { corner: 3, factor: 0.8 } }, 'd'),
  ]);
  s.setFocus('b');
  raceClock.set(0);
  useJump.getState().patch('race', { kind: 'corners', lead: 3, camera: true });
});

describe('the laps step like rounds', () => {
  it('goes through the list and stops at its ends, a chasing camera along', () => {
    expect(ids()).toEqual(['a', 'b', 'c', 'd']);
    expect(now()).toEqual([1, 2]);
    useRaceStore.getState().setFollow('b');
    expect(stepLap(-1)).toBe(true);
    expect([now(), useRaceStore.getState().follow]).toEqual([[0, 2], 'a']);
    expect(stepLap(-1)).toBe(false);
    // Somebody else's car chased: left alone.
    useRaceStore.getState().setFollow('d');
    stepLap(1);
    expect(useRaceStore.getState().follow).toBe('d');
  });

  it('says by how much the lap watched is slower, and swaps the two', () => {
    const gap = lapsShown(useRaceStore.getState()).gap!;
    expect(gap).toBeGreaterThan(0);
    expect(swapLaps()).toBe(true);
    expect(now()).toEqual([2, 1]);
    expect(lapsShown(useRaceStore.getState()).gap).toBeCloseTo(-gap, 9);
  });

  it('compares with the fastest lap or the one before, and keeps to the one before while stepping', () => {
    compareWith('before');
    expect(now()).toEqual([1, 0]);
    stepLap(1);
    expect(now()).toEqual([2, 1]);
    compareWith('best');
    // The fastest itself is watched: nothing to compare it with.
    expect(now()).toEqual([2, 1]);
    stepLap(1);
    compareWith('best');
    expect(now()).toEqual([3, 2]);
  });

  it('offers every other car by its fastest whole lap, the fastest car first', () => {
    const at = () => lapsShown(useRaceStore.getState());
    expect(othersIn(at())).toEqual([]);
    const other = { ...DEMO_CARS[0], name: '#4' };
    const third = { ...DEMO_CARS[0], name: '#7' };
    const slow = syntheticLap(other, { overslow: { corner: 4, factor: 0.7 } }, 'e');
    const quick = syntheticLap(other, {}, 'f');
    const part = { ...syntheticLap(other, {}, 'g'), seconds: 1, complete: false };
    const half = { ...syntheticLap(third, {}, 'h'), seconds: 2, complete: false };
    useRaceStore.getState().addLaps([half, slow, quick, part]);
    expect(othersIn(at()).map((o) => [o.name, at().laps[o.lap].id])).toEqual([['#4', 'f'], ['#7', 'h']]);
    // One of theirs watched: the own car is among the others.
    useRaceStore.getState().setFocus('e');
    expect(othersIn(at()).map((o) => at().laps[o.lap].id)).toEqual(['c', 'h']);
    // A human and a controller in the same car are two.
    useRaceStore.getState().addLaps([{ ...syntheticLap(DEMO_CARS[0], {}, 'i'), car: { ...DEMO_CARS[0], name: '#7', driver: 'MPC' } }]);
    expect(othersIn(at()).map((o) => o.name)).toContain('MPC · #7');
  });

  it('has its keys in the new layout only', () => {
    useRaceStore.setState({ tab: 'race' });
    for (const layout of ['classic', 'docks'] as const) {
      useShell.setState({ layout });
      expect(['nextLap', 'prevLap', 'nextEvent', 'prevEvent'].map(markKeyLive)).toEqual(Array(4).fill(layout === 'docks'));
    }
    useShell.setState({ layout: 'classic' });
    useRaceStore.setState({ tab: 'heat' });
  });
});

describe('the jump on the race tab', () => {
  it('goes from corner to corner, a few seconds before each, and round again', () => {
    const a = useRaceStore.getState().analysis!;
    const n = raceStops(a, 'b').corners.length;
    expect(n).toBeGreaterThan(2);
    const at: number[] = [];
    for (let i = 0; i < n; i++) {
      expect(raceJump(null, true)).toBe(true);
      at.push(raceClock.time);
    }
    for (let i = 1; i < n; i++) expect(at[i]).toBeGreaterThan(at[i - 1]);
    raceJump(null, false);
    expect(raceClock.time).toBeCloseTo(at[n - 2], 6);
  });

  it('knows only the losses of the lap watched as mistakes', () => {
    const a = useRaceStore.getState().analysis!;
    const lost = (id: string) => a.findings.filter((f) => f.lapId === id && f.outcome === 'loss').length;
    expect(lost('a')).toBeGreaterThan(0);
    expect(raceStops(a, 'a').mistakes).toHaveLength(lost('a'));
    // Kept a lap: the next one's are its own.
    expect(raceStops(a, 'c').mistakes).toHaveLength(lost('c'));
  });

  it('moves the camera unless it chases a car or is told to stay', () => {
    const frameAround = vi.fn();
    const engine = { frameAround } as never;
    raceJump(engine, true);
    expect(frameAround).toHaveBeenCalledTimes(1);
    useJump.getState().patch('race', { camera: false });
    raceJump(engine, true);
    useJump.getState().patch('race', { camera: true });
    useRaceStore.getState().setFollow('b');
    raceJump(engine, true);
    expect(frameAround).toHaveBeenCalledTimes(1);
  });

  it('goes through the bookmarks on the course, whichever lap is watched; a second press there takes one away', () => {
    const { analysis, laps } = useRaceStore.getState();
    const grid = analysis!.alignment.grid;
    const long = grid[grid.length - 1];
    useRaceMarks.setState({ track: '', at: [] });
    toggleRaceMark(long * 0.5);
    toggleRaceMark(long * 0.2);
    const marks = raceMarks(laps, useRaceMarks.getState());
    expect(marks).toEqual([long * 0.2, long * 0.5]);
    for (const lap of ['a', 'b']) expect(raceStops(analysis!, lap, marks).bookmarks.map((x) => x.s)).toEqual(marks);
    useJump.getState().patch('race', { kind: 'bookmarks', lead: 0 });
    raceClock.set(0);
    raceJump(null, true);
    const first = raceClock.time;
    raceJump(null, true);
    expect(raceClock.time).toBeGreaterThan(first);
    // Near enough is the same place.
    toggleRaceMark(long * 0.503);
    expect(raceMarks(laps, useRaceMarks.getState())).toEqual([long * 0.2]);
    // Another course has none of them.
    expect(raceMarks([{ ...laps[0], track: 'elsewhere' }], useRaceMarks.getState())).toEqual([]);
  });
});

