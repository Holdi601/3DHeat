import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Dataset } from '../../state/types';
import { sliceBudget } from '../../data/slices';

/**
 * A mission's units show within seconds of the load, whatever their models take (DCS, 2026-12-21): the tracks were
 * done only once the model worker had built every kind - 108 of them, 80 s - and until then no unit was drawn, no
 * label placed, nothing there to click. One model whose fetch hung kept them away for good.
 */
class SlowWorker {
  static all: SlowWorker[] = [];
  asked: string[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    SlowWorker.all.push(this);
  }
  postMessage(m: { kind?: string }): void {
    if (m.kind) this.asked.push(m.kind);
  }
  answer(kind: string): void {
    const mesh = { data: new Float32Array(3 * 12), count: 3 };
    this.onmessage!({ data: { kind, models: { full: mesh, coarse: null, far: null, longest: 7, air: false } } });
  }
  terminate(): void {}
}

function mission(): Dataset {
  const types = ['T-72B', 'M1A2 Abrams', 'Su-27'];
  const n = types.length * 11;
  const at = (f: (p: number, t: number) => number) => Float32Array.from({ length: n }, (_, i) => f(i % types.length, Math.floor(i / types.length)));
  return {
    id: 'm', name: 'm', count: n, px: at((p, t) => p * 100 + t * 5), py: at(() => 0), pz: at((_, t) => t * t), time: at((_, t) => t),
    personId: Uint32Array.from({ length: n }, (_, i) => i % types.length), personLabels: types.map((t, i) => `${t} #${i}`), personShared: null,
    personTeam: null, personSlot: null, teamSizes: null, sessionId: null, sessionLabels: ['m'], lifetime: null, yaw: null, pitch: null,
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 300, maxY: 1, maxZ: 100 }, timeRange: [0, 10],
    attrs: [{ name: 'unitType', kind: 'category', categories: types, data: Uint32Array.from({ length: n }, (_, i) => i % types.length), min: 0, max: 2 }],
  } as unknown as Dataset;
}

describe('units before their models', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['performance'] });
    vi.stubGlobal('Worker', SlowWorker);
    SlowWorker.all = [];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    sliceBudget.ms = Infinity;
  });

  it('are symbols after a moment, then the figures as they come; a model that never comes holds nobody up', async () => {
    const slices = await import('../../data/slices');
    const { gpuTrackStoreSliced, MODEL_PATIENCE_MS, TRACK_U32 } = await import('./store');
    slices.sliceBudget.ms = 8;
    const d = mission();
    const frames = (ms: number) => {
      let s: ReturnType<typeof gpuTrackStoreSliced>;
      for (let t = 0; t < ms; t += 16) {
        vi.advanceTimersByTime(16);
        slices.sliceFrame();
        s = gpuTrackStoreSliced(d, { maxKeys: 1e6 });
      }
      return s;
    };
    /** Tracks drawn as a figure: slot 3 names its meshes. */
    const figures = (s: ReturnType<typeof gpuTrackStoreSliced>) => Array.from({ length: s!.tracks }, (_, i) => s!.trackData[i * TRACK_U32 + 3]).filter(Boolean).length;

    expect(frames(300)).toBeUndefined();
    const first = frames(MODEL_PATIENCE_MS + 600);
    expect(first).toBeTruthy();
    expect(first!.tracks).toBe(3);
    expect(figures(first)).toBe(0);

    const w = SlowWorker.all.find((x) => x.asked.length)!;
    expect(new Set(w.asked).size).toBe(3);
    // Two of the three come: not a rebuild a model, but both within the next ten seconds or so.
    w.answer(w.asked[0]);
    w.answer(w.asked[1]);
    expect(frames(1000)).toBe(first);
    const second = frames(12_000);
    expect(second).not.toBe(first);
    expect(figures(second)).toBe(2);
    // The last one: at once.
    w.answer(w.asked[2]);
    const third = frames(1000);
    expect(figures(third)).toBe(3);
    expect(frames(20_000)).toBe(third);
  });
});
