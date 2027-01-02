import { describe, expect, it, vi } from 'vitest';
import type { AttributeColumn, Dataset, FilterSpec } from '../../state/types';
import { roundPicks, roundsLetThrough, roundsWords, toggleRound } from './FilterPanel';
import { listTests } from '../replay/listTests';
import { roundsLeft } from '../../match/roundsWanted';
import { packFilterTable } from '../../render/filterTables';
import { buildActiveFilters, buildSplitTable, filterIds, filterIsActive, rowPasses } from '../../render/filterTables';
import { filterToSaved } from '../../state/savedViews';
import { toFilterSpec } from '../../insights/apply';
import { chipWords } from '../docks/filterChips';
import { useStore } from '../../state/store';
import { drawnFilters, useLit } from '../../state/litStore';
import { applyMarkFilter } from '../signs/markFilter';
import { viewerHost } from '../../commands/host';

vi.mock('../shell/kit', async (orig) => ({ ...(await orig<typeof import('../shell/kit')>()), toast: () => undefined }));

const round: AttributeColumn = { name: 'round', kind: 'number', data: Float32Array.from([1, 2, 3, 4, 5, 6, 7, 8]), min: 1, max: 8 };
const d = { attrs: [round], teamLabels: [], personLabels: [], count: 8 } as unknown as Dataset;

