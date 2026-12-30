/**
 * What a wide load may hold on the page, and that the Match tab's work makes no whole arrays of its columns: a load of
 * 13.5 million rows once took the page to 13.4 GB, and the collector's pauses with it were 100-380 ms frames.
 * `pageMemory.perf.test.ts` measures the same by owner.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { DatasetBuilder } from './builder';
import { wideBattle } from './fixtures/wideBattles';
import { buildOverlayAsync } from '../match/overlayBuild';
import { gpuTrackStoreSliced } from '../render/gpuTracks/store';
import { endsSoon } from './despawn';
import { unitsSoon } from '../ui/replay/units';
import { hitsOf } from '../vehicle/hits';
import { aimOf } from '../figures/aim';
import { deathsOf } from './deaths';
import { firesOf } from './fires';
import { sliceFrame, sliceFrameEnd } from './slices';
import { columnBuffers, expandStats } from './packed';

const BATTLES = 3;
const ROWS = 30_000;

function until<T>(f: () => T | null | undefined): T | null {
  for (let k = 0; k < 100_000; k++) {
    sliceFrame();
    const v = f();
    sliceFrameEnd();
    if (v) return v;
  }
  return null;
}

/** Bytes a row of the buffers `d` holds that `seen` has not. */
function bytesARow(d: Dataset, seen = new Set<ArrayBufferLike>()): number {
  let n = 0;
  const add = (b: ArrayBufferLike) => {
    if (seen.has(b)) return;
    seen.add(b);
    n += b.byteLength;
  };
  for (const [k, v] of Object.entries(d)) if (k !== 'attrs' && ArrayBuffer.isView(v)) add(v.buffer);
  for (const a of d.attrs) for (const b of columnBuffers(a)) add(b);
  return n / d.count;
}

describe('the memory of a wide load', () => {
  let d: Dataset;
  let o: Dataset;
  let made: string[];
  beforeAll(async () => {
    const b = new DatasetBuilder(BATTLES * ROWS);
    for (let m = 0; m < BATTLES; m++) b.append(wideBattle(m, ROWS));
    d = b.finish('wide');
    made = [];
    expandStats.onMade = (name) => made.push(name);
    o = (await buildOverlayAsync(d, { groups: null, colour: 'team', only: null }, { worker: false, yieldToPage: async () => {} }))!;
  }, 60_000);

  it('150 columns take a third of four bytes a row each', () => {
    expect(d.attrs.length).toBeGreaterThan(150);
    // 210 B with these rows; every column whole was 667 B.
    expect(bytesARow(d)).toBeLessThan(230);
  });

  it('the figure overlay reads the loaded columns instead of holding its own', () => {
    expect(o.count).toBeGreaterThan(d.count / 2);
    const seen = new Set<ArrayBufferLike>();
    bytesARow(d, seen);
    // Its places, times, people and which row each is of; with columns of its own it was 654 B.
    expect(bytesARow(o, seen)).toBeLessThan(60);
  });

  it('nothing the Match tab works out makes a whole array of a column', () => {
    for (const x of [d, o]) {
      deathsOf(x);
      hitsOf(x);
      aimOf(x);
      firesOf(x);
      expect(until(() => unitsSoon(x))).not.toBeNull();
      expect(until(() => endsSoon(x))).not.toBeNull();
    }
    expect(until(() => gpuTrackStoreSliced(o, { maxKeys: 2 ** 28 }))).not.toBeNull();
    expandStats.onMade = null;
    expect(made).toEqual([]);
  }, 60_000);
});
