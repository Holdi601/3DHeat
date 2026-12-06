import { describe, expect, it } from 'vitest';
import { applyLive, clearLive, endLive, liveBoardActive, noteLive, setLiveClock } from './live';
import type { BoardPose } from './plan';

const doc = (x: number) => new Map<string, BoardPose>([['f1', { x, y: 0, z: 0, yaw: 0 } as BoardPose]]);

describe('a figure another member drags', () => {
  it('glides between the frames of the drag (five a second), at about its speed', () => {
    clearLive();
    const xs: number[] = [];
    let sent = -1;
    for (let f = 0; f <= 150; f++) {
      const now = 1000 + f * (1000 / 60);
      const frame = Math.floor((now - 1000) / 200);
      if (frame !== sent) {
        sent = frame;
        // 10 m/s along x.
        noteLive(0, [{ id: 'f1', x: frame * 2, y: 0, z: 0, yaw: 0 }], now);
      }
      const p = doc(0);
      applyLive(p, 0, now);
      xs.push(p.get('f1')!.x);
    }
    const steps = xs.slice(40).map((x, i) => x - xs[39 + i]);
    const mean = steps.reduce((a, b) => a + b, 0) / steps.length;
    expect(mean).toBeGreaterThan(0.12);
    expect(mean).toBeLessThan(0.22);
    expect(Math.min(...steps)).toBeGreaterThan(0);
    expect(Math.max(...steps)).toBeLessThan(mean * 3);
  });

  it('keeps its pace when frames are held up on the way and come together (they say when they were taken)', () => {
    clearLive();
    // The server's clock is this viewer's plus 5 s.
    let local = 0;
    setLiveClock(() => local + 5000);
    // 10 m/s along x, a frame every 200 ms, each 100 ms on the way; frames 6 and 7 held up until frame 8 comes.
    const arrive = (k: number) => (k === 6 || k === 7 ? 8 : k) * 200 + 100;
    const xs: number[] = [];
    let next = 0;
    for (let f = 0; f <= 150; f++) {
      const now = 1000 + f * (1000 / 60);
      local = now;
      while (next <= 12 && 1000 + arrive(next) <= now) {
        if (next !== 6 && next !== 7) {
          // What came now (a held one comes with the next, in order).
          for (const k of next === 8 ? [6, 7, 8] : [next]) noteLive(0, [{ id: 'f1', x: k * 2, y: 0, z: 0, yaw: 0 }], now, 6000 + k * 200);
        }
        next++;
      }
      const p = doc(0);
      applyLive(p, 0, now);
      xs.push(p.get('f1')!.x);
    }
    // While the drag goes on (up to the last frame's time): moving all the time, never far faster than it went.
    const steps = xs.slice(40, 140).map((x, i) => x - xs[39 + i]);
    const mean = steps.reduce((a, b) => a + b, 0) / steps.length;
    expect(mean).toBeGreaterThan(0.12);
    expect(mean).toBeLessThan(0.22);
    expect(Math.min(...steps)).toBeGreaterThan(mean * 0.3);
    expect(Math.max(...steps)).toBeLessThan(mean * 2);
    setLiveClock(null);
  });

  it('stays where it was let go until the document has it there, then is the document again', () => {
    clearLive();
    noteLive(0, [{ id: 'f1', x: 50, y: 0, z: 0, yaw: 0 }], 0);
    endLive(['f1'], 10);
    // The document still has it at its old place: shown at the new one.
    for (let t = 20; t < 1000; t += 16) applyLive(doc(0), 0, t);
    const p = doc(0);
    applyLive(p, 0, 1000);
    expect(p.get('f1')!.x).toBeCloseTo(50, 1);
    // The document caught up: the figure is the document's again.
    applyLive(doc(50), 0, 1016);
    expect(liveBoardActive()).toBe(false);
  });
});
