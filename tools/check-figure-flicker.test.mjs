import { describe, expect, it } from 'vitest';
import { dips, gpuShort } from './check-figure-flicker.mjs';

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

  it('fails figures placed by the GPU that draw far fewer pixels than those placed by the CPU (the app, 2026-12-22)', () => {
    // The app's gate: 37 pixels to 30,000 was only "not judged", 676 to 30,000 even "ok".
    expect(gpuShort({ on: { still: 37, orbit: 35 }, off: { still: 29419, orbit: 31031 } })).toEqual(['still', 'orbit']);
    expect(gpuShort({ on: { still: 676 }, off: { still: 30052 } })).toEqual(['still']);
    // Before: 23,000 to 30,000, the same figures.
    expect(gpuShort({ on: { still: 22936, pause: 24000 }, off: { still: 29647, pause: 30000 } })).toEqual([]);
    // A GPU picture not read back while the CPU's was: short too.
    expect(gpuShort({ on: { still: -1 }, off: { still: 30000 } })).toEqual(['still']);
  });

  it('leaves the comparison out where the CPU drew too few to judge or only one side ran', () => {
    expect(gpuShort({ on: { still: 10 }, off: { still: 150 } })).toEqual([]);
    expect(gpuShort({ off: { still: 30000 } })).toEqual([]);
    expect(gpuShort({ on: { still: 37 } })).toEqual([]);
  });
});
