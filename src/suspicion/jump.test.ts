/** "Watch" on a finding goes to that match's moment, or says the match is not loaded: never to another match's. */
import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { matchIn, rowFor } from './jump';

/** Ada in the matches named, at 10 s in each. */
function data(matches: string[], name: string, column: string | null = 'match'): Dataset {
  const n = matches.length;
  return {
    id: 'd',
    name,
    count: n,
    px: new Float32Array(n),
    py: new Float32Array(n),
    pz: new Float32Array(n),
    time: new Float32Array(n).fill(10),
    personId: new Uint32Array(n),
    personLabels: ['Ada'],
    sessionId: null,
    sessionLabels: [],
    timeRange: [10, 10],
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 },
    attrs: column ? [{ name: column, kind: 'category', categories: matches, data: Uint32Array.from(matches, (_, i) => i), min: 0, max: n - 1 }] : [],
    warnings: [],
  } as unknown as Dataset;
}

describe('the moment of a finding in the loaded data', () => {
  it('is looked for in its own match', () => {
    const d = data(['m1', 'm2'], '2 files');
    expect([rowFor(d, 'm1', null, 'Ada', 10), rowFor(d, 'm2', null, 'Ada', 10)]).toEqual([0, 1]);
    // A round the data does not name is no reason to take another match's.
    expect(rowFor(d, 'm2', 3, 'Ada', 10)).toBe(1);
  });

  it('is not there when only another match is loaded, though the same player is in it', () => {
    expect(rowFor(data(['m1'], 'm1.3dheat'), 'm2', 3, 'Ada', 10)).toBe(-1);
    expect(rowFor(data(['m10'], 'm10.3dheat'), 'm1', null, 'Ada', 10)).toBe(-1);
    expect(rowFor(data(['x'], 'm1.3dheat', null), 'm2', null, 'Ada', 10)).toBe(-1);
  });

  it('knows a match by its file and by the id in the file name', () => {
    expect(matchIn(data(['7f3a99'], 'Berlin_Domination_Ranked_7f3a99.3dheat'), ['Berlin_Domination_Ranked_7f3a99'])).toBe(-1);
    expect(matchIn(data(['x'], 'Berlin_7f3a99.3dheat', null), ['Berlin_7f3a99'])).toBe(-1);
    expect(matchIn(data(['anna.parquet', 'ben.parquet'], '2 files', 'Source file'), ['ben'])).toBe(1);
    // The table in a match file can have another name than the file.
    const d = data(['x'], 'Berlin_Blue_2026-10-01.3dheat', null);
    expect([rowFor(d, 'Tacview-20261001', null, 'Ada', 10, 'Berlin_Blue_2026-10-01'), rowFor(d, 'Tacview-20261002', null, 'Ada', 10, 'Berlin_Blue_2026-10-02')]).toEqual([0, -1]);
  });
});
