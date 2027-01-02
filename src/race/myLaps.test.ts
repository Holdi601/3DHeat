import { describe, expect, it } from 'vitest';
import { AT_ONCE, lapsToLoad, readMyLaps } from './myLaps';
import { findLaps } from '../ui/race/MyLaps';

const RING = 'Made-up Ring (course_0_0_to_0_0)';
const CAR = `${RING}/A/Some Car '20 (car7)/7-700/untagged`;
const both = (p: string): [string, number, number][] => [
  [p, 10, 5],
  [`${p}.tele.gz`, 20, 5],
];
const answer = {
  places: [
    {
      id: 'fh-companion',
      files: [
        ...both(`${CAR}/2026-09-01_10-00-00_61.5s.json`),
        ...both(`${CAR}/2026-09-02_10-00-00_60.25s_standing.json`),
        [`${CAR}/2026-09-03_10-00-00_70s_freeroam - Some Car '20 - Made-up Ring.json`, 10, 5],
        ...both(`course_100_200_to_300_400/B/car9/x/untagged/2026-10-01_10-00-00_45s_sprint.json`),
        ...both(`unfinished/${RING}/A/Some Car '20 (car7)/2026-12-01_10-00-00_9s.json`),
        'nonsense',
      ],
    },
    { id: 'own', files: [['club/Blue car/one.ibt', 30, 1_000], ['club/Red car/two.session.json', 30, 2_000]] },
    null,
  ],
};

describe('the laps of this computer', () => {
  it('are listed by course and car from their paths, the last driven first', () => {
    const c = readMyLaps(answer);
    expect(c.map((x) => [x.name, x.laps])).toEqual([['', 1], ['Made-up Ring', 3], ['club', 2]]);
    expect(c[2].cars.map((x) => x.name)).toEqual(['Red car', 'Blue car']);
    const car = c[1].cars[0];
    expect([car.name, car.cls, car.best, car.laps.length]).toEqual(["Some Car '20", 'A', 60.25, 3]);
    expect(car.laps.map((l) => [l.seconds, l.tele, l.standing])).toEqual([[61.5, true, false], [60.25, true, true], [70, false, false]]);
    expect(c[0].cars[0]).toMatchObject({ name: '#9', cls: 'B', best: 45 });
    expect(readMyLaps(null)).toEqual([]);
    expect(readMyLaps({ places: 3 })).toEqual([]);
  });

  it('the last lap and the quickest are loaded, not more than a lap tool takes', () => {
    const laps = Array.from({ length: 20 }, (_, k) => ({ place: 'own', path: `${k}`, tele: false, bytes: 1, when: k, seconds: 100 - (k % 10), standing: false }));
    const got = lapsToLoad({ key: '', name: '', cls: '', laps, when: 19 });
    expect(got).toHaveLength(AT_ONCE);
    expect(got[0].path).toBe('19');
    expect(got.slice(1).every((l) => l.seconds! <= 95)).toBe(true);
  });

  it('a search finds courses and cars, and a course by name keeps every car', () => {
    const c = readMyLaps(answer);
    expect(findLaps(c, 'some RING').map((x) => x.name)).toEqual(['Made-up Ring']);
    expect(findLaps(c, 'car 9')).toHaveLength(0);
    expect(findLaps(c, '#9')).toHaveLength(1);
    expect(findLaps(c, ' ')).toHaveLength(3);
  });
});
