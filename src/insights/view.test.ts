import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { synthMatches } from './standout.synth';
import { insightView, sideNames, teamsView, type InsightView } from './view';

const names = (name: string, of: string[]): AttributeColumn => {
  const categories = [...new Set(of)];
  return { name, kind: 'category', data: Uint32Array.from(of, (v) => categories.indexOf(v)), min: 0, max: categories.length - 1, categories };
};
const numbers = (name: string, of: number[]): AttributeColumn => ({ name, kind: 'number', data: Float32Array.from(of), min: Math.min(...of), max: Math.max(...of) });
function end<T>(g: Generator<void, T, void>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}
const view = (d: Dataset, free = true): InsightView => end(insightView(d, free));

/** Four matches of two rounds as VALORANT's tables have them: sessions are lives, teams are names. */
function shooter(more: (rows: number[]) => AttributeColumn[] = () => []): Dataset {
  const d = synthMatches({ matches: 4, seed: 3 });
  const rows = Array.from({ length: d.count }, (_, r) => r);
  const m = (r: number) => d.sessionId![r];
  const round = (r: number) => (d.time![r] - (d.sessionStart?.[m(r)] ?? 0) < 300 ? 1 : 2);
  const club = (r: number) => `club ${m(r)}${d.teamId![r]}`;
  const clubs = names('team', rows.map(club));
  return {
    ...d,
    sessionId: Uint32Array.from(rows, (r) => r % 50),
    sessionLabels: Array.from({ length: 50 }, (_, i) => String(i)),
    roleColumns: { session: 'life' } as Dataset['roleColumns'],
    teamId: Uint16Array.from(clubs.data),
    teamLabels: clubs.categories!,
    attrs: [
      ...d.attrs,
      names(
        'match',
        rows.map((r) => `m${m(r)}`),
      ),
      numbers('round', rows.map(round)),
      names(
        'side',
        rows.map((r) => ((d.teamId![r] + round(r)) % 2 ? 'attacking' : 'defending')),
      ),
      ...more(rows),
    ],
  };
}

describe('the data as the findings need it', () => {
  it('has the rounds of each match for sessions, and attack and defence for sides', () => {
    const d = shooter();
    const v = view(d);
    expect([v.unit, v.sideColumn, v.manyMaps]).toEqual(['round', 'side', false]);
    expect(v.ds.sessionLabels).toHaveLength(8);
    const match = d.attrs.find((a) => a.name === 'match')!;
    for (let r = 0; r < d.count; r += 97) expect(v.ds.sessionLabels[v.ds.sessionId![r]].split(' #')[0]).toBe(match.categories![match.data[r]]);
    expect([...v.ds.teamLabels].sort()).toEqual(['attacking', 'defending']);
    // The data itself stays as it was loaded.
    expect(d.teamLabels).toHaveLength(8);
  });

  it('is left alone where the user picked a match or a team', () => {
    const d = shooter();
    expect(view(d, false).ds).toBe(d);
  });

  it('tells several maps from one', () => {
    const maps = (rows: number[], share: number) => [
      names(
        'map',
        rows.map((r) => (r % 100 < share ? 'coast' : 'ridge')),
      ),
    ];
    expect(view(shooter((rows) => maps(rows, 50))).manyMaps).toBe(true);
    expect(view(shooter((rows) => maps(rows, 97))).manyMaps).toBe(false);
  });

  it("tells one match's story by the teams' names where the colour is the side of the round", () => {
    const d = synthMatches({ matches: 1, seed: 3 });
    const sided: Dataset = {
      ...d,
      teamLabels: ['T', 'CT'],
      attrs: [
        ...d.attrs,
        names(
          'team',
          Array.from(d.teamId!, (t) => (t ? 'Foxes' : 'Owls')),
        ),
      ],
    };
    expect(end(teamsView(sided)).teamLabels.slice().sort()).toEqual(['Foxes', 'Owls']);
    expect(end(teamsView(d))).toBe(d);
  });
  it('takes one match named by its column as one, though its sessions are lives', () => {
    const d = shooter((rows) => [names('match', rows.map(() => 'one'))]);
    const v = view({ ...d, attrs: d.attrs.filter((a) => !(a.name === 'match' && a.categories!.length > 1) && a.name !== 'round') });
    expect(v.ds.sessionLabels).toEqual(['one']);
  });
  it('has attack and defence for sides where the teams are bare numbers, and calls numbered sides by their names', () => {
    const d = shooter();
    const numbered = { ...d, teamId: Uint16Array.from({ length: d.count }, (_, r) => r % 2), teamLabels: ['0', '1'] };
    expect(view(numbered).ds.teamLabels.filter(Boolean).sort()).toEqual(['attacking', 'defending']);
    const marked = { ...numbered, attrs: [names('team_name', Array.from({ length: d.count }, (_, r) => (r % 2 ? 'TT_GUARD' : r % 4 ? 'TT_ROOK_RED' : 'TT_ROOK_BLUE')))] };
    expect([...end(sideNames(marked))]).toEqual([['0', 'ROOK'], ['1', 'Guard']]);
    expect(end(sideNames(d)).size).toBe(0);
  });
});
