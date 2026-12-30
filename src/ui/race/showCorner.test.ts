import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_CARS, syntheticLap } from '../../race/synthetic';
import { raceClock, useRaceStore } from '../../state/raceStore';
import { referenceTimeAt, showCorner } from './actions';

beforeEach(() => {
  const s = useRaceStore.getState();
  s.clearLaps();
  s.addLaps([syntheticLap(DEMO_CARS[0], {}, 'a'), syntheticLap(DEMO_CARS[0], { overslow: { corner: 3, factor: 0.8 } }, 'b')]);
  raceClock.set(0);
});

describe("a corner's badge on the track (DESIGN.md R3-10)", () => {
  it('lines the cars up just before the corner and plays it, framing it', () => {
    const a = useRaceStore.getState().analysis!;
    const c = a.corners[2];
    const framed: number[][] = [];
    const engine = { frameAround: (x: number, y: number, z: number, r: number) => framed.push([x, y, z, r]) };
    showCorner(c.number, engine as never);
    const step = a.alignment.grid[1] - a.alignment.grid[0];
    const before = referenceTimeAt(Math.max(0, c.entry * step - 40))!;
    expect(raceClock.time).toBeCloseTo(Math.max(0, before - 1.5), 3);
    expect(useRaceStore.getState().replay.playing).toBe(true);
    expect(framed).toHaveLength(1);
  });

  it('shows the whole track when the same badge is clicked again', () => {
    const a = useRaceStore.getState().analysis!;
    const calls: string[] = [];
    const engine = { frameAround: () => calls.push('corner'), frameDataset: () => calls.push('all') };
    showCorner(a.corners[0].number, engine as never);
    showCorner(a.corners[0].number, engine as never);
    showCorner(a.corners[1].number, engine as never);
    expect(calls).toEqual(['corner', 'all', 'corner']);
  });

  it('does nothing for a corner the course does not have', () => {
    showCorner(999, null);
    expect(raceClock.time).toBe(0);
  });
});
