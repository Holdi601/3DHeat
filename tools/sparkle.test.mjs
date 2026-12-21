import { describe, expect, it } from 'vitest';
import { sparkle } from './sparkle.mjs';

const W = 64;
const H = 16;
/** A picture from a grey per pixel. */
const frame = (at) => Uint8Array.from({ length: W * H * 4 }, (_, i) => (i % 4 === 3 ? 255 : at((i >> 2) % W, Math.floor((i >> 2) / W))));

describe('flicker under motion', () => {
  it('is none for a still picture and for an edge that goes past', () => {
    const edge = (x0) => frame((x) => (x < x0 ? 200 : 40));
    expect(sparkle(edge(30), edge(30), edge(30))).toBe(0);
    expect(sparkle(edge(30), edge(31), edge(32))).toBe(0);
  });

  it('is what a pattern of dots does as the wall behind it moves', () => {
    // Every second pixel left out, the wall and its shade going on by one pixel a frame.
    const dots = (shift) => frame((x, y) => ((x + y + shift) % 2 ? 0 : 160));
    expect(sparkle(dots(0), dots(1), dots(2))).toBeGreaterThan(0.9);
  });

  it('forgives noise under the step it is asked for', () => {
    const noise = (d) => frame((x) => 100 + ((x + d) % 2) * 10);
    expect(sparkle(noise(0), noise(1), noise(2))).toBe(0);
    expect(sparkle(noise(0), noise(1), noise(2), 5)).toBeGreaterThan(0.9);
  });
});
