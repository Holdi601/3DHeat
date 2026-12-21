import { beforeAll, describe, expect, it, vi } from 'vitest';
import { outcomeKind } from '../../data/outcome';
import { addRoundNumbers } from '../../match/roundNumbers';
import { synthRounds } from '../../match/roundsSynth';
import { pickedMatches, matchesOf } from '../../match/matches';
import type { Engine } from '../../render/engine';
import { activeFilterFlags, buildActiveFilters, filterColumnData, rowPasses } from '../../render/filterTables';
import { appSlices } from '../../session/viewSlices';
import { applyView, captureView } from '../../state/savedViews';
import { useStore } from '../../state/store';
import type { Dataset, FilterSpec } from '../../state/types';
import { columnLabel, listed } from './FilterPanel';

const rounds = (n: number) => Array.from({ length: n }, () => ({ won: 0 as const }));
const MATCHES = [{ name: 'one', rounds: rounds(5) }, { name: 'two', rounds: rounds(4) }];
const only = (min: number, max = min): FilterSpec => ({ kind: 'range', column: 'round', min, max });

/** A CS2 table as it is loaded: the rounds are sessions, and no column holds their number. */
function cs2(): Dataset {
  const d = synthRounds('cs2', MATCHES);
  d.attrs = d.attrs.filter((a) => a.name !== 'round');
  addRoundNumbers(d);
  return d;
}
const siege = (): Dataset => synthRounds('siege', MATCHES);

/** The rows the filters let through, as "match/round". */
function shown(d: Dataset, filters: FilterSpec[]): string[] {
  const active = buildActiveFilters(d, filters);
  const data = active.map((f) => filterColumnData(d, f.column)!);
  const match = d.attrs.find((a) => a.name === 'match')!;
  const round = d.attrs.find((a) => a.name === 'round')!;
  const out = new Set<string>();
  for (let r = 0; r < d.count; r++) if (rowPasses(active, data, r)) out.add(`${match.categories![match.data[r]]}/${round.data[r]}`);
  return [...out].sort();
}

beforeAll(() => {
  vi.stubGlobal('window', globalThis);
});

describe('"Round" is a filter like any other', () => {
  it('CS2: rounds stored as sessions give the number', () => {
    const d = cs2();
    const a = d.attrs.find((x) => x.name === 'round')!;
    expect([a.kind, a.min, a.max]).toEqual(['number', 1, 5]);
    // Once: a second run adds nothing.
    addRoundNumbers(d);
    expect(d.attrs.filter((x) => x.name === 'round')).toHaveLength(1);
  });

  it('data whose sessions are not rounds gets none', () => {
    const d = synthRounds('siege', [{ name: 'one', rounds: rounds(1) }]);
    d.attrs = d.attrs.filter((a) => a.name !== 'round');
    addRoundNumbers(d);
    expect(d.attrs.some((a) => a.name === 'round')).toBe(false);
  });

  it('is called Round, and stands with the outcome columns before the table’s other ones', () => {
    for (const name of ['round', 'Round', 'roundNumber']) expect(columnLabel(name)).toBe('Round');
    for (const d of [cs2(), siege()]) {
      const names = listed(d.attrs).map((a) => a.name);
      expect(names).toContain('round');
      const others = listed(d.attrs).filter((a) => !outcomeKind(a) && a.name !== 'round' && a.name !== 'event');
      expect(names.indexOf('round')).toBeLessThan(names.indexOf(others[0].name));
    }
  });

  it('with several matches, round 3 is round 3 of every match', () => {
    for (const d of [cs2(), siege()]) {
      expect(shown(d, [only(3)])).toEqual(['one/3', 'two/3']);
      expect(shown(d, [only(4, 5)])).toEqual(['one/4', 'one/5', 'two/4']);
    }
  });

  it('goes together with the match filter and the others', () => {
    const d = cs2();
    const set = matchesOf(d);
    const match: FilterSpec = { kind: 'categories', column: set.column!, allowed: [1] };
    expect(pickedMatches(set, [match, only(3)], -1)).toEqual([1]);
    expect(shown(d, [match, only(3)])).toEqual(['two/3']);
    expect(shown(d, [match, only(5)])).toEqual([]);
  });

  it('counts as a filter when it holds rows back, and not over all rounds', () => {
    const d = siege();
    expect(activeFilterFlags(d, [only(3)])).toEqual([true]);
    expect(activeFilterFlags(d, [only(1, 5)])).toEqual([false]);
  });

  it('is kept in a saved view and put back', () => {
    const d = cs2();
    useStore.setState({ dataset: d, filters: [only(3)] });
    const pose = { position: { x: 1, y: 2, z: 3 }, forward: { x: 0, y: 0, z: -1 } };
    const engine = { cameraPose: () => pose, setCameraPose: () => undefined, camera: { orthoHeight: 100 }, live: { playhead: 0 }, invalidate: () => undefined } as unknown as Engine;
    const v = captureView(engine);
    useStore.getState().setFilters([]);
    expect(applyView(engine, v)).toEqual([]);
    expect(useStore.getState().filters).toEqual([only(3)]);
  });

  it('travels in a session', () => {
    useStore.setState({ dataset: siege(), filters: [only(2)] });
    const slice = appSlices(() => null).find((s) => s.key === 'filters')!;
    const sent: unknown = JSON.parse(JSON.stringify(slice.capture()));
    useStore.getState().setFilters([]);
    slice.apply(sent as never);
    expect(useStore.getState().filters).toEqual([only(2)]);
  });
});
