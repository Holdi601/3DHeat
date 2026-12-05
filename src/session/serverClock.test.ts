import { describe, expect, it } from 'vitest';
import { ServerClock } from './serverClock';

describe('the server clock as a member reads it', () => {
  it('takes the first answer at once, then the truest (shortest round trip), gently, never going back', () => {
    let perf = 1000;
    // This computer's clock 5 s behind the server's.
    const c = new ServerClock(() => perf, 0, () => perf);
    c.sample(perf - 40 + 5000, perf - 80, perf);
    expect(c.now()).toBeCloseTo(perf + 5000, 6);
    // A jittery answer (long round trip, its midpoint off by 60 ms) is not the truest: nothing moves.
    perf += 1000;
    c.sample(perf - 150 + 5000 + 60, perf - 300, perf);
    expect(c.now()).toBeCloseTo(perf + 5000, 6);
    // A shorter round trip that says the server is 100 ms further on: taken over at 20 ms a second.
    perf += 1000;
    c.sample(perf - 5 + 5100, perf - 10, perf);
    let last = c.now();
    const seen: number[] = [];
    for (let i = 0; i < 600; i++) {
      perf += 16;
      const n = c.now();
      seen.push(n - last);
      last = n;
    }
    expect(Math.min(...seen)).toBeGreaterThan(16 * 0.97);
    expect(Math.max(...seen)).toBeLessThan(16 * 1.03);
    perf += 10_000;
    expect(c.now()).toBeCloseTo(perf + 5100, 6);
  });
});
