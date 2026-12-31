import { describe, expect, it } from 'vitest';
import { CANON } from '../data/canonical';
import type { Dataset } from '../state/types';
import { ideasOf } from './ideas';

interface Row {
  e: string;
  team?: string;
  [column: string]: string | undefined;
}
/** Rows as the ideas read them: the canonical event, the file's own, and named columns. */
function data(rows: Row[], canon: Record<string, string> = {}): Dataset {
  const cat = (name: string, get: (r: Row) => string) => {
    const categories = ['', ...new Set(rows.map(get).filter(Boolean))];
    return { name, kind: 'category', data: Uint32Array.from(rows, (r) => categories.indexOf(get(r))), min: 0, max: 1, categories };
  };
  const teams = cat('team', (r) => r.team ?? '');
  const own = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => k !== 'e' && k !== 'team');
  return {
    count: rows.length,
    teamId: Uint16Array.from(teams.data),
    teamLabels: teams.categories,
    attrs: [cat(CANON.event, (r) => canon[r.e] ?? r.e), cat('event', (r) => r.e), ...own.map((c) => cat(c, (r) => r[c] ?? ''))],
  } as unknown as Dataset;
}
const many = (n: number, f: (i: number) => Row): Row[] => Array.from({ length: n }, (_, i) => f(i));
const side = (i: number) => (i % 2 ? 'Oak' : 'Elm');
const keys = (d: Dataset) => ideasOf(d).map((i) => i.key + (i.column ? ` ${i.column}` : ''));

describe('the questions to begin with', () => {
  it('fit the kind of data, three of each', () => {
    const shooter = data(many(40, (i) => ({ e: i % 2 ? 'kill' : 'position', team: side(i >> 1), weapon: i % 3 ? 'axe' : 'bow' })));
    expect(keys(shooter)).toEqual(['by weapon', 'where', 'sides']);
    const heroes = data([...many(40, (i) => ({ e: 'kill', team: side(i), hero: ['Elk', 'Fox', 'Owl'][i % 3], weapon: 'claw' })), ...many(6, (i) => ({ e: 'tower_kill', team: side(i) }))], {
      tower_kill: 'other',
    });
    expect(keys(heroes)).toEqual(['objectives', 'by hero', 'where']);
    const flight = data([
      ...many(40, (i) => ({ e: i % 3 ? 'miss' : 'hit', team: side(i), Weapon: i % 2 ? 'dart' : 'lance', ...(i % 3 ? {} : { WeaponType: 'missile' }) })),
      ...many(8, (i) => ({ e: 'kill', team: side(i), Weapon: i % 2 ? 'dart' : 'lance' })),
    ]);
    expect(keys(flight)).toEqual(['hits', 'by Weapon', 'where']);
    const mission = data([...many(60, (i) => ({ e: 'position', team: side(i) })), ...many(6, () => ({ e: 'arrested', team: 'Elm' })), ...many(6, () => ({ e: 'death', team: 'Elm' }))], {
      arrested: 'other',
    });
    expect(keys(mission)).toEqual(['arrests', 'where', 'sides']);
  });
  it('never ask for what is not there', () => {
    expect(keys(data(many(40, () => ({ e: 'position', weapon: 'axe' }))))).toEqual(['rows', 'standouts']);
    // The side is known of a few rows only; one weapon is no question; a planted bomb is one side's job.
    const thin = data([
      ...many(400, (i) => ({ e: 'position', team: i < 4 ? side(i) : '-1' })),
      ...many(10, () => ({ e: 'kill', team: '-1', weapon: 'axe' })),
      ...many(9, () => ({ e: 'plant', team: '-1' })),
    ]);
    expect(keys(thin)).toEqual(['where', 'standouts']);
  });
});
