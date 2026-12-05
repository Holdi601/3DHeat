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
