import { describe, expect, it } from 'vitest';
import { datasetOf, type Row } from '../nearmiss/fixture';
import { influencesOf, influenceMarks } from './store';
import { compareVolleys, volleysWith } from './compare';
import './rows';

// Synthetic only: A fires five volleys; a reload booster is on for two of them; B's concealment upgrade always.
const rows: Row[] = [
  { time: 0, who: 'A', event: 'position' },
  { time: 0, who: 'B', event: 'position' },
  { time: 0, who: 'A', event: 'influence', inflId: 'booster', inflKind: 'consumable', inflEffect: 1, inflWhat: 'reload', inflFactor: 0.5, inflFrom: 20, inflTo: 40 },
  { time: 0, who: 'B', event: 'influence', inflId: 'PCM027', inflKind: 'upgrade', inflEffect: 1, inflWhat: 'spread', inflFactor: 1.05, inflFrom: 0, inflOn: 'incoming' },
  { time: 0, who: 'A', event: 'influence', inflId: 'fire', inflKind: 'damage', inflEffect: -1, inflFrom: 50, inflTo: 60 },
];

describe('with and without', () => {
  const d = datasetOf(rows);
  const A = d.personLabels.indexOf('A');
  const B = d.personLabels.indexOf('B');
  const v = (time: number, hits: number, hitsExpected: number) => ({ session: 0, person: A, targetPerson: B, time, hits, hitsExpected });
  const volleys = [v(10, 1, 2), v(25, 3, 2), v(35, 2, 2), v(45, 0, 1), v(55, NaN, NaN)];

  it('counts the volleys, hits and expected hits each way, only for what was on at some and off at others', () => {
    const c = compareVolleys(influencesOf(d), volleys);
    // The concealment upgrade was on at every volley: nothing to compare it with.
    expect(c.map((x) => x.id)).toEqual(['booster', 'fire']);
    expect(c[0].with).toEqual({ volleys: 2, judged: 2, hits: 5, expected: 4 });
    expect(c[0].without).toEqual({ volleys: 3, judged: 2, hits: 1, expected: 3 });
    // Two judged volleys against two: no one may read a difference into it.
    expect(c[0].few).toBe(true);
  });

  it('says 3 volleys against 40 are too few, 12 against 30 are not', () => {
    const many = (n: number, from: number) => Array.from({ length: n }, (_, i) => v(from + i * 0.1, 1, 1));
    expect(compareVolleys(influencesOf(d), [...many(3, 21), ...many(40, 100)])[0].few).toBe(true);
    expect(compareVolleys(influencesOf(d), [...many(12, 21), ...many(30, 100)])[0].few).toBe(false);
  });

  it('filters the volleys with or without one', () => {
    const set = influencesOf(d);
    expect(volleysWith(set, volleys, 'booster', true).map((x) => x.time)).toEqual([25, 35]);
    expect(volleysWith(set, volleys, 'booster', false).map((x) => x.time)).toEqual([10, 45, 55]);
  });

  it('leaves out the volleys of a match whose influences nobody wrote down', () => {
    // An older conversion loaded beside a newer one: its volleys were all said to be without the booster.
    const set = influencesOf(d);
    const old = Array.from({ length: 40 }, (_, i) => ({ ...v(20 + i * 0.1, 0, 1), session: 1 }));
    const recorded = (s: number) => s === 0;
    const c = compareVolleys(set, [...volleys, ...old], recorded);
    expect(c.map((x) => [x.id, x.with.volleys, x.without.volleys])).toEqual([['booster', 2, 3], ['fire', 1, 4]]);
    expect(volleysWith(set, [...volleys, ...old], 'booster', false, recorded)).toHaveLength(3);
    // One written with rows of its own all the same (states from columns every file has) counts where it is.
    expect(volleysWith(set, volleys, 'booster', false, () => false)).toHaveLength(3);
  });

  it('marks on the timeline where what comes and goes began, not what is fitted', () => {
    expect(influenceMarks(influencesOf(d), [A, B], -1)).toEqual([{ time: 20, effect: 1 }, { time: 50, effect: -1 }]);
  });

  it("marks a map's buff where the ship got it", () => {
    const withBuff = datasetOf([...rows, { time: 0, who: 'A', event: 'influence', inflId: 'buff:PCOM_Test', inflKind: 'buff', inflEffect: 1, inflWhat: 'reload', inflFactor: 0.8, inflFrom: 70, inflTo: 100 }]);
    const a = withBuff.personLabels.indexOf('A');
    expect(influenceMarks(influencesOf(withBuff), [a], -1).map((m) => m.time)).toEqual([20, 50, 70]);
  });

  it('marks what comes and goes all match long not at all, and the rare one beside it', () => {
    const boots: Row[] = Array.from({ length: 70 }, (_, i) => ({ time: 0, who: 'A', event: 'influence', inflId: 'boots', inflKind: 'status', inflEffect: 1, inflFrom: 10 * i, inflTo: 10 * i + 3 }));
    const busy = datasetOf([...rows, ...boots]);
    const a = influencesOf(busy).spans.find((s) => s.id === 'boots')!.person;
    expect(influenceMarks(influencesOf(busy), [a], -1)).toEqual([{ time: 20, effect: 1 }, { time: 50, effect: -1 }]);
  });

  it('marks what comes twice in each of many matches loaded together', () => {
    const many: Row[] = Array.from({ length: 80 }, (_, i) => ({ time: 0, who: 'A', event: 'influence', inflId: 'repair', inflKind: 'consumable', inflEffect: 1, inflFrom: 10 * (i % 2) + 5, inflTo: 10 * (i % 2) + 8 }));
    const d = Object.assign(datasetOf(many), { sessionId: Uint32Array.from(many, (_, i) => i >> 1), sessionLabels: Array.from({ length: 40 }, (_, i) => `battle ${i}`) });
    expect(influenceMarks(influencesOf(d), [0], 7).map((m) => m.time)).toEqual([5, 15]);
  });
});
