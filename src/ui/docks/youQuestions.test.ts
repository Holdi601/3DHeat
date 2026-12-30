import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DATA, fakeHost } from '../../commands/fakeHost';
import { Runner } from '../../commands/runner';

const calls: [string, Record<string, unknown>][] = [];
/** The real runner on a made-up viewer, where a test is about what stays in the view. */
let real: Runner | null = null;
let places = { total: 31, places: [{ x: 10, z: 20, radius: 5, count: 7 }] };
vi.mock('../../assistant/store', () => ({
  runner: {
    undo: async (id: number) => real?.undo(id),
    run: async (name: string, args: Record<string, unknown>) => {
      if (real) return real.run(name, args);
      calls.push([name, args]);
      const result = name === 'busiest_places' ? places : name === 'find_standouts' ? [{}, {}] : null;
      return { ok: true, step: { done: { key: name, result } } };
    },
  },
}));

const { askQuestion, questionsFor } = await import('./youQuestions');

beforeEach(() => {
  calls.length = 0;
  real = null;
  places = { total: 31, places: [{ x: 10, z: 20, radius: 5, count: 7 }] };
});

describe('the quick questions of the "You" row (R3-2)', () => {
  it('offers only what the data can answer', () => {
    expect(questionsFor({ attrs: [] } as never)).toEqual(['timeWhere', 'standsOut']);
    expect(questionsFor({ attrs: [{ name: 'Event type', categories: ['position', 'death', 'kill', 'nearmiss'] }] } as never)).toEqual([
      'dieMost',
      'killsWhere',
      'timeWhere',
      'missedNear',
      'standsOut',
    ]);
  });
  it('answers by the commands: filter to you, the fullest place, the camera there, and a sentence', async () => {
    const a = await askQuestion('dieMost', 'Ann');
    expect(calls.map((c) => c[0])).toEqual(['set_filter', 'busiest_places', 'move_camera']);
    expect(calls[0][1]).toEqual({ column: 'player', values: ['Ann'] });
    expect(a).toEqual({ key: 'dieMost', values: { n: 7, of: 31 } });
  });
  it('says so when there is too little to tell, and leaves the camera', async () => {
    places = { total: 2, places: [{ x: 1, z: 1, radius: 1, count: 2 }] };
    const a = await askQuestion('killsWhere', 'Ann');
    expect(a).toEqual({ key: 'killsWhereFew', values: { n: 2 } });
    expect(calls.map((c) => c[0])).not.toContain('move_camera');
  });
  it('asks of all your data: the filter of the question before is taken back first', async () => {
    const f = fakeHost({ ...DATA, columns: [...DATA.columns, { name: 'Event type', kind: 'category', values: ['death', 'nearmiss'] }] });
    f.s.filters.set('weapon', { values: ['bow'] });
    real = new Runner(f.host);
    await askQuestion('missedNear', 'Ben');
    expect([...f.s.filters.keys()].sort()).toEqual(['Event type', 'player', 'weapon']);
    await askQuestion('dieMost', 'Ben');
    expect([...f.s.filters.keys()].sort()).toEqual(['player', 'weapon']);
  });
  it('finds what stands out for you and shows the first', async () => {
    const a = await askQuestion('standsOut', 'Ann');
    expect(calls.map((c) => c[0])).toEqual(['set_filter', 'find_standouts', 'show_finding']);
    expect(a.key).toBe('standsOut');
  });
});
