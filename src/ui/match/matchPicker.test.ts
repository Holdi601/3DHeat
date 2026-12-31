import { describe, expect, it } from 'vitest';
import en from '../../i18n/locales/en/match.json';
import de from '../../i18n/locales/de/match.json';
import type { Dataset } from '../../state/types';
import { showTeamsOf } from '../../data/sessionTeams';
import { unitsOf } from '../replay/units';
import { areRounds, killPlace, vehiclesShown, withoutCount } from './MatchPicker';
import enData from '../../i18n/locales/en/data.json';
import deData from '../../i18n/locales/de/data.json';

describe('the list of matches in the replay', () => {
  it('calls the rounds of one match rounds', () => {
    expect(areRounds(['Round 01', 'Round 02', 'Round 06'])).toBe(true);
    expect(areRounds(['m1 #01', 'm1 #02'])).toBe(true);
    expect(areRounds(['Berlin · Domination', 'Round 02'])).toBe(false);
    expect(areRounds(['Round 01'])).toBe(false);
    expect((en as Record<string, string>)['match.picker.titleRounds']).toBe('Rounds in the replay');
    expect((de as Record<string, string>)['match.picker.titleRounds']).toBe('Runden im Replay');
  });

  it('counts moments, the word of the rest of the program, not rows', () => {
    expect((de as Record<string, string>)['match.picker.rows']).toContain('Momente');
    expect((en as Record<string, string>)['match.picker.rows']).toContain('moments');
    // The data's name says how much it holds (data/msg.ts): in moments too, so a match is not "3,850 rows" in the list.
    expect((enData as Record<string, string>)['data.builder.rows']).toContain('moments');
    expect((deData as Record<string, string>)['data.builder.rows']).toContain('Momente');
  });
});

describe('a match named by its data', () => {
  it('says its count once: the name leaves out what the line under it says', () => {
    expect(withoutCount('heroes.parquet · 3,850 moments', 3850)).toBe('heroes.parquet');
    expect(withoutCount('Round 01', 1053)).toBe('Round 01');
  });
});

describe('a summary beside several matches loaded together', () => {
  /** Ada in two battles at once on the clock: a tank in the first, an aircraft in the second; she dies at 10 s in both. */
  function battles(): Dataset {
    const rows = [0, 1].flatMap((m) => [0, 5, 10].map((t) => ({ m, t, x: 100 * (m + 1) + t }))).sort((a, b) => a.t - b.t || b.m - a.m);
    const n = rows.length;
    const cat = (name: string, categories: string[], data: number[]) => ({ name, kind: 'category', categories, data: Uint32Array.from(data), min: 0, max: categories.length - 1 });
    return {
      id: 'two',
      name: 'two',
      count: n,
      px: Float32Array.from(rows, (r) => r.x),
      py: new Float32Array(n),
      pz: new Float32Array(n),
      time: Float32Array.from(rows, (r) => r.t),
      personId: Uint32Array.from(rows, (r) => r.m),
      personLabels: ['Ada #1', 'Ada #2'],
      personShared: null,
      personTeam: Uint16Array.of(0, 0),
      personSlot: Uint16Array.of(0, 1),
      teamSizes: Uint32Array.of(2),
      teamId: new Uint16Array(n),
      teamLabels: ['red'],
      sessionId: Uint32Array.from(rows, (r) => r.m),
      sessionLabels: ['first', 'second'],
      lifetime: null,
      yaw: null,
      pitch: null,
      bounds: { minX: 100, minY: 0, minZ: 0, maxX: 210, maxY: 1, maxZ: 1 },
      timeRange: [0, 10],
      attrs: [
        cat('player', ['Ada'], rows.map(() => 0)),
        cat('VehicleName', ['Tank', 'Aircraft'], rows.map((r) => r.m)),
        cat('event', ['', 'death'], rows.map((r) => (r.t === 10 ? 1 : 0))),
      ],
      warnings: [],
    } as unknown as Dataset;
  }

  it('goes to the kill of its own match', () => {
    const d = battles();
    expect([0, 1].map((m) => killPlace(d, 10, 'Ada', m)?.x)).toEqual([110, 210]);
  });

  it('names the vehicles of the match on show', () => {
    const d = battles();
    const u = unitsOf(d).units[0];
    expect(unitsOf(d).units.length).toBe(1);
    expect(vehiclesShown(u).sort()).toEqual(['Aircraft', 'Tank']);
    showTeamsOf(d, 0);
    expect(vehiclesShown(u)).toEqual(['Tank']);
    showTeamsOf(d, 1);
    expect(vehiclesShown(u)).toEqual(['Aircraft']);
    showTeamsOf(d, -1);
  });
});
