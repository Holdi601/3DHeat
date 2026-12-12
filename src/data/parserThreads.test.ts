import { afterEach, describe, expect, it, vi } from 'vitest';
import { clampBudgets, detectBudgets, MAX_PARSER_THREADS } from './memory';

describe('parser threads a page runs at once', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('stay within what one tab heap holds on a machine with many cores', () => {
    vi.stubGlobal('navigator', { ...navigator, hardwareConcurrency: 24 });
    const b = detectBudgets(null);
    expect(b.cpuMax).toBe(24);
    expect(b.cpu).toBe(MAX_PARSER_THREADS);
  });

  it('still leave cores free on a small machine', () => {
    vi.stubGlobal('navigator', { ...navigator, hardwareConcurrency: 4 });
    expect(detectBudgets(null).cpu).toBe(3);
  });

  it('a saved choice of more is brought back to the cap', () => {
    vi.stubGlobal('navigator', { ...navigator, hardwareConcurrency: 24 });
    const b = detectBudgets(null);
    expect(clampBudgets({ ...b, cpu: 20 }).cpu).toBe(MAX_PARSER_THREADS);
    expect(clampBudgets({ ...b, cpu: 2 }).cpu).toBe(2);
  });
});

describe('a parser thread is recycled by the rows it decoded, not the rows it kept (FB12-R4)', () => {
  it('counts every row of a thinned file', async () => {
    const { rowsDecoded } = await import('./ingestFiles');
    // 1 row in 37 of a 300,000-row match: 8,108 kept, 300,000 decoded (the Parquet reader counts the skipped
    // rows among the rejected ones).
    const block = { px: new Float32Array(8_108), rejected: 300_000 - 8_108, filtered: undefined };
    expect(rowsDecoded(block, 37)).toBe(300_000);
    // A reader that does not count them: about a stride's worth for each row kept.
    expect(rowsDecoded({ px: new Float32Array(8_108), rejected: 0 }, 37)).toBe(8_108 * 37);
    // A recycle at 200,000 rows ends the thread after this one file, not after 25 of them.
    expect(rowsDecoded(block, 37)).toBeGreaterThanOrEqual(200_000);
  });

  it('counts the rows a pre-filter looked at, not the few it kept', async () => {
    const { rowsDecoded } = await import('./ingestFiles');
    const block = { px: new Float32Array(1_000), rejected: 0, filtered: { rows: 300_000, kept: 1_000, rowsSkipped: 0, groups: 0, groupsSkipped: 0 } };
    expect(rowsDecoded(block, 1)).toBe(300_000);
  });

  it('is the rows kept for a whole load', async () => {
    const { rowsDecoded } = await import('./ingestFiles');
    expect(rowsDecoded({ px: new Float32Array(5_000), rejected: 0 }, 1)).toBe(5_000);
  });
});

describe('the parser pool recycles by rows decoded', () => {
  it('ParsePool counts rowsDecoded (the pool lives in the worker module, which a test cannot start)', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('./ingestWorker.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/this\.read\.set\(worker, \(this\.read\.get\(worker\) \?\? 0\) \+ rowsDecoded\(res\.block, stride\)\)/);
  });
});
