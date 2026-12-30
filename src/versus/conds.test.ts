import { describe, expect, it } from 'vitest';
import { CANON, EVENT_KINDS } from '../data/canonical';
import { condsOf, condsText, countsOf, eventsOf, withCounts, type Cond } from './conds';
import type { Schema } from './expr';

const kinds = ['position', 'kill', 'death', 'crash', 'fire'];
const schema = {
  cols: [
    { name: 'team', key: 'team', type: 'cat', labels: ['Red', 'Blue "one"', 'Back\\slash'] },
    { name: CANON.event, key: 'a:ev', type: 'cat', labels: kinds, aliases: ['event'], canon: { map: Int8Array.from(kinds, (k) => EVENT_KINDS.indexOf(k as 'kill')), kinds: EVENT_KINDS } },
    { name: 'Hit points', key: 'a:hp', type: 'num' },
    { name: 'speed', key: 'speed', type: 'num' },
    { name: 'in', key: 'a:in', type: 'num' },
  ],
  event: 'a:ev', person: null, session: null, round: null, won: null, presence: false, weaponClass: { classes: [], of: () => 'other' },
} as unknown as Schema;

describe('conditions of a group', () => {
  it('go to text and back unchanged', () => {
    const lists: Cond[][] = [
      [],
      [{ column: 'team', values: ['Red'] }],
      [{ column: 'team', values: ['Red', 'Blue "one"', 'Back\\slash'] }],
      [{ column: 'Hit points', min: 10, max: 50.5 }, { column: 'speed', min: -Infinity, max: -3 }],
      [{ column: 'in', min: 2, max: 2 }, { column: 'speed', min: 1e-7, max: Infinity }],
    ];
    for (const l of lists) expect(condsOf(condsText(l), schema)).toEqual(l);
  });
  it('are none where the text says more than a list can, or has a mistake', () => {
    expect(condsOf('team == "Red" or speed > 3', schema)).toBeNull();
    expect(condsOf('team ==', schema)).toBeNull();
  });
  it('know what is counted', () => {
    expect(eventsOf('lost', schema)).toEqual(['death', 'crash']);
    expect(countsOf(condsOf('event == "kill" and team == "Red"', schema), schema)).toBe('made');
    expect(countsOf(condsOf('event == "death"', schema), schema)).toBe('other');
    expect(countsOf(condsOf('team == "Red"', schema), schema)).toBe('all');
    const lost = withCounts([{ column: 'team', values: ['Red'] }], 'lost', schema);
    expect(countsOf(lost, schema)).toBe('lost');
    expect(withCounts(lost, 'all', schema)).toEqual([{ column: 'team', values: ['Red'] }]);
  });
});