describe('single rounds: 3 and 7 together, not only from-to (DESIGN.md no. 36)', () => {
  it('offers every round of a round column one by one, and no other column', () => {
    expect(roundPicks(round)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(roundPicks({ ...round, name: 'speed' })).toBeNull();
    expect(roundPicks({ ...round, min: 0.5 })).toBeNull();
  });

  it('picks and drops rounds by clicks, a span with Shift, and all or none is no filter', () => {
    const v = roundPicks(round)!;
    let f = toggleRound('round', undefined, v, 3);
    expect(f).toEqual({ kind: 'categories', column: 'round', allowed: [3] });
    f = toggleRound('round', f!, v, 7);
    expect(f).toEqual({ kind: 'categories', column: 'round', allowed: [3, 7] });
    expect(roundsLetThrough(f!, v)).toEqual([3, 7]);
    expect(toggleRound('round', f!, v, 5, true)).toEqual({ kind: 'categories', column: 'round', allowed: [3, 5, 6, 7] });
    expect(toggleRound('round', { kind: 'categories', column: 'round', allowed: [3] }, v, 3)).toBeNull();
    // From a from-to: its rounds, then one more.
    expect(toggleRound('round', { kind: 'range', column: 'round', min: 2, max: 3 }, v, 7)).toEqual({ kind: 'categories', column: 'round', allowed: [2, 3, 7] });
  });

  it('is a filter the graphics card takes: the round numbers are the ids of its mask', () => {
    const f: FilterSpec = { kind: 'categories', column: 'round', allowed: [3, 7] };
    expect(filterIds(round)).toBe(9);
    expect(filterIsActive(d, f)).toBe(true);
    expect(filterIsActive(d, { kind: 'categories', column: 'round', allowed: [1, 2, 3, 4, 5, 6, 7, 8] })).toBe(false);
    const active = buildActiveFilters(d, [f]);
    expect(active[0].kind).toBe('categories');
    const passed = [...round.data].map((_, r) => r).filter((r) => rowPasses(active, [round.data], r));
    expect(passed.map((r) => round.data[r])).toEqual([3, 7]);
  });

  it('is one bit a round in the table the shader reads', () => {
    const table = packFilterTable(buildActiveFilters(d, [{ kind: 'categories', column: 'round', allowed: [3, 7] }]));
    expect([...table.slice(4, 8)]).toEqual([2, 0, 9, 8]);
    expect(table[8]).toBe((1 << 3) | (1 << 7));
  });

  it('is said by the panel in numbers, a longer run as from-to', () => {
    expect(roundsWords([7, 3])).toBe('3, 7');
    expect(roundsWords([1, 2, 3, 4, 9, 12, 13])).toBe('1–4, 9, 12, 13');
  });

  it('narrows the event list, single rounds and from-to alike (until 2026-12-31 it showed every round)', () => {
    const rowsOf = (f: FilterSpec) => {
      const tests = listTests(d, [f]);
      return [...round.data].filter((_, r) => tests.every((ok) => ok(r)));
    };
    expect(rowsOf({ kind: 'categories', column: 'round', allowed: [3, 7] })).toEqual([3, 7]);
    expect(rowsOf({ kind: 'range', column: 'round', min: 2, max: 4 })).toEqual([2, 3, 4]);
    expect(rowsOf({ kind: 'range', column: 'round', min: 1, max: 8 })).toHaveLength(8);
    const words = { attrs: [{ name: 'round', kind: 'category', categories: ['Round 1', 'Round 3'], data: Uint8Array.from([0, 1, 1]) }] } as unknown as Dataset;
    const ok = listTests(words, [{ kind: 'categories', column: 'round', allowed: [1] }]);
    expect([0, 1, 2].filter((r) => ok.every((t) => t(r)))).toEqual([1, 2]);
  });

  it('narrows the team debrief to its rounds, by number and not by place in the list', () => {
    const rounds = [2, 3, 5, 7].map((n, id) => ({ id, label: String(n) }));
    const left = (f: FilterSpec[]) => roundsLeft(d, f, rounds) && [...roundsLeft(d, f, rounds)!];
    expect(left([{ kind: 'categories', column: 'round', allowed: [3, 7] }])).toEqual([1, 3]);
    expect(left([{ kind: 'range', column: 'round', min: 1, max: 3 }])).toEqual([0, 1]);
    expect(left([{ kind: 'range', column: 'round', min: 1, max: 8 }])).toBeNull();
    expect(left([{ kind: 'categories', column: 'other', allowed: [3] }])).toBeNull();
    const words = { attrs: [{ name: 'round', kind: 'category', categories: ['Round 5', 'Round 7'] }] } as unknown as Dataset;
    expect([...roundsLeft(words, [{ kind: 'categories', column: 'round', allowed: [1] }], rounds)!]).toEqual([3]);
  });

  it('sets rounds against rounds in the difference: 3 and 7 against 5', () => {
    const s = buildSplitTable(d, { kind: 'categories', column: 'round', positive: [3, 7], negative: [5] });
    expect(s.problem).toBeNull();
    expect(s.sign![3]).toBe(1);
    expect(s.sign![7]).toBe(1);
    expect(s.sign![5]).toBe(-1);
  });

  it('goes into a saved or shared view and comes back, and the chip says the rounds', () => {
    const f: FilterSpec = { kind: 'categories', column: 'round', allowed: [3, 7] };
    const saved = filterToSaved(f, { categories: () => undefined, teams: [], persons: [] });
    expect(saved).toEqual({ by: 'category', column: 'round', values: ['3', '7'] });
    expect(toFilterSpec(d, saved as never)).toEqual(f);
    expect(chipWords(d, f)).toMatch(/3.*7/);
  });
});

describe('Compare takes single rounds too (no. 36)', () => {
  it('a round condition reads as the filter panel\'s buttons', async () => {
    const { condSpec, condWords } = await import('../versus/GroupEditor');
    expect(condSpec({ column: 'round', nums: [3, 7] })).toEqual({ kind: 'categories', column: 'round', allowed: [3, 7] });
    expect(condSpec({ column: 'round', min: 2, max: 4 })).toEqual({ kind: 'range', column: 'round', min: 2, max: 4 });
    expect(condSpec({ column: 'round', min: -Infinity, max: Infinity })).toBeUndefined();
    expect(condWords({ column: 'round', nums: [3, 7] })).toMatch(/3, 7$/);
  });
});

describe('a round asked for while single rounds are picked takes their place', () => {
  const pick: FilterSpec = { kind: 'categories', column: 'round', allowed: [3, 7] };
  const five: FilterSpec = { kind: 'range', column: 'round', min: 5, max: 5 };
  const time = Float32Array.from(round.data);
  const ds = { ...d, time, sessionLabels: [], timeRange: [1, 8], bounds: { minX: 0, maxX: 1, minY: 0, maxY: 1, minZ: 0, maxZ: 1 } } as unknown as Dataset;

  it('by the assistant, which is also told which rounds are shown', () => {
    useStore.setState({ dataset: ds, filters: [pick] });
    const host = viewerHost(() => null);
    expect(host.shown(10)).toMatchObject({ filters: [{ column: 'round', values: [3, 7] }] });
    host.setFilter('round', { min: 5, max: 5 });
    expect(useStore.getState().filters).toEqual([five]);
  });

  it('by a click on a chart, and only pointed at it lights the picked rounds inside it', () => {
    useStore.setState({ dataset: ds, filters: [pick] });
    useLit.setState({ lit: { filter: { kind: 'range', column: 'round', min: 5, max: 8 }, label: '', from: '' } });
    expect(drawnFilters([pick])).toEqual([{ kind: 'categories', column: 'round', allowed: [7] }]);
    applyMarkFilter({ kind: 'range', column: 'round', lo: 5, hi: 5 }, 'round 5');
    expect(useStore.getState().filters).toEqual([five]);
  });
});
