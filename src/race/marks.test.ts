import { beforeEach, describe, expect, it, vi } from 'vitest';

const kept = vi.hoisted(() => {
  const box = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => void box.set(k, v), removeItem: (k: string) => void box.delete(k) });
  return box;
});
const bookmarks = vi.hoisted(() => vi.fn((_ids: number[], at?: number[]) => Promise.resolve({ at: at ?? [250, 900] })));
vi.mock('../library/api', () => ({ lib: { bookmarks } }));

import { useRaceStore } from '../state/raceStore';
import { marksFromLibrary, raceMarks, setRaceMarks, useRaceMarks } from './marks';
import { DEMO_CARS, syntheticLap } from './synthetic';

const drive = (track: string | undefined, id: string) => {
  useRaceStore.getState().clearLaps();
  useRaceStore.getState().addLaps([{ ...syntheticLap(DEMO_CARS[0], {}, id), track }]);
};
const now = () => raceMarks(useRaceStore.getState().laps, useRaceMarks.getState());
const set = (...at: number[]) => setRaceMarks(useRaceStore.getState().laps, at);

beforeEach(() => {
  kept.clear();
  useRaceMarks.setState({ track: '', at: [] });
  bookmarks.mockClear();
});

describe('bookmarks on a course', () => {
  it('are there again whenever its laps are, and another course has its own', () => {
    drive('One', 'a');
    set(500, 100);
    drive('Two', 'b');
    expect(now()).toEqual([]);
    set(40);
    drive('One', 'c');
    expect(now()).toEqual([100, 500]);
    // Taken away is taken away.
    set();
    drive('Two', 'd');
    expect(now()).toEqual([40]);
    drive('One', 'e');
    expect(now()).toEqual([]);
    expect(bookmarks).not.toHaveBeenCalled();
  });

  it('of laps that name no course last for the visit only', () => {
    drive(undefined, 'a');
    set(70);
    expect(now()).toEqual([70]);
    expect(kept.size).toBe(0);
  });

  it('come with laps from the Library, and changes go back to them', async () => {
    drive('One', 'a');
    set(100);
    await marksFromLibrary([7, 8]);
    expect(now()).toEqual([100, 250, 900]);
    set(100, 250);
    expect(bookmarks).toHaveBeenLastCalledWith([7, 8], [100, 250]);
    // Another course's laps from disk: the Library's stay as they are.
    drive('Two', 'b');
    bookmarks.mockClear();
    set(5);
    expect(bookmarks).not.toHaveBeenCalled();
  });

  it('survive what somebody else wrote in the browser\'s storage', () => {
    kept.set('heat3d.race.marks', '{"One":[3,"x",null,1,3]}');
    drive('One', 'a');
    expect(now()).toEqual([1, 3]);
    kept.set('heat3d.race.marks', 'no json');
    drive('Two', 'b');
    expect(now()).toEqual([]);
  });
});
