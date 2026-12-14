import { describe, expect, it } from 'vitest';
import { dips } from './check-figure-flicker.mjs';

describe('figure flicker gate', () => {
  it('passes figures that move smoothly', () => {
    const counts = Array.from({ length: 120 }, (_, i) => Math.round(5000 + 800 * Math.sin(i / 9)));
    expect(dips(counts)).toEqual([]);
  });

  it('fails a frame where the figures went and came back', () => {
    const counts = Array.from({ length: 60 }, () => 4000);
    counts[20] = 0;
    counts[41] = 1500;
    expect(dips(counts)).toEqual([20, 41]);
  });

  it('fails figures gone for a few frames, at the first of them', () => {
    const counts = Array.from({ length: 60 }, () => 4000);
    for (let i = 30; i < 33; i++) counts[i] = 0;
    expect(dips(counts)).toContain(30);
  });

  it('does not judge frames around a picture that was not read back, or a view with too few figures', () => {
    expect(dips([4000, -1, 4000, 4000, 4000])).toEqual([]);
    expect(dips([150, 0, 150, 150, 150])).toEqual([]);
  });

  it('fails figures gone for a third of a second after a dataset was sent again (the app, 2026-12-14)', () => {
    const counts = [...Array.from({ length: 60 }, () => 24000), ...Array.from({ length: 20 }, () => 356), ...Array.from({ length: 40 }, () => 10500)];
    expect(dips(counts)).toEqual([60]);
  });

  it('passes a count that steps down and stays (the playhead elsewhere, figures bunched)', () => {
    const counts = [...Array.from({ length: 60 }, () => 24000), ...Array.from({ length: 60 }, (_, i) => 8300 + i * 40)];
    expect(dips(counts)).toEqual([]);
  });

  it('passes figures that leave the view for good', () => {
    const counts = [...Array.from({ length: 30 }, () => 3000), ...Array.from({ length: 30 }, () => 0)];
    expect(dips(counts)).toEqual([]);
  });
});
