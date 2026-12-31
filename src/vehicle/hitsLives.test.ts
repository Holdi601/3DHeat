import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { hitsFromDataset, hitsSteps, lifeIndex, type VehicleHit } from './hits';

/**
 * `n` vehicles each shot once and then dead, the deaths written under another match than the shots (as a server's
 * death records can be): each death finds its life by the victim alone (`lifeIndex`).
 */
function battle(n: number): Dataset {
  const rows = 2 * n;
  const shot = (r: number) => r < n;
  const victim = (r: number) => `P${r % n}`;
  const names = Array.from({ length: n }, (_, i) => `P${i}`);
  const cat = (name: string, f: (r: number) => string, cats: string[]) =>
    ({ name, kind: 'category', data: Uint32Array.from({ length: rows }, (_, r) => cats.indexOf(f(r))), categories: cats, min: 0, max: cats.length - 1 }) as unknown as AttributeColumn;
  const num = (name: string, f: (r: number) => number) => ({ name, kind: 'number', data: Float32Array.from({ length: rows }, (_, r) => f(r)), min: 0, max: 0 }) as unknown as AttributeColumn;
  return {
    count: rows,
    time: Float32Array.from({ length: rows }, (_, r) => (r % n) + (shot(r) ? 0 : 0.5)),
    sessionId: null,
    sessionLabels: [],
    attrs: [
      cat('event', (r) => (shot(r) ? 'shot' : 'destroyed'), ['shot', 'destroyed']),
      cat('player', (r) => (shot(r) ? 'Red' : victim(r)), ['Red', ...names]),
      cat('Vehicle', (r) => (shot(r) ? 'tiger' : 'is_2'), ['tiger', 'is_2']),
      cat('other', (r) => (shot(r) ? victim(r) : ''), ['', ...names]),
      cat('otherVehicle', (r) => (shot(r) ? 'is_2' : ''), ['is_2', '']),
      cat('match', (r) => (shot(r) ? 'a' : 'b'), ['a', 'b']),
      num('hitLocalX', (r) => (shot(r) ? 1 : NaN)),
      num('hitLocalY', (r) => (shot(r) ? 1 : NaN)),
      num('hitLocalZ', (r) => (shot(r) ? 0.5 : NaN)),
    ],
  } as unknown as Dataset;
}

describe('deaths and modules find their life', () => {
  it('by the victim where the match differs: every shot before a death is fatal', () => {
    const set = hitsFromDataset(battle(200));
    const shots = set.hits.filter((h) => h.kind === 'hit');
    expect(shots).toHaveLength(200);
    expect(shots.every((h) => h.fatal && h.killingShot)).toBe(true);
  });

  it('the first life of an id or a victim, as the walk over the lives found it', () => {
    const h = (victim: string) => [{ victim } as VehicleHit];
    const a = h('A');
    const b = h('B');
    const c = h('C');
    const lives = lifeIndex(new Map([['La\u00001', a], ['Lb\u00001', b], ['Va\u0000Vic', c], ['Vb\u0000Vic', h('D')]]));
    expect(lives('1', 'Vic')).toBe(a);
    expect(lives('', 'Vic')).toBe(c);
    expect(lives('2', 'Vic')).toBeUndefined();
    expect(lives('', 'none')).toBeUndefined();
  });

  // 43 War Thunder battles: one step of the deaths, a walk over every life for each, held a frame 66 ms.
  it('thousands of deaths are worked out in short steps', () => {
    // Each step's best time of several runs: a busy PC stretches one run's step, never the same one every time.
    const best: number[] = [];
    for (let run = 0; run < 6 && (!run || Math.max(...best) >= 40); run++) {
      const g = hitsSteps(battle(6000));
      for (let k = 0, done = false; !done; k++) {
        const t = performance.now();
        done = !!g.next().done;
        best[k] = Math.min(best[k] ?? Infinity, performance.now() - t);
      }
    }
    expect(best.length).toBeGreaterThan(6);
    expect(Math.max(...best)).toBeLessThan(40);
  });
});
