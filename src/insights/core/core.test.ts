/** The search where the app's core holds the rows: the same findings as over the rows themselves. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERSON_FILTER_COLUMN } from '../../render/filterTables';
import type { Level } from '../../render/level';
import type { Dataset } from '../../state/types';
import type { CompareScope } from '../../volumes/compare';
import { FULL_SCOPE } from '../../volumes/stats';
import { searchAway } from '../away/run';
import { insightsSync } from '../run';
import { ALL_PLANTS, synthMatches } from '../standout.synth';
import { SEARCH_WORKERS, withThreads } from '../threads.testkit';
import type { InsightReport } from '../types';
import { coreCounts, pageHoldsAll } from './few';
import { messy, type Messy } from './messy.synth';
import { asNative, serve, SERVE, written } from './serve.testkit';

const PICK = { filters: [], session: -1 };
/** What a report says, without how long it took. */
const said = (r: InsightReport) => JSON.parse(JSON.stringify({ dataset: r.dataset, insights: r.insights, dropped: r.dropped, rejected: r.rejected, detectors: r.detectors.map(({ ms: _, ...d }) => d), lens: r.lens, baseline: r.baseline }));

async function counted(ds: Dataset, scope: CompareScope = FULL_SCOPE, level: Level | null = null) {
  const at = written(ds);
  try {
    const core = asNative(ds);
    expect(coreCounts(core)).toBe(true);
    const lists: InsightReport[] = [];
    const r = await searchAway(core, scope, level, { onPartial: (q) => lists.push(q), pick: PICK }, serve(at));
    return { r, lists };
  } finally {
    at.done();
  }
}

describe.skipIf(!SERVE)('the search over rows the core holds', () => {
  let undo = () => {};
  beforeAll(async () => {
    undo = await withThreads(SEARCH_WORKERS);
  });
  afterAll(() => undo());

  it('finds what the page finds', async () => {
    for (const [matches, seed] of [[8, 5], [1, 2], [4, 9]]) {
      const ds = synthMatches({ matches, seed, plant: ALL_PLANTS });
      const { r } = await counted(ds);
      expect(said(r)).toEqual(said(insightsSync(ds, FULL_SCOPE, null, PICK)));
    }
  });

  const CASES: Messy[] = [
    { seed: 1 },
    { seed: 2, said: 'alive', by: 'match' },
    { seed: 3, said: 'health', by: 'round' },
    { seed: 4, by: 'match', matches: 1, said: 'alive' },
    { seed: 5, air: true, samples: 400 },
    { seed: 6, air: true, by: 'match', persons: 24, matches: 2 },
    { seed: 7, by: 'session', matches: 8, persons: 14, samples: 500, said: 'alive' },
  ];
  it.each(CASES)('counts a messy load as the page does: %o', async (c) => {
    const ds = messy(c);
    const { r } = await counted(ds);
    const [a, b] = [said(r), said(insightsSync(ds, FULL_SCOPE, null, PICK))];
    expect(a.lens).toBeTruthy();
    expect(a).toEqual(b);
  });

  it('says the heights the page moved, over a copy of a share of the rows', async () => {
    const ds = messy({ seed: 11, samples: 200 });
    const lifted: Dataset = { ...ds, py: ds.py.map((y) => y + 7) };
    const at = written(ds);
    // Every third row of each person, as the core hands a load too large out.
    const seen = new Map<number, number>();
    const coreRow = Uint32Array.from({ length: ds.count }, (_, r) => r).filter((r) => {
      const k = seen.get(ds.personId![r]) ?? 0;
      seen.set(ds.personId![r], k + 1);
      return k % 3 === 0;
    });
    const share = { ...lifted, count: coreRow.length, py: Float32Array.from(coreRow, (r) => lifted.py[r]), native: { handle: 1, rows: ds.count, pageStep: 3, coreRow } } as unknown as Dataset;
    expect(coreCounts(share)).toBe(true);
    const r = said(await searchAway(share, FULL_SCOPE, null, { pick: PICK }, serve(at)));
    at.done();
    const one = said(insightsSync(lifted, FULL_SCOPE, null, PICK));
    const near = (a: unknown, b: unknown, at = ''): void => {
      if (typeof a === 'number' && typeof b === 'number') return expect(b, at).toBeCloseTo(a, 3);
      if (typeof a !== 'object' || !a) return expect(b).toEqual(a);
      expect(Object.keys(b as object).sort(), at).toEqual(Object.keys(a).sort());
      for (const k of Object.keys(a)) near((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${at}.${k}`);
    };
    near(one, r);
  });

  it('counts what a filter, a hidden side and a match picked leave, and the level', async () => {
    const ds = messy({ seed: 9, matches: 4 });
    const scopes: CompareScope[] = [
      { ...FULL_SCOPE, session: 2 },
      { ...FULL_SCOPE, groupShown: Int8Array.of(1, 0) },
      { ...FULL_SCOPE, filters: [{ kind: 'range', column: 'round', min: 2, max: 3 }] as unknown as CompareScope['filters'] },
      { ...FULL_SCOPE, filters: [{ kind: 'categories', column: 'weapon', mask: Uint8Array.of(0, 1, 1, 0, 0) }] as unknown as CompareScope['filters'] },
      { ...FULL_SCOPE, filters: [{ kind: 'categories', column: PERSON_FILTER_COLUMN, mask: Uint8Array.from({ length: 10 }, (_, p) => (p % 4 ? 1 : 0)) }] as unknown as CompareScope['filters'] },
    ];
    const vertices = Float32Array.from({ length: 6 * 3000 }, (_, i) => (i % 6 === 1 ? (i * 7) % 5 : i % 6 < 3 ? ((i * 7919) % 90) - 45 : 0));
    const level = { kind: 'model', vertices } as unknown as Level;
    for (const scope of scopes) expect(said((await counted(ds, scope, level)).r)).toEqual(said(insightsSync(ds, scope, level, PICK)));
  });
});

describe('who counts a load the core holds', () => {
  const of = (native: object) => pageHoldsAll({ count: 4, attrs: [], native: { handle: 1, rows: 4, pageStep: 1, chunks: [], shared: false, onDemand: [], ...native } } as unknown as Dataset);

  it('the page where it has every row and column in memory, the core for a share or columns left in the files', () => {
    expect(pageHoldsAll({ count: 4, attrs: [] } as unknown as Dataset)).toBe(true);
    expect(of({})).toBe(true);
    expect(of({ pageStep: 3 })).toBe(false);
    expect(of({ coreRow: Uint32Array.of(0, 2) })).toBe(false);
    expect(of({ onDemand: [{ name: 'gear', kind: 'category' }] })).toBe(false);
  });
});
