import { describe, expect, it } from 'vitest';
import { keptColumnBytes, type ColumnProfile } from './columnProfile';
import { coreFootprint, estimateFootprint, type Budgets } from './memory';
import { DatasetBuilder } from './builder';
import { wideBattle } from './fixtures/wideBattles';
import { heldBytes } from './packed';
import { emptyColumnMapping } from '../state/types';

const ROWS = 100_000;
const block = wideBattle(0, ROWS);
/** What the footer of a file of that battle says: how many rows of each column hold a value. */
const profiles = block.attrs.map((a): ColumnProfile => {
  let n = 0;
  for (let r = 0; r < ROWS; r++) if (a.kind === 'number' ? !Number.isNaN(a.data[r]) : a.categories![a.data[r]] !== '') n++;
  return { name: a.name, text: a.kind === 'category', min: null, max: null, rows: ROWS, sampleRows: 0, distinct: 0, capped: false, values: [], avgLength: 0, jsonLike: false, encodedBytesPerRow: null, filled: n / ROWS };
});
const mapping = { ...emptyColumnMapping(), x: 'x', y: 'y', z: 'z', time: 't', personId: 'p', teamId: 'g', sessionId: 's', extra: block.attrs.map((a) => a.name), extraNumeric: Object.fromEntries(block.attrs.map((a) => [a.name, a.kind === 'number'])) };

describe('what a wide load is said to take', () => {
  it('is what it holds, with room to spare, and well under a whole array a column', () => {
    const said = keptColumnBytes(profiles, mapping, ROWS)!;
    const b = new DatasetBuilder(ROWS);
    b.append(block);
    const held = b.finish('wide').attrs.reduce((n, a) => n + heldBytes(a), 0) / ROWS;
    expect(said).toBeGreaterThan(held);
    expect(said).toBeLessThan(mapping.extra.length * 4 * 0.65);
  });

  it('is a whole array each where nothing is known, and with a pre-filter that may keep just the filled rows', () => {
    const whole = mapping.extra.length * 4;
    expect(keptColumnBytes(null, mapping, ROWS)).toBeNull();
    expect(keptColumnBytes(profiles, { ...mapping, rowFilter: [{ kind: 'set', column: 'event', values: ['hit'] }] }, ROWS)).toBeNull();
    expect(keptColumnBytes(profiles.map((p) => ({ ...p, filled: null })), mapping, ROWS)).toBe(whole);
  });

  it('lets a tab take more, and leaves the core its whole columns while it builds', () => {
    const columns = keptColumnBytes(profiles, mapping, ROWS)!;
    const [packed, whole] = [columns, null].map((c) => estimateFootprint(mapping, 1e7, 1, 0, c));
    expect(packed.peakBytes).toBeLessThan(whole.peakBytes * 0.75);
    expect(packed.wholePerRow).toBe(whole.steadyPerRow);
    const budgets = { ram: 1e12, ramMax: 1e12, ramCore: 1e12 } as Budgets;
    expect(coreFootprint(packed, budgets, { pageRows: 1e7 }).coreBytes).toBe(coreFootprint(whole, budgets, { pageRows: 1e7 }).coreBytes);
  });
});
