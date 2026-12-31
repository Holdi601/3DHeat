import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../../state/types';
import { deathsOf } from '../../data/deaths';
import { datasetOf, type Row as MatchRow } from '../../nearmiss/fixture';
import { unitsOf, type Unit } from '../replay/units';
import { influenceUnit, unitInfluencesNow } from './influenceUnit';
import type { InfluenceSet } from '../../influence/store';

type Row = { t: number; who: number; round: number } & Record<string, string | number>;

/** A made-up match without the `Visible` and `Disabled` flags of a flight recording: a column of text is a category. */
function table(game: string, persons: string[], rows: Row[]): Dataset {
  rows.sort((a, b) => a.t - b.t);
  const n = rows.length;
  const names = Object.keys(rows[0]).filter((k) => !['t', 'who', 'round'].includes(k));
  const attrs = names.map((name) => {
    const text = typeof rows[0][name] === 'string';
    const categories = text ? [...new Set(rows.map((r) => String(r[name])))] : undefined;
    const data = text ? Uint32Array.from(rows, (r) => categories!.indexOf(String(r[name]))) : Float32Array.from(rows, (r) => Number(r[name]));
    return { name, kind: text ? 'category' : 'number', categories, data, min: 0, max: 1 } as unknown as AttributeColumn;
  });
  return {
    count: n,
    px: new Float32Array(n),
    py: new Float32Array(n),
    pz: new Float32Array(n),
    time: Float64Array.from(rows, (r) => r.t),
    personId: Uint32Array.from(rows, (r) => r.who),
    personLabels: persons,
    personTeam: new Int32Array(persons.length).fill(-1),
    teamLabels: [],
    sessionId: Uint32Array.from(rows, (r) => r.round),
    sessionLabels: ['1', '2'],
    timeSorted: true,
    axes: { game },
    attrs,
  } as unknown as Dataset;
}

const unit = (d: Dataset, name: string) => unitsOf(d).units.find((u) => u.name === name)!;
const seconds = Array.from({ length: 11 }, (_, t) => t);

describe('who the unit card asks the influences of', () => {
  it('Counter-Strike: the player in the round of the playhead, nobody while dead', () => {
    const rows = [0, 1].flatMap((who) =>
      seconds.map((t): Row => ({ t, who, round: t < 5 ? 0 : 1, event: 'position', health: who === 1 && t >= 7 ? 0 : 100, scoped: 0, ducking: 1 })),
    );
    const d = table('Counter-Strike 2', ['A', 'B'], rows);
    expect(influenceUnit(d, unit(d, 'A'), 2)).toEqual({ dataset: d, person: 0, session: 0 });
    expect(influenceUnit(d, unit(d, 'A'), 8)).toEqual({ dataset: d, person: 0, session: 1 });
    expect(influenceUnit(d, unit(d, 'B'), 6.5)).toEqual({ dataset: d, person: 1, session: 1 });
    expect(influenceUnit(d, unit(d, 'B'), 9).person).toBe(-1);
    expect(influenceUnit(d, null, 9).person).toBe(-1);
  });

  it('World of Warships: the ship from its first row on, nobody once it is sunk', () => {
    const rows = [0, 1].flatMap((who) =>
      seconds.filter((t) => t >= 3 * who).map((t): Row => ({ t, who, round: 0, event: who === 1 && t === 8 ? 'death' : 'position', vehicle: 'Ship', yaw: 10 })),
    );
    const d = table('World of Warships', ['A', 'B'], rows);
    expect(influenceUnit(d, unit(d, 'A'), 9)).toEqual({ dataset: d, person: 0, session: 0 });
    expect(influenceUnit(d, unit(d, 'B'), 1).person).toBe(-1);
    expect(influenceUnit(d, unit(d, 'B'), 4)).toEqual({ dataset: d, person: 1, session: 0 });
    expect(influenceUnit(d, unit(d, 'B'), 9.5).person).toBe(-1);
  });

  it('of the match shown: dead in one match, alive in the other', () => {
    const at = (time: number, matchId: string, event = 'position'): MatchRow => ({ time, who: 'P', event, matchId, alive: event === 'death' ? 0 : 1 });
    const d = datasetOf([at(0, 'm1'), at(0.5, 'm2'), at(3, 'm1'), at(3.5, 'm2'), at(4, 'm1', 'death'), at(6, 'm2'), at(8, 'm2')]);
    d.sessionId = new Uint32Array([0, 1, 0, 1, 0, 1, 1]);
    d.sessionLabels = ['m1', 'm2'];
    deathsOf(d);
    const p = { persons: [0], spans: [[0, 8]] } as unknown as Unit;
    expect(influenceUnit(d, p, 5, 1)).toMatchObject({ person: 0, session: 1 });
    expect(influenceUnit(d, p, 3.2, 0)).toMatchObject({ person: 0, session: 0 });
    expect(influenceUnit(d, p, 5, 0).person).toBe(-1);
  });

  it('reads a changing strength from the match shown, not from the row another match has a moment later', () => {
    const at = (time: number, matchId: string, stamina: number): MatchRow => ({ time, who: 'P', event: 'position', matchId, stamina });
    const d = datasetOf([at(0, 'm1', 0.9), at(0.5, 'm2', 0.2), at(3, 'm1', 0.8), at(3.5, 'm2', 0.1)]);
    d.sessionId = new Uint32Array([0, 1, 0, 1]);
    d.sessionLabels = ['m1', 'm2'];
    const span = (session: number) => ({ row: session, session, person: 0, id: 'stamina', name: 'Stamina', from: 0, to: null, level: null, levelColumn: 'stamina', changes: [] });
    const set = { spans: [span(0), span(1)], byPerson: new Map([[0, [span(0), span(1)]]]) } as unknown as InfluenceSet;
    expect(unitInfluencesNow(d, set, 0, 0, 4).map((s) => s.level)).toEqual([expect.closeTo(0.8, 5)]);
    expect(unitInfluencesNow(d, set, 0, 1, 4).map((s) => s.level)).toEqual([expect.closeTo(0.1, 5)]);
  });
});
