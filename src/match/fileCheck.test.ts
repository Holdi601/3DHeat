import { describe, expect, it } from 'vitest';
import { fileCheckOf } from './fileCheck';

describe("the converter's verdict in a match document", () => {
  it('reads selfCheck.check', () => {
    const doc = {
      selfCheck: {
        check: {
          v: 1,
          verdict: 'incomplete',
          reasons: ['2 of 24 players have no position in the table.'],
          unknown: ['winner'],
          checks: [
            { id: 'positions', ok: true, text: 'all inside', value: 0.998, expected: 0.99 },
            { id: 'people', ok: false, text: '2 of 24', value: 22, expected: 24 },
            { id: 'winner', ok: null, text: '' },
          ],
          game: 'wows',
          kit: '1.0',
        },
      },
    };
    const c = fileCheckOf(doc)!;
    expect(c.verdict).toBe('incomplete');
    expect(c.checks.find((x) => x.id === 'positions')).toMatchObject({ ok: true, value: 0.998 });
    expect(c.checks.find((x) => x.id === 'winner')!.ok).toBeNull();
    expect(c.unknown).toEqual(['winner']);
  });
  it('is null for a file from an older converter', () => {
    expect(fileCheckOf({ players: [] })).toBeNull();
    expect(fileCheckOf({ selfCheck: { check: { verdict: 'maybe' } } })).toBeNull();
  });
});
