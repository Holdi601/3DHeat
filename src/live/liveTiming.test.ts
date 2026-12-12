/** The live view's pace: how often it rebuilds, how far behind the newest row it plays, where the map picture goes. */

import { describe, expect, it } from 'vitest';
import { delayFor, liveEdge, mapImageLevel, MAX_PERIOD_MS, MIN_DELAY_S, MIN_PERIOD_MS, periodFor } from './live';
import type { LiveSessionInfo } from './protocol';

describe('live pace', () => {
  it('rebuilds at most a third of the time, within bounds', () => {
    expect(periodFor(10)).toBe(MIN_PERIOD_MS);
    expect(periodFor(200)).toBe(600);
    expect(periodFor(60_000)).toBe(MAX_PERIOD_MS);
  });

  it('plays far enough behind that the next dataset is in before the playhead gets there', () => {
    expect(delayFor(250, 50, 100)).toBe(MIN_DELAY_S);
    // A slow build: behind by the period, the build and the jitter, and a quarter second more.
    expect(delayFor(3000, 1000, 100)).toBeCloseTo(4.35, 6);
    // A session's member: the relay adds its time.
    expect(delayFor(600, 200, 1600)).toBeGreaterThan(delayFor(600, 200, 100) + 1.4);
  });

  it('the live edge moves on with the clock from when the newest row was in hand', () => {
    expect(liveEdge(100, 5000, 5000)).toBe(100);
    expect(liveEdge(100, 5000, 7500)).toBe(102.5);
    expect(liveEdge(100, 5000, 4000)).toBe(100);
  });
});

describe('the map picture', () => {
  const info = (flipZ: boolean): LiveSessionInfo => ({
    id: 'W/1',
    game: 'War Thunder',
    adapter: 'warthunder-webmap',
    source: 'the web map',
    multiplayer: true,
    started: 0,
    hints: { axes: { flipX: false, flipZ, scale: 1 } },
    meta: {},
    geo: null,
    mapImage: true,
  });
  const bitmap = { width: 1024, height: 512 } as ImageBitmap;

  for (const flipZ of [false, true]) {
    it(`its top edge is north (north ${flipZ ? '-z' : '+z'})`, () => {
      const l = mapImageLevel(bitmap, info(flipZ), [-2000, -1000], [2000, 1000], 5);
      const [a, b] = l.anchors;
      // The top-left pixel is the west and north corner; the bottom-right the east and south one.
      expect(a).toMatchObject({ px: 0, py: 0, worldX: -2000, worldZ: flipZ ? -1000 : 1000 });
      expect(b).toMatchObject({ px: 1024, py: 512, worldX: 2000, worldZ: flipZ ? 1000 : -1000 });
      expect(l.elevation).toBe(5);
    });
  }
});
