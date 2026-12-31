import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../../state/types';
import { unitsOf } from '../replay/units';
import { influenceUnit } from './influenceUnit';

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
});
