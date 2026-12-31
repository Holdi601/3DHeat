import { describe, expect, it } from 'vitest';
import { markGaps, middle } from './gaps';
import { retime, retimeSteps } from './retime';

/** Numbers that look random, the same each time. */
function rnd(seed: number): () => number {
  let x = seed;
  return () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
}

// One track of a hundred thousand samples (a flight of three hours) was one step: it held a frame for 50 ms and more.
describe('a long track worked out over frames', () => {
  const n = 20_000;
  const r = rnd(7);
  const rows = Int32Array.from({ length: n }, (_, i) => i);
  let at = 0;
  // Even steps along the way, stamped late and early; a pause now and then.
  const time = Float64Array.from({ length: n }, (_, i) => (at += i % 997 === 0 ? 9 : 0.25) + (r() < 0.3 ? 0.12 * r() : 0));
  const px = Float32Array.from({ length: n }, (_, i) => i * 4 + (i % 997 === 0 ? 0.5 : 0));
  const zero = new Float32Array(n);

  it('has the same times as worked out whole, in many steps', () => {
    const whole = new Float64Array(n);
    const stepped = new Float64Array(n);
    const moved = retime(rows, n, time, px, zero, zero, 1, whole);
    const g = retimeSteps(rows, n, time, px, zero, zero, 1, stepped);
    let steps = 0;
    let end = g.next();
    while (!end.done) {
      steps++;
      end = g.next();
    }
    expect(moved).toBeGreaterThan(500);
    expect(end.value).toBe(moved);
    expect(stepped).toEqual(whole);
    expect(steps).toBeGreaterThan(2 * (n / 1024) - 1);
  });

  it('finds its usual step without ordering all of them', () => {
    for (const m of [1, 2, 3, 10, 101, 1000, 4096]) {
      for (const kinds of [2, 1e9]) {
        const v = Float64Array.from({ length: m + 5 }, () => Math.floor(r() * kinds));
        const want = v.slice(0, m).sort()[m >> 1];
        expect(middle(v, m)).toBe(want);
      }
    }
    const gaps = new Uint8Array(n);
    expect(markGaps(rows, 0, n, time, px, zero, zero, 1, gaps)).toBe(20);
    expect(gaps[996]).toBe(1);
  });
});
