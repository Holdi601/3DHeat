import { describe, expect, it } from 'vitest';
import { BARS_DEAD_BAND } from './exposure';
import { ExposureFollower } from './exposureFollow';

/** Run frames until a reading is due; the frame count it took, and the generation. */
function settle(f: ExposureFollower, limit = 100): { frames: number; generation: number | null } {
  for (let i = 1; i <= limit; i++) {
    const g = f.frame(false, true);
    if (g !== null) return { frames: i, generation: g };
  }
  return { frames: limit, generation: null };
}

describe('auto-exposure that follows the view', () => {
  it('meters once the camera has been still for the settle frames, and only then', () => {
    const f = new ExposureFollower({ settleFrames: 5 });
    // A still camera from the start: nothing to re-meter.
    expect(settle(f, 20).generation).toBeNull();
    expect(f.frame(true, true)).toBeNull();
    expect(settle(f).frames).toBe(5);
    // Once per rest, not every frame after it.
    expect(settle(f, 20).generation).toBeNull();
  });

  it('keeps waiting while the camera keeps moving', () => {
    const f = new ExposureFollower({ settleFrames: 5 });
    for (let i = 0; i < 50; i++) expect(f.frame(i % 3 === 0, true)).toBeNull();
  });

  it('ignores a reading inside the dead band', () => {
    const f = new ExposureFollower({ settleFrames: 1, deadBand: 1.35 });
    f.frame(true, true);
    const g = f.frame(false, true)!;
    expect(f.propose(g, 100, 120, 0)).toBe(false);
    expect(f.propose(g, 100, 80, 0)).toBe(false);
    expect(f.value(0)).toBeNull();
  });

  it('glides to a new value in log space, and stops there', () => {
    const f = new ExposureFollower({ settleFrames: 1, glideMs: 400 });
    f.frame(true, true);
    const g = f.frame(false, true)!;
    // Zoomed into a sparse region: a tenth of the far view's saturation.
    expect(f.propose(g, 1000, 100, 0)).toBe(true);
    expect(f.value(0)).toBeCloseTo(1000);
    // Halfway in time is halfway in the logarithm: the geometric mean.
    expect(f.value(200)).toBeCloseTo(Math.sqrt(1000 * 100));
    expect(f.value(400)).toBeCloseTo(100);
    expect(f.value(500)).toBeNull();
  });

  it('discards a reading taken before the camera moved again', () => {
    const f = new ExposureFollower({ settleFrames: 1 });
    f.frame(true, true);
    const g = f.frame(false, true)!;
    f.frame(true, true);
    expect(f.propose(g, 1000, 10, 0)).toBe(false);
  });

  it('does nothing while locked, and drops a glide when locked', () => {
    const f = new ExposureFollower({ settleFrames: 1 });
    expect(f.frame(true, false)).toBeNull();
    expect(f.frame(false, false)).toBeNull();
    f.frame(true, true);
    const g = f.frame(false, true)!;
    f.propose(g, 1000, 10, 0);
    f.frame(false, false);
    expect(f.value(100)).toBeNull();
  });

  it('meters again once the rows counted leave the dead band, with the camera still', () => {
    // Half a minute of a match, then all of it: 15 times the heat on the old scale was one white blob.
    const f = new ExposureFollower({ settleFrames: 3 });
    for (let i = 0; i < 20; i++) expect(f.frame(false, true, 30_000)).toBeNull();
    const due = [];
    for (let i = 0; i < 20; i++) due.push(f.frame(false, true, 450_000));
    expect(due.filter((g) => g !== null)).toHaveLength(1);
    expect(f.propose(due.find((g) => g !== null)!, 100, 1500, 0)).toBe(true);
    // A few per cent more or less, a sliding window's: nothing.
    for (let i = 0; i < 50; i++) expect(f.frame(false, true, 450_000 * (1 + 0.1 * Math.sin(i)))).toBeNull();
  });

  it('keeps up with a match played from its start, a reading for each third more', () => {
    const f = new ExposureFollower({ settleFrames: 3 });
    let readings = 0;
    let shown = 1;
    let worst = 1;
    for (let i = 0; i < 6000; i++) {
      const rows = 100 + i * 80;
      const g = f.frame(false, true, rows);
      if (g !== null) {
        readings++;
        f.propose(g, shown, rows, i * 16);
      }
      shown = f.value(i * 16) ?? shown;
      if (i > 600) worst = Math.max(worst, rows / shown);
    }
    expect(readings).toBeLessThan(40);
    // The whole time within two of the dead bands of the heat there is.
    expect(worst).toBeLessThan(1.35 * 1.35);
  });

  it('leaves the rows alone while the scale is locked, and starts from them when unlocked', () => {
    const f = new ExposureFollower({ settleFrames: 1 });
    f.frame(false, true, 1000);
    f.frame(false, false, 1000);
    for (let i = 0; i < 5; i++) expect(f.frame(false, true, 90_000)).toBeNull();
  });

  it('takes a small change of a reading that does not vary with the view (bars)', () => {
    const f = new ExposureFollower({ settleFrames: 1 });
    f.frame(true, true);
    const g = f.frame(false, true)!;
    expect(f.propose(g, 100, 130, 0)).toBe(false);
    expect(f.propose(g, 100, 100.5, 0, BARS_DEAD_BAND)).toBe(false);
    expect(f.propose(g, 100, 130, 0, BARS_DEAD_BAND)).toBe(true);
  });
});
