import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import type { SourceBlock } from '../data/builder';
import { DatasetBuilder } from '../data/builder';
import { buildOverlay, figuresAtLeastSteps, isOverlay, overlayGroups, runSteps } from './overlay';
import { buildOverlayAsync, pageByKeysOf } from './overlayBuild';
import { OVERLAY_PAGE_MIN_ROWS, overlayPageRows, type OverlayCoreSink } from './overlayCore';
import { GPU_TRACKS_FROM_OVERLAY } from '../render/gpuTracks/forced';

/** `n` rows of `players` players in `rounds` rounds, two teams, an events column. */
function synth(n: number, rounds = 3, players = 5): Dataset {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
  return {
    count: n,
    name: 'synthetic',
    px: Float32Array.from({ length: n }, () => rnd() * 100),
    py: Float32Array.from({ length: n }, () => rnd() * 10),
    pz: Float32Array.from({ length: n }, () => rnd() * 100),
    time: Float32Array.from({ length: n }, (_, i) => i * 0.1),
    yaw: null,
    pitch: null,
    personId: Uint32Array.from({ length: n }, () => Math.floor(rnd() * players)),
    personLabels: Array.from({ length: players }, (_, i) => `p${i}`),
    teamId: Uint16Array.from({ length: n }, () => Math.floor(rnd() * 2)),
    teamLabels: ['T', 'CT'],
    sessionId: Uint32Array.from({ length: n }, () => Math.floor(rnd() * rounds)),
    sessionLabels: Array.from({ length: rounds }, (_, i) => `r${i + 1}`),
    timeRange: [0, (n - 1) * 0.1],
    timeSorted: true,
    metresPerUnit: 0.5,
    attrs: [{ name: 'Event', kind: 'category', data: Uint32Array.from({ length: n }, (_, i) => (i % 40 === 3 ? 1 : 0)), min: 0, max: 1, categories: [' position ', 'kill'] }],
  } as unknown as Dataset;
}

/** A core in this thread: the blocks it was sent built as the page builds them, and what it was asked. */
function fakeCore(fail?: 'append' | 'finish') {
  let b: DatasetBuilder | null = null;
  const seen = { begun: 0, blocks: 0, rows: 0, finish: null as null | { rows: number; pageRows: number; byKeys: unknown }, dropped: 0 };
  const sink: OverlayCoreSink = {
    async begin() {
      seen.begun++;
    },
    append(block: SourceBlock) {
      if (fail === 'append') throw new Error('the core is gone');
      // Copied at once, as the real sink copies it into its request.
      b ??= new DatasetBuilder(block.rows);
      b.append(structuredClone(block));
      seen.blocks++;
      seen.rows += block.rows;
    },
    async room() {},
    async finish({ name, rows, pageRows, byKeys }) {
      seen.finish = { rows, pageRows, byKeys };
      if (fail === 'finish') throw new Error('no memory');
      const d = b!.finish(name);
      d.native = { handle: 42, rows, pageStep: 1, chunks: [], shared: true, onDemand: [] };
      return d;
    },
    drop() {
      seen.dropped++;
    },
  };
  return { sink, seen };
}

