import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { actionsAbout, clipActionsSteps, type ClipActions } from './clipActions';

/** A made-up match: Bramblewick, a walking lantern, and Oskarine, a clockwork heron. */
type Row = [time: number, person: number, event: string, text: string];

function table(rows: Row[]): Dataset {
  const category = (name: string, words: string[]) => {
    const categories = [...new Set(words)];
    return { name, kind: 'category', categories, data: Uint32Array.from(words.map((w) => categories.indexOf(w))) };
  };
  const zero = () => new Float32Array(rows.length);
  return {
    id: 't', name: 't', count: rows.length, timeSorted: true, px: zero(), py: zero(), pz: zero(),
    time: Float32Array.from(rows.map((r) => r[0])), personId: Uint32Array.from(rows.map((r) => r[1])), personLabels: ['Bramblewick', 'Oskarine'],
    attrs: [category('event', rows.map((r) => r[2])), category('text', rows.map((r) => r[3])), category('other', rows.map(() => ''))],
  } as unknown as Dataset;
}

const actions = (d: Dataset): ClipActions => {
  const g = clipActionsSteps(d, (id) => (id === 'long_wick' ? { channelTime: 3 } : null));
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
};

describe('what a figure may have a clip for', () => {
  it('takes strikes from hits that name no ability, several at once as one', () => {
    const a = actions(table([[1, 0, 'ability', 'ember_ring'], [1.2, 0, 'damage', 'ember_ring'], [2, 0, 'damage', ''], [2.1, 0, 'damage', ''], [3.5, 0, 'damage', '']]));
    expect(a.get(0)!.map((x) => [x.kind, +x.time.toFixed(2)])).toEqual([['cast', 1], ['attack', 2], ['attack', 3.5]]);
  });

  it('holds a channel for the length the game gives it, a stun for as long as it is recorded', () => {
    const a = actions(table([[1, 0, 'ability', 'long_wick'], [2, 1, 'modifier', 'modifier_wick_stun'], [3.5, 1, 'modifier_end', 'modifier_wick_stun']]));
    expect(a.get(0)).toEqual([{ kind: 'channel', time: 1, until: 4, ability: 'long_wick' }]);
    expect(a.get(1)).toEqual([{ kind: 'stun', time: 2, until: 3.5 }]);
  });

  it('claims no strike where the table never says what a hit was with', () => {
    expect(actions(table([[2, 0, 'damage', ''], [3, 1, 'position', '']])).size).toBe(0);
  });

  it('finds what is about now, and what still holds from long ago', () => {
    const list = [{ kind: 'stun' as const, time: 0, until: 50 }, ...Array.from({ length: 5 }, (_, i) => ({ kind: 'attack' as const, time: 20 + i }))];
    expect(actionsAbout(list, 40).map((x) => x.kind)).toEqual(['stun']);
    expect(actionsAbout(list, 22)).toHaveLength(6);
    expect(actionsAbout(list, 60)).toEqual([]);
    expect(actionsAbout(undefined, 1)).toEqual([]);
  });
});
