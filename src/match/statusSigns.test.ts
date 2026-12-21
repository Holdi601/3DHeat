import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { statusAt, statusOf, statusSteps } from './statusSigns';

/** Bramblewick, a made-up walking lantern. */
function spans(rows: [number, string, string][]) {
  const category = (name: string, words: string[]) => {
    const categories = [...new Set(words)];
    return { name, kind: 'category', categories, data: Uint32Array.from(words.map((w) => categories.indexOf(w))) };
  };
  const d = { count: rows.length, timeSorted: true, time: Float32Array.from(rows.map((r) => r[0])), personId: new Uint32Array(rows.length), personLabels: ['Bramblewick'],
    attrs: [category('event', rows.map((r) => r[1])), category('text', rows.map((r) => r[2]))] } as unknown as Dataset;
  const g = statusSteps(d);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value.get(0);
  }
}

describe('status signs', () => {
  it('reads the state from the last word only', () => {
    expect([statusOf('modifier_gear_gust_stunned'), statusOf('modifier_lamp_shield'), statusOf('modifier_lamp_shield_jump'), statusOf('modifier_shrub')]).toEqual(['stunned', 'shielded', null, null]);
  });
  it('lasts from the recorded start to the recorded end', () => {
    const s = spans([[1, 'modifier', 'modifier_x_stun'], [3, 'modifier_end', 'modifier_x_stun'], [5, 'modifier', 'modifier_x_slow']]);
    expect([0.5, 1, 2.9, 3, 6].map((t) => statusAt(s, t))).toEqual([[], ['stunned'], ['stunned'], [], []]);
  });
  it('names a state once while two effects cause it', () => {
    const s = spans([[1, 'modifier', 'modifier_x_slow'], [2, 'modifier', 'modifier_y_slow'], [3, 'modifier_end', 'modifier_x_slow'], [4, 'modifier_end', 'modifier_y_slow'], [4, 'modifier', 'modifier_end']]);
    expect([2.5, 3.5, 4.5].map((t) => statusAt(s, t))).toEqual([['slowed'], ['slowed'], []]);
  });
});
