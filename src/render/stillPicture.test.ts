import { describe, expect, it } from 'vitest';
import { AGAIN_FRAMES, EVERY_MS, SETTLE_FRAMES, StillPicture } from './stillPicture';

const MS = 1000 / 60;
/** `n` idle frames from `at` on: which of them were drawn. */
const idle = (s: StillPicture, n: number, at = 0) => Array.from({ length: n }, (_, i) => !s.rests(at + i * MS, true));
const settled = () => {
  const s = new StillPicture();
  expect(idle(s, SETTLE_FRAMES + 1).filter(Boolean)).toHaveLength(SETTLE_FRAMES);
  return s;
};

describe('a still picture', () => {
  it('is drawn for a while, then only every other second, a few frames each time', () => {
    const s = settled();
    const minute = idle(s, 3600, 10_000);
    const drawn = minute.filter(Boolean).length;
    expect(drawn).toBeLessThanOrEqual((60_000 / EVERY_MS + 1) * AGAIN_FRAMES);
    // Never longer than that without a frame: what faded once came of a canvas nobody drew to.
    let gap = 0;
    let longest = 0;
    for (const d of minute) longest = Math.max(longest, (gap = d ? 0 : gap + 1));
    expect(longest * MS).toBeLessThanOrEqual(EVERY_MS + MS);
  });

  it('is drawn at once when anything changes, and settles again', () => {
    const s = settled();
    expect(s.rests(1000, false)).toBe(false);
    expect(idle(s, SETTLE_FRAMES, 1016).every(Boolean)).toBe(true);
    expect(s.rests(1016 + SETTLE_FRAMES * MS, true)).toBe(true);
  });

  it('is drawn again when the window comes back, gets the focus or another size, or the context was lost', () => {
    const doc = new EventTarget();
    const win = Object.assign(new EventTarget(), { document: doc });
    const canvas = new EventTarget();
    for (const [at, name] of [[win, 'focus'], [win, 'blur'], [win, 'resize'], [win, 'pageshow'], [doc, 'visibilitychange'], [doc, 'fullscreenchange'], [canvas, 'webglcontextlost'], [canvas, 'webglcontextrestored']] as const) {
      const s = settled();
      s.watch(win as unknown as Window, canvas as unknown as HTMLCanvasElement);
      expect(s.rests(600, true), name).toBe(true);
      at.dispatchEvent(new Event(name));
      expect(s.rests(616, true), name).toBe(false);
      s.dispose();
      idle(s, SETTLE_FRAMES, 632);
      at.dispatchEvent(new Event(name));
      expect(s.rests(632 + SETTLE_FRAMES * MS, true), name).toBe(true);
    }
  });
});
