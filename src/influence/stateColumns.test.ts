import { afterEach, describe, expect, it } from 'vitest';
import { setColumnAsk } from '../data/columnWant';
import { flightSeries, type FlightSeries } from '../data/flight';
import { sliceBudget, sliceFrame } from '../data/slices';
import type { Dataset } from '../state/types';
import { HIGH_G, highGOf, highGSpans, stateSpans } from './stateColumns';
import { influencesOf } from './store';
import { influenceSources, registerInfluenceSource } from './types';

type Row = Record<string, string | number>;

/** A made-up table: a column of text is a category, of numbers a number (NaN where a row leaves it out). */
function table(game: string, rows: Row[], sorted = true): Dataset {
  const persons = [...new Set(rows.map((r) => String(r.who)))];
  const names = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((n) => !['t', 'who', 'match'].includes(n));
  const attrs = names.map((name) => {
    if (rows.some((r) => typeof r[name] === 'string')) {
      const categories = [...new Set(rows.map((r) => String(r[name] ?? '')))];
      return { name, kind: 'category', data: Uint32Array.from(rows, (r) => categories.indexOf(String(r[name] ?? ''))), categories, min: 0, max: 1 };
    }
    return { name, kind: 'number', data: Float32Array.from(rows, (r) => Number(r[name] ?? NaN)), min: 0, max: 1 };
  });
  return {
    count: rows.length,
    time: Float64Array.from(rows, (r) => Number(r.t)),
    personId: Uint32Array.from(rows, (r) => persons.indexOf(String(r.who))),
    personLabels: persons,
    sessionId: Uint32Array.from(rows, (r) => Number(r.match ?? 0)),
    timeSorted: sorted,
    axes: { game },
    attrs,
  } as unknown as Dataset;
}

const short = (d: Dataset) => stateSpans(d)?.map((s) => [s.unit, s.id, s.from, s.to, s.effect]) ?? null;

afterEach(() => setColumnAsk(null));

