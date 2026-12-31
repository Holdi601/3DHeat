import { beforeEach, describe, expect, it } from 'vitest';
import { readLaps } from '../../race/adapters';
import { useRaceStore } from '../../state/raceStore';
import { loadBestLap } from './actions';

/** A made-up lap round a circle: no game, no car. */
function lap(track: string, seconds: number, coach = false): string {
  const n = 60;
  const ang = (i: number) => (2 * Math.PI * i) / (n - 1);
  const row = (f: (i: number) => number) => Array.from({ length: n }, (_, i) => f(i));
  return JSON.stringify({
    format: 'heat3d-lap', version: 1, game: 'some-game', track, car: { name: 'Car' }, lap: { seconds, complete: true },
    channels: { time: row((i) => (seconds * i) / (n - 1)), x: row((i) => 100 * Math.cos(ang(i))), y: row(() => 0), z: row((i) => 100 * Math.sin(ang(i))) },
    ...(coach ? { coach: { version: 1, lap: { driver: 'Ann', seconds: 21 }, best: seconds, paper: seconds, laps: [], corners: [{ corner: 1, start: [100, 0, 0], middle: [0, 0, 100], end: [-100, 0, 0], seconds: 5.4, best: 5, gap: 0.4, driver: 0.3, line: 0.1, certainty: 'medium', next: null }], order: [] } } : {}),
  });
}
const open = (track: string, seconds: number) => useRaceStore.getState().addLaps(readLaps(lap(track, seconds), `${track}.json`));
const loaded = () => useRaceStore.getState().laps.map((l) => `${l.track} ${Math.round(l.seconds)}${l.coach ? ' best' : ''}`);

beforeEach(() => {
  useRaceStore.getState().clearLaps();
  useRaceStore.getState().setCourses(null);
});

describe('the best lap this computer worked out', () => {
  it('comes beside the laps of its course, in place of an older answer', async () => {
    open('circle', 21);
    await loadBestLap(lap('circle', 20, true));
    await loadBestLap(lap('circle', 19, true));
    expect(loaded()).toEqual(['circle 21', 'circle 19 best']);
    expect(useRaceStore.getState().courses).toBeNull();
  });

  it('is offered, not put in place of the laps of another course opened while it was worked out', async () => {
    open('oval', 31);
    await loadBestLap(lap('circle', 20, true));
    expect(loaded()).toEqual(['oval 31']);
    const [offer] = useRaceStore.getState().courses!;
    expect([offer.name, offer.laps]).toEqual(['circle', 1]);
    offer.load();
    await new Promise((r) => setTimeout(r, 50));
    expect(loaded()).toEqual(['circle 20 best']);
    expect(useRaceStore.getState().courses).toBeNull();
  });
});
