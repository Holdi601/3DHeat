import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { hitsFromDataset } from './hits';

/**
 * 20,000 rows of places and two shots on a tank (a War Thunder battle has 18 million rows, nearly all places): the
 * places are passed over by their event word, not read word by word through every test of a hit.
 */
function battle(reads: { n: number }): Dataset {
  const n = 20_002;
  const ev = (r: number) => (r === 5000 || r === 15000 ? 'shot' : 'position');
  const words = ['position', 'shot'];
  // Counts each word read by its row (`categories[id]`).
  const counted = new Proxy(words, {
    get(t, k, rcv) {
      if (typeof k === 'string' && /^\d+$/.test(k)) reads.n++;
      return Reflect.get(t, k, rcv);
    },
  });
  const cat = (name: string, f: (r: number) => string, cats: string[], shown = cats) =>
    ({ name, kind: 'category', data: Uint32Array.from({ length: n }, (_, r) => cats.indexOf(f(r))), categories: shown, min: 0, max: cats.length - 1 }) as unknown as AttributeColumn;
  const num = (name: string, f: (r: number) => number) => ({ name, kind: 'number', data: Float32Array.from({ length: n }, (_, r) => f(r)), min: 0, max: 0 }) as unknown as AttributeColumn;
  const shot = (r: number) => ev(r) === 'shot';
  return {
    count: n,
    time: Float32Array.from({ length: n }, (_, r) => r / 100),
    sessionId: null,
    sessionLabels: [],
    attrs: [
      cat('event', ev, words, counted),
      cat('player', () => 'Red', ['Red']),
      cat('Vehicle', () => 'tiger', ['tiger']),
      cat('other', (r) => (shot(r) ? 'Blu' : ''), ['Blu', '']),
      cat('otherVehicle', (r) => (shot(r) ? 'is_2' : ''), ['is_2', '']),
      cat('match', () => 'm', ['m']),
      num('hitLocalX', (r) => (shot(r) ? 1 : NaN)),
      num('hitLocalY', (r) => (shot(r) ? 1 : NaN)),
      num('hitLocalZ', (r) => (shot(r) ? 0.5 : NaN)),
    ],
  } as unknown as Dataset;
}

describe('the hits of a battle', () => {
  it('pass over the rows whose event word no hit test takes', () => {
    const reads = { n: 0 };
    const set = hitsFromDataset(battle(reads));
    expect(set.vehicles.get('is_2')?.hits).toBe(2);
    // The two shots' rows and each word once to sort them: not 20,000 reads.
    expect(reads.n).toBeLessThan(100);
  });
});