describe('figure overlay built by the core', () => {
  it('sends every picked row and takes the dataset the core finished as the overlay', async () => {
    const d = synth(30_000);
    const opts = { groups: [0, 2], colour: 'team' as const, only: null };
    const { sink, seen } = fakeCore();
    const o = await buildOverlayAsync(d, opts, { core: sink, worker: false, yieldToPage: async () => {} });
    const want = buildOverlay(d, opts)!;
    expect(o).not.toBeNull();
    expect(isOverlay(o)).toBe(true);
    expect(o!.native?.handle).toBe(42);
    expect(seen.begun).toBe(1);
    expect(seen.rows).toBe(want.count);
    expect(seen.finish!.rows).toBe(want.count);
    expect(o!.count).toBe(want.count);
    expect(o!.personLabels).toEqual(want.personLabels);
    // Few figures: the CPU places them, from every row.
    expect(seen.finish!.pageRows).toBe(want.count);
    expect(seen.finish!.byKeys).toBeNull();
  });

  it('falls back to the page when the core cannot build it', async () => {
    const d = synth(5_000);
    const opts = { groups: null, colour: 'group' as const, only: null };
    for (const fail of ['append', 'finish'] as const) {
      const { sink, seen } = fakeCore(fail);
      const o = await buildOverlayAsync(d, opts, { core: sink, worker: false, yieldToPage: async () => {} });
      expect(o).not.toBeNull();
      expect(o!.native).toBeUndefined();
      expect(o!.count).toBe(buildOverlay(d, opts)!.count);
      expect(seen.dropped).toBe(1);
    }
  });

  it('gives the build up when it is stopped', async () => {
    const d = synth(50_000);
    const stop = new AbortController();
    const { sink, seen } = fakeCore();
    let turns = 0;
    const o = await buildOverlayAsync(
      d,
      { groups: null, colour: 'team', only: null },
      {
        core: sink,
        worker: false,
        budgetMs: 0,
        sliceRows: 1000,
        yieldToPage: async () => {
          if (++turns === 3) stop.abort();
        },
        signal: stop.signal,
      },
    );
    expect(o).toBeNull();
    expect(seen.finish).toBeNull();
    expect(seen.dropped).toBe(1);
  });

  it('asks for a thinned copy by the keys where the GPU places the figures', async () => {
    // 400 rounds of 5 players: 2,000 figures.
    const d = synth(200_000, 400);
    const { sink, seen } = fakeCore();
    await buildOverlayAsync(d, { groups: null, colour: 'team', only: null }, { core: sink, worker: false, yieldToPage: async () => {} });
    expect(seen.finish!.rows).toBe(200_000);
    expect(seen.finish!.pageRows).toBe(overlayPageRows(200_000, 2000, null));
    // Under a million rows the page keeps them all (`OVERLAY_PAGE_MIN_ROWS`), so no keys are asked for.
    expect(seen.finish!.pageRows).toBe(200_000);
    expect(seen.finish!.byKeys).toBeNull();
  });
});

describe('figuresAtLeastSteps', () => {
  it('tells whether the overlay reaches the GPU path, as many figures as it will have', () => {
    const d = synth(60_000, 300);
    const g = overlayGroups(d)!;
    const all = { groups: null, colour: 'team' as const, only: null };
    const figures = buildOverlay(d, all)!.personLabels.length;
    expect(runSteps(figuresAtLeastSteps(d, all, g, null, figures))).toBe(true);
    expect(runSteps(figuresAtLeastSteps(d, all, g, null, figures + 1))).toBe(false);
    // Two rounds of five players cannot make 11 figures: told without a pass.
    const two = { ...all, groups: [0, 1] };
    const steps = figuresAtLeastSteps(d, two, g, null, 11);
    expect(steps.next()).toEqual({ done: true, value: false });
    const inTwo = buildOverlay(d, two)!.personLabels.length;
    expect(runSteps(figuresAtLeastSteps(d, two, g, null, inTwo))).toBe(true);
    expect(runSteps(figuresAtLeastSteps(d, two, g, null, inTwo + 1))).toBe(false);
  });
});

describe('overlayPageRows', () => {
  it('keeps every row for the CPU path and a tenth (at least a million) for the GPU path', () => {
    expect(overlayPageRows(50e6, GPU_TRACKS_FROM_OVERLAY - 1, null)).toBe(50e6);
    expect(overlayPageRows(50e6, GPU_TRACKS_FROM_OVERLAY, null)).toBe(5e6);
    expect(overlayPageRows(200e6, 3000, null)).toBe(20e6);
    expect(overlayPageRows(5e6, 3000, null)).toBe(OVERLAY_PAGE_MIN_ROWS);
    expect(overlayPageRows(500_000, 3000, null)).toBe(500_000);
    // `?gputracks=0` / the probe's `--gpu-tracks off`: the CPU draws them from every row.
    expect(overlayPageRows(50e6, 3000, false)).toBe(50e6);
    expect(overlayPageRows(50e6, 10, true)).toBe(5e6);
  });

  it('names the events column and its own-position labels for the keys', () => {
    const k = pageByKeysOf(synth(100));
    expect(k).toEqual({ units: 2, events: 'Event', own: ['position'] });
  });
});
