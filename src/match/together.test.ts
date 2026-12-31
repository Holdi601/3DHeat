import { describe, expect, it } from 'vitest';
import { busiestSession } from '../state/store';
import type { Dataset } from '../state/types';
import { matchesHeld } from '../ui/docks/mapRow';
import { overlayGroups } from './overlay';
import { effectScopeOf, matchIds, SCOPE_ALL, SCOPE_NONE, togetherSteps, type Together } from './together';

/** Five heroes of one match, each with rows in several lives; the lives are the sessions, as Dota and Deadlock write them. */
function lives(session: string, matches = ['m1']): Dataset {
  const n = 40;
  const id = (f: (i: number) => number) => Uint32Array.from({ length: n }, (_, i) => f(i));
  return {
    id: 'd', count: n, timeSorted: true, time: Float32Array.from({ length: n }, (_, i) => i % 8),
    personId: id((i) => Math.floor(i / 8)), personLabels: ['a', 'b', 'c', 'd', 'e'],
    sessionId: id((i) => Math.floor(i / 8) % 5), sessionLabels: ['1', '2', '3', '4', '5'], roleColumns: { session },
    attrs: [{ name: 'match', kind: 'category', data: id((i) => Math.floor(i / 8) % matches.length), categories: matches, min: 0, max: matches.length - 1 }],
  } as unknown as Dataset;
}
const together = (d: Dataset): Together => {
  const g = togetherSteps(d);
  let r = g.next();
  while (!r.done) r = g.next();
  return r.value;
};

describe('which matches play together', () => {
  it('takes lives for one match, so its abilities, shots and blasts are drawn with nobody followed', () => {
    const d = lives('life');
    expect(matchIds(d)).toBeNull();
    expect(together(d).atOnce).toBe(1);
    expect(effectScopeOf(together(d), 'auto', -1, -1)).toBe(SCOPE_ALL);
    expect(overlayGroups(d)).toBeNull();
  });

  it('plays all lives, not the busiest one: heroes were gone from their first death on', () => {
    const rows = new Uint32Array([20, 10, 5, 3, 2]);
    expect(busiestSession({ ...lives('life'), sessionRows: rows } as Dataset)).toBe(-1);
    expect(busiestSession({ ...lives('match_id'), sessionRows: rows } as Dataset)).toBe(0);
  });

  it('parts several matches with lives by their match', () => {
    expect(matchIds(lives('life', ['m1', 'm2']))?.labels).toEqual(['m1', 'm2']);
  });

  it('counts no match for the empty word of the column', () => {
    expect(matchIds(lives('life', ['', 'm1']))).toBeNull();
    expect(matchesHeld(lives('life', ['', 'm1']))).toBe(1);
    expect(matchesHeld(lives('life', ['', 'm1', 'm2']))).toBe(2);
  });

  it('takes other sessions for matches', () => {
    const d = lives('session');
    expect(matchIds(d)?.labels).toHaveLength(5);
    expect(effectScopeOf(together(d), 'auto', -1, -1)).toBe(SCOPE_NONE);
  });
});
