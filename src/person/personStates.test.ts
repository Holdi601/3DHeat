import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset, FilterSpec } from '../state/types';
import { holdOf, personStateColumns, sideOfWord, stateAt, stateFiltersHide, stateOfWord, statesOffered, withStateFilters } from './personStates';

const cat = (name: string, categories: string[], data: number[]): AttributeColumn => ({
  name,
  kind: 'category',
  categories,
  data: Uint32Array.from(data),
  min: 0,
  max: categories.length - 1,
});
const flag = (name: string, data: number[]): AttributeColumn => ({
  name,
  kind: 'number',
  data: Float32Array.from(data),
  min: Math.min(...data),
  max: Math.max(...data),
});
const ds = (attrs: AttributeColumn[]) => ({ attrs }) as unknown as Dataset;

// Four rows: a player aiming, an AI officer at low ready, a suspect with hands up then cuffed, a civilian cowering.
const recording = () =>
  ds([
    cat('weaponState', ['', 'ready', 'ads', 'high_ready', 'low_ready', 'holstered'], [2, 4, 5, 0]),
    flag('surrendered', [0, 0, 1, -1]),
    flag('arrested', [0, 0, 1, 0]),
    flag('reported', [0, 0, 0, 0]),
    cat('behaviour', ['', 'normal', 'cowering', 'cuffed'], [1, 1, 3, 2]),
    cat('healthStatus', ['', 'HS_Injured', 'HS_Dead'], [0, 0, 0, 2]),
    cat('kind', ['officer', 'suspect', 'civilian', 'object'], [0, 0, 1, 2]),
    flag('ai', [0, 1, 1, 1]),
  ]);

describe('people states, the same for every game', () => {
  it('reads weapon holds, states and sides from their words', () => {
    expect(['ads', 'High_Ready', 'low ready', 'ready', 'holstered', 'x'].map(holdOf)).toEqual(['ads', 'high', 'low', 'hip', 'holstered', null]);
    expect(['HS_Dead', 'cowering', 'cuffed', 'normal'].map(stateOfWord)).toEqual(['dead', 'cowering', 'cuffed', null]);
    expect(['officer', 'Suspect', 'civilian', 'object'].map(sideOfWord)).toEqual(['team', 'suspect', 'civilian', null]);
  });

  it('says per row how the weapon is held, what became of them and whose side', () => {
    const c = personStateColumns(recording());
    expect(stateAt(c, 0)).toEqual({ hold: 'ads', states: [], side: 'player' });
    expect(stateAt(c, 1)).toEqual({ hold: 'low', states: [], side: 'aiTeam' });
    expect(stateAt(c, 2)).toEqual({
      hold: 'holstered',
      states: ['surrendered', 'cuffed'],
      side: 'suspect',
    });
    // Not known (-1) is not a yes.
    expect(stateAt(c, 3)).toEqual({
      hold: null,
      states: ['cowering', 'dead'],
      side: 'civilian',
    });
  });

  it('offers only what the recording has', () => {
    const o = statesOffered(personStateColumns(recording()));
    expect(o.holds).toEqual(['ads', 'high', 'low', 'hip', 'holstered']);
    expect(o.states).toEqual(['surrendered', 'cuffed', 'reported', 'cowering', 'dead']);
    expect(o.sides).toEqual(['player', 'aiTeam', 'suspect', 'civilian']);
    expect(personStateColumns(ds([flag('speed', [1])]))).toBeNull();
    // Without a flag of who the game runs there is no AI team mate to tell apart.
    expect(statesOffered(personStateColumns(ds([cat('kind', ['officer'], [0])]))).sides).toEqual(['player']);
  });

  it('switches off as filters on their columns, keeps other filters, and reads back what is off', () => {
    const d = recording();
    const c = personStateColumns(d)!;
    const other: FilterSpec = {
      kind: 'range',
      column: 'speed',
      min: 0,
      max: 5,
    };
    const hide = {
      holds: ['holstered'] as const,
      states: ['cuffed', 'dead'] as const,
      sides: ['civilian'] as const,
    };
    const f = withStateFilters([other], c, hide);
    expect(f[0]).toBe(other);
    expect(f).toContainEqual({
      kind: 'categories',
      column: 'weaponState',
      allowed: [0, 1, 2, 3, 4],
    });
    expect(f).toContainEqual({
      kind: 'range',
      column: 'arrested',
      min: 0,
      max: 0,
    });
    expect(f).toContainEqual({
      kind: 'categories',
      column: 'behaviour',
      allowed: [0, 1, 2],
    });
    expect(f).toContainEqual({
      kind: 'categories',
      column: 'healthStatus',
      allowed: [0, 1],
    });
    expect(f).toContainEqual({
      kind: 'categories',
      column: 'kind',
      allowed: [0, 1, 3],
    });
    expect(stateFiltersHide(f, c)).toEqual({
      holds: ['holstered'],
      states: ['cuffed', 'dead'],
      sides: ['civilian'],
    });
    // All on again: only the other filter is left.
    expect(withStateFilters(f, c, { holds: [], states: [], sides: [] })).toEqual([other]);
  });

  it('leaves suspects and civilians in when the team goes, and never takes them out with the AI team mates', () => {
    // As Ready or Not writes it: suspects and civilians are run by the game too.
    const d = recording();
    const c = personStateColumns(d)!;
    const drawn = (f: FilterSpec[]) => [0, 1, 2, 3].filter((r) => f.every((x) => {
      const v = 'column' in x ? d.attrs.find((a) => a.name === x.column)!.data[r] : 0;
      return x.kind === 'categories' ? x.allowed.includes(v) : x.kind !== 'range' || (v >= x.min && v <= x.max);
    }));
    for (const sides of [['aiTeam'], ['player'], ['player', 'aiTeam']] as const) {
      const f = withStateFilters([], c, { holds: [], states: [], sides });
      expect(drawn(f)).toEqual([2, 3]);
      expect(stateFiltersHide(f, c).sides).toEqual(['player', 'aiTeam']);
    }
  });

  it('tells players from AI team mates by who runs the row', () => {
    const d = recording();
    // Only team mates carry the flag here.
    d.attrs.find((a) => a.name === 'ai')!.data.set([0, 1, 0, 0]);
    const c = personStateColumns(d)!;
    const noAi = withStateFilters([], c, {
      holds: [],
      states: [],
      sides: ['aiTeam'],
    });
    expect(noAi).toEqual([{ kind: 'range', column: 'ai', min: 0, max: 0 }]);
    expect(stateFiltersHide(noAi, c).sides).toEqual(['aiTeam']);
    const both = withStateFilters([], c, {
      holds: [],
      states: [],
      sides: ['player', 'aiTeam'],
    });
    expect(both).toEqual([{ kind: 'categories', column: 'kind', allowed: [1, 2, 3] }]);
    expect(stateFiltersHide(both, c).sides).toEqual(['player', 'aiTeam']);
  });
});
