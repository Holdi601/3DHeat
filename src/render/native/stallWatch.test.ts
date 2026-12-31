import { describe, expect, it } from 'vitest';
import { StallWatch } from './stallWatch';

// FB12-R1: the viewport's thread stopped drawing without a word and the picture froze for good.
describe('StallWatch', () => {
  it('calls a viewport stalled when frames go out and nothing is drawn', () => {
    const w = new StallWatch(1000);
    w.sent(0, false);
    w.answered(1, 1);
    w.sent(100, false);
    w.answered(1, 2);
    expect(w.stalled(900, false)).toBeNull();
    w.sent(1000, false);
    w.answered(1, 3);
    expect(w.stalled(1200, false)).toMatch(/drew nothing/);
  });

  it('not while it keeps drawing, nor while hidden, nor while the page sends nothing', () => {
    const w = new StallWatch(1000);
    let seq = 0;
    for (let t = 0; t < 5000; t += 16) {
      w.sent(t, false);
      seq++;
      w.answered(seq - 1, seq); // one frame behind, but moving
      expect(w.stalled(t, false)).toBeNull();
    }
    const h = new StallWatch(1000);
    h.sent(0, true);
    h.answered(5, 6);
    expect(h.stalled(9000, true)).toBeNull();
    expect(h.stalled(9000, false)).toBeNull();
    // Idle page: the last frame drawn, nothing waiting.
    const i = new StallWatch(1000);
    i.sent(0, false);
    i.answered(1, 1);
    expect(i.stalled(60_000, false)).toBeNull();
  });

  it('not after the page itself stood still, but once it runs again and still nothing is drawn', () => {
    const w = new StallWatch(25_000);
    let seq = 0;
    let t = 0;
    const frame = (drawn: number) => {
      const why = w.stalled(t, false);
      w.sent(t, false);
      seq++;
      if (drawn >= 0) w.answered(drawn, seq);
      return why;
    };
    for (; t < 1000; t += 16) frame(seq);
    // A calculation of 34 s on the page: the answer to the last frame waits in the queue behind the next frame.
    frame(-1);
    t += 34_000;
    expect(frame(seq)).toBeNull();
    // From here on the viewport really draws nothing.
    const stuck = seq;
    let why: string | null = null;
    for (const end = t + 40_000; t < end && !why; t += 16) why = frame(stuck);
    expect(why).toMatch(/drew nothing for 25 s/);
  });
});
