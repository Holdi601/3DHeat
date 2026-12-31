import { describe, expect, it } from 'vitest';
import type { Extract } from '../extractors/manager';
import { extractShare, extractWords, spanWords } from './extractWords';

const run = (over: Partial<Extract>): Extract => ({ running: true, total: 39, ok: 0, failed: 0, maps: [], error: null, finished: false, ...over });

describe('map extract in words', () => {
  it('says time ranges in minutes, and from 100 minutes on in hours by the half', () => {
    expect(spanWords(20 * 60, 45 * 60)).toBe('20–45 min');
    expect(spanWords(30, 50)).toBe('about 1 min');
    expect(spanWords(95 * 60, 3 * 3600)).toBe('1.5–3 h');
    expect(spanWords(2 * 3600, 2.1 * 3600)).toBe('about 2 h');
  });

  it('says how long the whole run takes before the first map, and that finished maps can be opened', () => {
    expect(extractWords(run({ plan: [5400, 10800] }))).toBe(
      'Getting the maps… 0 of 39 · all maps take 1.5–3 h; maps that are finished can be opened already',
    );
  });

  it('names the map under way, its stage and share, and the time left for the run', () => {
    const x = run({ ok: 21, failed: 1, plan: [5400, 10800], step: { index: 23, id: 'RoN_Penthouse', stage: 'build', fraction: 0.456, left: [60, 140], runLeft: [1800, 4000] } });
    expect(extractWords(x)).toBe('Getting the maps… 22 of 39 · RoN_Penthouse: building 46 % · 30–67 min left');
    expect(extractShare(x)).toBeCloseTo((22 + 0.456) / 39);
  });

  it('keeps the count alone for tools that tell no steps, and no time before the tool can tell', () => {
    expect(extractWords(run({ ok: 2 }))).toBe('Getting the maps… 2 of 39');
    expect(extractWords(run({ step: { index: 1, id: 'a', stage: 'read', fraction: 0.01, left: null, runLeft: null } }))).toBe('Getting the maps… 0 of 39 · a: reading 1 %');
    expect(extractWords(run({ step: { index: 1, id: 'a', stage: 'odd', fraction: 0.5, left: null, runLeft: null } }))).toBe('Getting the maps… 0 of 39');
    expect(extractWords(null)).toBe('Getting the maps…');
    expect(extractShare(run({ ok: 39 }))).toBe(1);
    expect(extractShare(null)).toBeNull();
  });
});