describe('influences read from state columns', () => {
  it('is registered beside the rows a converter writes', () => {
    expect(influenceSources().map(([n]) => n)).toContain('states');
  });

  it('Ready or Not: a stun ends when the row says so, though its kind stays; dead ends all', () => {
    const p = { who: 'A', event: 'position', stance: 'stand', aiming: 0, leaning: -1, stunned: -1, stunType: '', healthStatus: '', reloading: -1 };
    const d = table('Ready or Not', [
      { ...p, t: 0 },
      { ...p, t: 1, stance: 'crouch', aiming: 1 },
      { ...p, t: 2, stance: '', aiming: -1, stunned: 1, stunType: 'ST_Flash', healthStatus: 'HS_Injured' },
      { ...p, t: 3, stance: 'crouch', aiming: 0, stunned: 0, stunType: 'ST_Flash', healthStatus: 'HS_Injured' },
      { ...p, t: 4, stance: 'crouch', stunned: 0, stunType: 'ST_Flash', healthStatus: 'HS_Dead' },
      { ...p, t: 5, stance: 'crouch', stunned: 0, stunType: 'ST_Flash', healthStatus: 'HS_Dead' },
    ]);
    expect(short(d)).toEqual([
      ['A', 'ads', 1, 3, 0],
      ['A', 'crouched', 1, 4, 0],
      ['A', 'flashed', 2, 3, -1],
      ['A', 'wounded', 2, 4, 0],
    ]);
    expect(stateSpans(d)!.every((s) => s.source === 'recorded' && s.sizeSource === '' && !s.changes.length)).toBe(true);
  });

  it('Ready or Not: one without health is out, though the word stays "injured"', () => {
    const p = { who: 'A', event: 'position', stance: 'crouch', healthStatus: 'HS_Injured', health: 20 };
    const d = table('Ready or Not', [{ ...p, t: 0 }, { ...p, t: 1 }, { ...p, t: 2, health: 0 }, { ...p, t: 9, health: 0 }]);
    expect(short(d)).toEqual([
      ['A', 'crouched', 0, 2, 0],
      ['A', 'wounded', 0, 2, 0],
    ]);
  });

  it('Ready or Not: each stun kind has its own id, one of no known kind is "stunned"', () => {
    const kinds = ['ST_Flash', 'ST_Gas', 'ST_Taser', 'ST_Pepper', 'ST_Other', ''];
    const d = table('Ready or Not', kinds.map((stunType, i) => ({ t: 0, who: `p${i}`, event: 'position', stunned: 1, stunType })));
    expect(stateSpans(d)!.map((s) => s.id)).toEqual(['flashed', 'gassed', 'tased', 'peppered', 'stunned', 'stunned']);
  });

  it('Arma Reforger: the joined words, stamina and suppression in tenths', () => {
    const p = { who: 'A', event: 'position', stance: 'STAND', states: '', unitStates: '', stamina: 1, suppression: 0, bleeding: 0, alive: 1 };
    const d = table('Arma Reforger', [
      { ...p, t: 0 },
      { ...p, t: 1, stance: 'PRONE', states: 'ads+weaponRaised+weaponDeployed', stamina: 0.6 },
      { ...p, t: 2, stance: 'PRONE', states: 'weaponRaised', unitStates: 'wounded+inTurret', suppression: 0.4 },
      { ...p, t: 3 },
      { ...p, t: 4, states: 'sprinting', stamina: 0.9 },
    ]);
    expect(short(d)).toEqual([
      ['A', 'ads', 1, 2, 0],
      ['A', 'deployed', 1, 2, 0],
      ['A', 'prone', 1, 3, 0],
      ['A', 'stamina', 1, 2, 0],
      ['A', 'suppressed', 2, 3, 0],
      ['A', 'wounded', 2, 3, 0],
      ['A', 'sprinting', 4, 5, 0],
      ['A', 'stamina', 4, 5, 0],
    ]);
    expect(stateSpans(d)!.filter((s) => s.level !== null).map((s) => [s.id, s.level])).toEqual([['stamina', 0.6], ['suppressed', 0.4], ['stamina', 0.9]]);
  });

  it('a stamina trembling round a border is one span, a falling one a span a tenth', () => {
    const rows = (v: number[]) => table('Arma Reforger', v.map((stamina, t) => ({ t, who: 'A', event: 'position', stamina })));
    const got = (v: number[]) => stateSpans(rows(v))!.map((s) => [s.level, s.from, s.to]);
    expect(got([1, 0.94, 0.96, 0.9, 0.86, 0.94, 0.86, 1])).toEqual([[0.9, 3, 7]]);
    expect(got([1, 0.9, 0.8, 0.7, 0, 1])).toEqual([[0.9, 1, 2], [0.8, 2, 3], [0.7, 3, 4], [0, 4, 5]]);
  });

  it('what the converter wrote of an id counts, the column is left alone', () => {
    const d = table('Squad', [
      { t: 0, who: 'A', event: 'position', stance: 'crouch', aiming: 1 },
      { t: 2, who: 'A', event: 'position', stance: 'stand', aiming: 0 },
    ]);
    const written = { ...stateSpans(d)!.find((s) => s.id === 'crouched')!, from: 0.4, effect: 1 as const };
    registerInfluenceSource('side file', () => [written]);
    expect(influencesOf(d).spans.map((s) => [s.id, s.from, s.effect])).toEqual(expect.arrayContaining([['crouched', 0.4, 1], ['ads', 0, 0]]));
    expect(influencesOf(d).spans).toHaveLength(2);
    registerInfluenceSource('side file', () => null);
  });

  it('two matches of one player are kept apart, in rows of any order', () => {
    const rows = [1, 0].flatMap((match) => [
      { t: 0, who: 'A', match, event: 'position', stance: 'stand' },
      { t: 1, who: 'A', match, event: 'position', stance: match ? 'prone' : 'crouch' },
      { t: 2, who: 'A', match, event: 'position', stance: 'stand' },
    ]);
    expect(stateSpans(table('Squad', rows, false))!.map((s) => [s.session, s.id, s.from, s.to]).sort()).toEqual([[0, 'crouched', 1, 2], [1, 'prone', 1, 2]]);
  });

  it('leaves the games alone whose converters write rows, and those it does not know', () => {
    const row = { t: 0, who: 'A', event: 'position', stance: 'crouch', aiming: 1 };
    for (const g of ['Counter-Strike 2', 'cs2', 'War Thunder', 'World of Warships', 'World of Tanks', 'Dota 2', '']) expect(stateSpans(table(g, [row]))).toBeNull();
  });

  it('waits for columns still in the files, and works in slices', () => {
    const d = table('Squad', Array.from({ length: 70_000 }, (_, t) => ({ t, who: 'A', event: 'position', stance: t % 2 ? 'crouch' : 'stand' })));
    sliceBudget.ms = 0;
    try {
      let here = false;
      setColumnAsk(() => !here);
      for (let i = 0; i < 50; i++) {
        sliceFrame();
        expect(stateSpans(d)).toBeUndefined();
      }
      here = true;
      let frames = 0;
      while (stateSpans(d) === undefined && frames < 1000) sliceFrame(), frames++;
      expect(frames).toBeGreaterThan(2);
    } finally {
      sliceBudget.ms = Infinity;
    }
    expect(stateSpans(d)).toHaveLength(35_000);
  });
});

describe('high G', () => {
  const series = (g: number[], source = 'derived') =>
    ({ rows: Uint32Array.from(g, (_, i) => i), time: Float64Array.from(g, (_, i) => i / 2), values: { g: Float64Array.from(g) }, source: { g: source } }) as unknown as FlightSeries;

  it('one span a turn with the most it pulled; a single sample is no turn', () => {
    expect(highGOf(series([1, 9, 1, 1, 1, HIGH_G, 6.5, 3.9, 5, 1, 1, NaN, 2]))).toEqual([{ row: 5, from: 2.5, to: 4, level: 6.5, source: 'worked' }]);
    expect(highGOf(series([5, 5], 'data'))[0].source).toBe('recorded');
    expect(highGOf({ ...series([]), values: {} })).toEqual([]);
  });

  it('is worked out once a track: labels ask every frame', () => {
    // 200 m/s round a circle of 500 m: about 8 g.
    const n = 400;
    const a = (i: number) => (i * 0.1 * 200) / 500;
    const d = {
      ...table('DCS', Array.from({ length: n }, (_, i) => ({ t: i / 10, who: 'A', event: 'position' }))),
      px: Float32Array.from({ length: n }, (_, i) => 500 * Math.cos(a(i))),
      py: new Float32Array(n).fill(2000),
      pz: Float32Array.from({ length: n }, (_, i) => 500 * Math.sin(a(i))),
      sessionLabels: ['1'],
    } as Dataset;
    flightSeries(d, 0, 0);
    const spans = highGSpans(d, 0, 0);
    expect(spans).toHaveLength(1);
    expect(spans![0].level).toBeGreaterThan(7);
    expect(spans![0].level).toBeLessThan(10);
    expect(highGSpans(d, 0, 0)).toBe(spans);
  });
});
