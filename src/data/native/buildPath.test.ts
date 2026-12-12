import { describe, expect, it } from 'vitest';
import type { HostMemory } from '../hostMemory';
import { checkFit, detectBudgets, estimateFootprint, MAX_TAB_ARRAY_BYTES } from '../memory';
import { coreFitOf, wholeFitsOf } from '../loadFit';
import { wholeMatchesThatFit, type MatchUnit } from '../wholeMatches';
import { emptyColumnMapping, type ColumnMapping } from '../../state/types';
import { buildPath } from './build';
import type { NativeFileRef } from './files';

const GiB = 1024 ** 3;

/** The app on a 64 GiB machine with 40 GiB free, as `host_memory` reads it. */
const host: HostMemory = {
  totalBytes: 64 * GiB,
  freeBytes: 40 * GiB,
  cpus: 32,
  platform: 'windows',
  vramBytes: 16 * GiB,
  vramSource: 'DXGI budget, GPU memory counters',
  vramBudgetBytes: 15.5 * GiB,
  vramUsedBytes: 4 * GiB,
  vramOwnBytes: 0,
};

const file = (name: string) => new File(['x'], name);
const ref = (i: number): NativeFileRef => ({ token: `t${i}`, member: '' });
const refsOf = (files: File[], open = true) => files.map((_, i) => (open ? ref(i) : null));

const plain: ColumnMapping = { ...emptyColumnMapping(), x: 'x', y: 'y', z: 'z', time: 'time', personId: 'player', teamId: 'team' };
const iso: ColumnMapping = { ...plain, timeUnit: 'iso8601' };

/** Each format the app loads, and where it is built (FB12-D1: nothing is left to the page). */
const loads: Array<{ what: string; files: File[]; mapping: ColumnMapping; open?: boolean; path: 'core' | 'blocks'; why: string | null }> = [
  { what: 'Parquet the core opens', files: [file('a.parquet'), file('b.pq')], mapping: plain, path: 'core', why: null },
  { what: 'CSV', files: [file('a.csv')], mapping: plain, path: 'blocks', why: 'not all Parquet' },
  { what: 'Tacview', files: [file('flight.zip.acmi')], mapping: plain, path: 'blocks', why: 'not all Parquet' },
  { what: 'OCAP', files: [file('mission.json.gz')], mapping: plain, path: 'blocks', why: 'not all Parquet' },
  { what: 'geo tracks', files: [file('ride.gpx'), file('run.fit')], mapping: plain, path: 'blocks', why: 'not all Parquet' },
  { what: 'ISO-8601 times in Parquet', files: [file('a.parquet')], mapping: iso, path: 'blocks', why: 'ISO-8601 times' },
  { what: 'ISO-8601 times in CSV', files: [file('a.csv')], mapping: iso, path: 'blocks', why: 'not all Parquet' },
  { what: 'Parquet the core cannot open', files: [file('a.parquet')], mapping: plain, open: false, path: 'blocks', why: 'a file the core cannot open' },
  { what: 'Parquet and CSV', files: [file('a.parquet'), file('b.csv')], mapping: plain, path: 'blocks', why: 'not all Parquet' },
];

describe('where the app builds a load', () => {
  for (const l of loads)
    it(`builds ${l.what} in the core`, () => {
      expect(buildPath(l.files, refsOf(l.files, l.open ?? true), l.mapping)).toEqual({ path: l.path, why: l.why });
    });

  it('builds in the page only when switched off', () => {
    const csv = [file('a.csv')];
    expect(buildPath(csv, refsOf(csv), plain, { blocks: true }).path).toBe('page');
    expect(buildPath(csv, refsOf(csv), plain, { native: true }).path).toBe('page');
    // Parquet the core reads stays there with only the block path off.
    const pq = [file('a.parquet')];
    expect(buildPath(pq, refsOf(pq), plain, { blocks: true }).path).toBe('core');
    expect(buildPath(pq, refsOf(pq), plain, { native: true }).path).toBe('page');
    expect(buildPath([], [], plain).path).toBe('page');
  });
});

describe('the fit check of a load the core builds', () => {
  const budgets = { ...detectBudgets(null, host), gpu: 64 * GiB, gpuCeiling: 64 * GiB, gpuLive: null };
  // 200 M rows: far past the tab's 12 GB, well inside the machine's RAM.
  const rows = 200_000_000;

  for (const l of loads)
    it(`judges ${l.what} against the machine, not the tab`, () => {
      const inCore = buildPath(l.files, refsOf(l.files, l.open ?? true), l.mapping).path !== 'page';
      const coreFit = coreFitOf(inCore, l.mapping, budgets, host);
      const fp = estimateFootprint(l.mapping, rows, l.files.length);
      expect(fp.peakBytes).toBeGreaterThan(MAX_TAB_ARRAY_BYTES);
      expect(checkFit(fp, budgets).verdict).toBe('too-big');
      const fit = checkFit(fp, budgets, coreFit(rows, l.files.length));
      expect(fit.verdict).not.toBe('too-big');
      expect(fit.suggestedStride).toBe(1);
    });

  it('gives the whole-matches advice from the same numbers', () => {
    const csv = Array.from({ length: 10 }, (_, i) => file(`match${i}.csv`));
    const units: MatchUnit[] = csv.map((f, i) => ({
      id: `match${i}`,
      tables: [{ file: f }] as unknown as MatchUnit['tables'],
      rows: 30_000_000,
      bytes: f.size,
      started: i,
      map: null,
      mode: null,
      players: [],
    }));
    const inCore = buildPath(csv, refsOf(csv), plain).path !== 'page';
    expect(inCore).toBe(true);
    const tab = wholeMatchesThatFit(units, wholeFitsOf(plain, budgets, coreFitOf(false, plain, budgets, host)));
    const core = wholeMatchesThatFit(units, wholeFitsOf(plain, budgets, coreFitOf(inCore, plain, budgets, host)));
    expect(core).toBeGreaterThan(tab);
    // Every match the advice offers passes the load's own check, and one more would not.
    const fp = (n: number) => estimateFootprint(plain, n * 30_000_000, n);
    const at = (n: number) => checkFit(fp(n), budgets, coreFitOf(true, plain, budgets, host)(n * 30_000_000, n)).verdict;
    expect(at(core)).not.toBe('too-big');
    if (core < units.length) expect(at(core + 1)).toBe('too-big');
  });
});
