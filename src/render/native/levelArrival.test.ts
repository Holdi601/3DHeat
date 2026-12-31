import { describe, expect, it } from 'vitest';
import { ARRIVAL_WAIT_MS, LevelArrival } from './levelArrival';

describe('a level on its way to the app\'s view', () => {
  it('is pending from the first byte sent until the viewport is through with its last message', () => {
    const a = new LevelArrival();
    expect(a.pending({}, 0)).toBe(false);
    a.sending(); // the old level let go
    a.sending(); // the mesh
    expect(a.pending({}, 0)).toBe(true);
    a.sent(7, 10);
    a.sent(8, 20);
    expect(a.pending({ levelDone: 7 }, 30)).toBe(true);
    expect(a.pending({ levelDone: 8 }, 40)).toBe(false);
    expect(a.pending({ levelDone: 8 }, 50)).toBe(false);
  });

  it('while slabs of a big level are still to be shown', () => {
    const a = new LevelArrival();
    a.sending();
    a.sent(3, 0);
    expect(a.pending({ levelDone: 3, levelRevealing: true }, 1)).toBe(true);
    expect(a.pending({ levelDone: 3, levelRevealing: false }, 2)).toBe(false);
  });

  it('a message given up is not waited for, nor one the viewport never names', () => {
    const a = new LevelArrival();
    a.sending();
    a.sent(null, 0);
    expect(a.pending({}, 1)).toBe(false);
    a.sending();
    a.sent(4, 0);
    expect(a.pending({ levelDone: null }, ARRIVAL_WAIT_MS)).toBe(true);
    expect(a.pending({ levelDone: null }, ARRIVAL_WAIT_MS + 1)).toBe(false);
  });
});
