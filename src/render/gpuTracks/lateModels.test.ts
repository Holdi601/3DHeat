import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Dataset } from '../../state/types';
import { sliceBudget } from '../../data/slices';

/**
 * A mission's units show within seconds of the load, whatever their models take (DCS, 2026-12-21): the tracks were
 * done only once the model worker had built every kind - 108 of them, 80 s - and until then no unit was drawn, no
 * label placed, nothing there to click. One model whose fetch hung kept them away for good.
 */
let workerCount = 2;
/** The kinds the workers were asked for, in order, and an answer from the one asked. */
const askedAll = () => SlowWorker.all.flatMap((x) => x.asked);
const answer = (kind: string) => SlowWorker.all.find((x) => x.asked.includes(kind))!.answer(kind);

class SlowWorker {
  static all: SlowWorker[] = [];
  /** The store's `takeModelAnswers`: an answer is taken in by the next frame, here at once. */
  static take: (ms: number) => number = () => 0;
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
    SlowWorker.take(Infinity);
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
    vi.stubGlobal('localStorage', { getItem: (k: string) => (k === 'heat3d.modelWorkers' ? String(workerCount) : null) });
    SlowWorker.all = [];
    workerCount = 2;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    sliceBudget.ms = Infinity;
  });

  it('are symbols after a moment, then the figures as they come; a model that never comes holds nobody up', async () => {
    const slices = await import('../../data/slices');
    const { gpuTrackStoreSliced, MODEL_PATIENCE_MS, TRACK_U32, sameRows, takeModelAnswers } = await import('./store');
    SlowWorker.take = takeModelAnswers;
    const { dartIndex } = await import('../symbols/darts');
    const { Domain } = await import('../../figures/symbolClass');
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

    const asked = askedAll();
    expect(new Set(asked).size).toBe(3);
    // Two of the three come: not a table a model, but both within the next seconds, into the store that is there -
    // its keys, attitudes and events the same arrays (built whole again, 43 battles together took 40 s a time).
    answer(asked[0]);
    answer(asked[1]);
    const second = frames(3000);
    expect(second).not.toBe(first);
    expect(figures(second)).toBe(2);
    expect(figures(first)).toBe(0);
    expect(sameRows(first!, second!)).toBe(true);
    // The room each mesh's run gets is what its tracks need: two figures of their own, one dart left.
    const need = new Uint32Array(second!.meshes.length);
    for (let i = 0; i < second!.tracks; i++) {
      const o = i * TRACK_U32;
      const [m, far, dom] = [second!.trackData[o + 3], second!.trackData[o + 6] & 0xffff, (second!.trackData[o + 15] >>> 16) & 15];
      if (m) for (const x of new Set([m & 0xffff, m >>> 16, far])) need[x]++;
      need[dartIndex(dom)]++;
    }
    expect([...second!.meshTracks]).toEqual([...need]);
    // Its kind is known before its model: an aircraft's stand-in is an aircraft's.
    const air = (s: typeof first) => Array.from({ length: 3 }, (_, i) => (s!.trackData[i * TRACK_U32 + 15] >>> 16) & 15);
    expect(air(first)).toEqual(air(second));
    expect(air(first)[2]).toBe(Domain.Air);
    // The last one: at once.
    answer(asked[2]);
    const third = frames(1000);
    expect(figures(third)).toBe(3);
    expect(sameRows(first!, third!)).toBe(true);
    expect(frames(20_000)).toBe(third);
  });

  it('people whose model comes late walk and take their stances all the same, on their ring', async () => {
    // A busy computer (the app's figure check, 2026-12-31): the soldiers' model came after the store was built, so no
    // key said how they stand, and they stood stiff with no ring under them until the match was loaded again.
    const slices = await import('../../data/slices');
    const { gpuTrackStore, gpuTrackStoreSliced, FLAG_AIM, FLAG_PERSON, MODEL_PATIENCE_MS, RING_MESH, TRACK_U32, sameRows, takeModelAnswers } = await import('./store');
    const { coreTracksRequest } = await import('./coreKeys');
    const { personInstance } = await import('./people');
    const { emptyPose, evaluateTrack } = await import('./evaluate');
    const { personMeshes, trackRuns } = await import('./gpuLayout');
    const { FigureReplay } = await import('../../figures/replay');
    const { meshOf } = await import('../../figures/instances');
    /** The kind's real models, as the worker answers them. */
    const models = (kind: string) => {
      const t = new FigureReplay().templateOf(kind)!;
      const m = (x: typeof t | undefined) => (x ? { ...meshOf(x), data: meshOf(x).data.slice() } : null);
      return { full: m(t), coarse: m(t.coarse?.()), far: m(t.far?.()), longest: Math.max(t.max[0] - t.min[0], t.max[1] - t.min[1], t.max[2] - t.min[2]), air: false };
    };
    SlowWorker.take = takeModelAnswers;
    slices.sliceBudget.ms = 8;
    const squad = (id: string): Dataset => {
      const persons = 4;
      const n = persons * 81;
      const at = (f: (p: number, t: number) => number) => Float32Array.from({ length: n }, (_, i) => f(i % persons, Math.floor(i / persons) / 8));
      const cat = (name: string, categories: string[], f: (p: number, t: number) => number) => ({ name, kind: 'category', categories, data: Uint32Array.from(at(f)), min: 0, max: categories.length - 1 });
      return {
        ...mission(), id, count: n, px: at((p, t) => p * 100 + (p === 3 ? 0 : (1 + p) * t)), py: at(() => 0), pz: at(() => 0), time: at((_, t) => t), yaw: at(() => Math.PI / 2),
        personId: Uint32Array.from({ length: n }, (_, i) => i % persons), personLabels: ['a', 'b', 'c', 'truck'],
        attrs: [cat('kind', ['soldier', 'truck'], (p) => (p === 3 ? 1 : 0)), cat('stance', ['stand', 'crouch'], (p, t) => (p === 1 && t > 4 ? 1 : 0))],
      } as unknown as Dataset;
    };
    // The same people with their models there from the start: what they should look like.
    const whole = gpuTrackStore(squad('whole'), { maxKeys: 1e6 })!;
    const d = squad('late');
    const frames = (ms: number) => {
      let s: ReturnType<typeof gpuTrackStoreSliced>;
      for (let t = 0; t < ms; t += 16) {
        vi.advanceTimersByTime(16);
        slices.sliceFrame();
        s = gpuTrackStoreSliced(d, { maxKeys: 1e6 });
      }
      return s!;
    };
    const first = frames(MODEL_PATIENCE_MS + 2000);
    expect(first).toBeTruthy();
    // Nothing drawn as a person yet: no ring's room, no mesh; the core is asked for their words too.
    expect(personMeshes(first)).toEqual([]);
    expect(trackRuns(first, 1e9).runRoom[RING_MESH]).toBe(0);
    expect(coreTracksRequest(d, 1e6, first).people?.legs.map((v) => v > 0.5 && v < 1.5)).toEqual([true, true, true, false]);
    for (const kind of new Set(askedAll())) SlowWorker.all.find((x) => x.asked.includes(kind))!.onmessage!({ data: { kind, models: models(kind) } });
    takeModelAnswers(Infinity);
    const late = frames(4000);
    // Not one key sent again.
    expect(sameRows(first, late)).toBe(true);
    const flags = (s: typeof late, i: number) => s.trackData[i * TRACK_U32 + 5] & (FLAG_PERSON | FLAG_AIM);
    const pose = emptyPose();
    const [a, b] = [[0, 0, 0], [0, 0, 0]];
    for (let i = 0; i < late.tracks; i++) {
      expect(late.trackData[i * TRACK_U32 + 3], `track ${i} has its model`).toBeGreaterThan(0);
      expect(flags(late, i), `track ${i}`).toBe(flags(whole, i));
      if (late.personOf[i] === 3) continue;
      for (const t of [2, 6, 8]) {
        expect(evaluateTrack(late, i, t, Infinity, pose)).toBe(true);
        personInstance(late, i, t, pose, 1, NaN, a);
        personInstance(whole, i, t, pose, 1, NaN, b);
        // Speed, lean, arms and stance the same; the stride a little further on or back.
        expect(Math.floor(a[0])).toBe(Math.floor(b[0]));
        expect(a.slice(1)).toEqual(b.slice(1));
      }
    }
    expect(personMeshes(late).length).toBeGreaterThan(0);
    expect(trackRuns(late, 1e9).runRoom[RING_MESH]).toBe(3);
  });

  it('come for the units alive in the view first, a few workers side by side', async () => {
    workerCount = 1;
    const slices = await import('../../data/slices');
    const { gpuTrackStoreSliced, prioritiseLateKinds, kindModelsState, MODEL_PATIENCE_MS, takeModelAnswers } = await import('./store');
    SlowWorker.take = takeModelAnswers;
    slices.sliceBudget.ms = 8;
    // Five kinds; the last one's units only from 20 s on, the others gone by 10 s.
    const types = ['T-72B', 'M1A2 Abrams', 'Su-27', 'Leopard 2A4', 'F-16C'];
    const per = 11;
    const n = types.length * per;
    const kindOf = (i: number) => i % types.length;
    const timeOf = (i: number) => (kindOf(i) === 4 ? 20 : 0) + Math.floor(i / types.length);
    const d = {
      ...mission(),
      count: n,
      px: Float32Array.from({ length: n }, (_, i) => kindOf(i) * 100 + timeOf(i)),
      py: new Float32Array(n),
      pz: Float32Array.from({ length: n }, (_, i) => timeOf(i)),
      time: Float32Array.from({ length: n }, (_, i) => timeOf(i)),
      personId: Uint32Array.from({ length: n }, (_, i) => kindOf(i)),
      personLabels: types.map((t, i) => `${t} #${i}`),
      timeRange: [0, 30],
      attrs: [{ name: 'unitType', kind: 'category', categories: types, data: Uint32Array.from({ length: n }, (_, i) => kindOf(i)), min: 0, max: 4 }],
    } as unknown as Dataset;
    let s: ReturnType<typeof gpuTrackStoreSliced>;
    for (let t = 0; t < MODEL_PATIENCE_MS + 3000 && !s; t += 16) {
      vi.advanceTimersByTime(16);
      slices.sliceFrame();
      s = gpuTrackStoreSliced(d, { maxKeys: 1e6 });
    }
    expect(s!).toBeTruthy();
    // One worker, two kinds on it at once, three waiting.
    expect(SlowWorker.all).toHaveLength(1);
    expect(askedAll()).toHaveLength(2);
    expect(kindModelsState().queued).toBe(3);
    // The view is at 25 s: the F-16's units are the ones alive, so it is asked next, before those asked earlier.
    prioritiseLateKinds(s!, 25, null);
    answer(askedAll()[0]);
    const third = askedAll()[2];
    expect(third).toMatch(/f-?16|f16/i);
  });

  it('are taken in a little each frame, and a kind a worker had no memory for is asked again of fewer workers', async () => {
    // Fourteen workers' answers in one task cost the frame they landed in, and fourteen workers met the page's array
    // wall: 39 of 376 kinds never came (43 War Thunder battles, 2026-12-22).
    workerCount = 4;
    const slices = await import('../../data/slices');
    const { gpuTrackStoreSliced, kindModelsState, takeModelAnswers } = await import('./store');
    SlowWorker.take = takeModelAnswers;
    slices.sliceBudget.ms = 8;
    const d = mission();
    for (let t = 0; t < 2000 && askedAll().length < 3; t += 16) {
      vi.advanceTimersByTime(16);
      slices.sliceFrame();
      gpuTrackStoreSliced(d, { maxKeys: 1e6 });
    }
    expect(askedAll()).toHaveLength(3);
    const [a, b, c] = askedAll();
    const worker = (k: string) => SlowWorker.all.find((x) => x.asked.includes(k))!;
    const mesh = { data: new Float32Array(3 * 12), count: 3 };
    // Back, but not taken in by the message: by the next frame.
    worker(a).onmessage!({ data: { kind: a, models: { full: mesh, coarse: null, far: null, longest: 7, air: false } } });
    expect(kindModelsState()).toMatchObject({ waitingAnswers: 1, back: 0 });
    expect(takeModelAnswers(0)).toBe(1);
    expect(kindModelsState()).toMatchObject({ waitingAnswers: 0, back: 1 });
    // No memory in the worker: half as many workers, the kind asked again, not given up.
    worker(b).onmessage!({ data: { kind: b, models: null, error: 'RangeError: Array buffer allocation failed' } });
    takeModelAnswers(Infinity);
    expect(kindModelsState()).toMatchObject({ back: 1, maxWorkers: 2, shrunk: 1 });
    expect(askedAll().filter((k) => k === b)).toHaveLength(2);
    // All back: one worker kept, the others let go with their pack data.
    answer(b);
    answer(c);
    expect(kindModelsState()).toMatchObject({ back: 3, queued: 0, workers: 1 });
  });

  it('are fewer where the frames get slow while they build', async () => {
    // Five workers kept the page's collector busy 4 of 10 s at 43 War Thunder battles: frames of 120 to 150 ms.
    workerCount = 4;
    const slices = await import('../../data/slices');
    const { gpuTrackStoreSliced, kindModelsState, noteModelFrame } = await import('./store');
    slices.sliceBudget.ms = 8;
    const d = mission();
    for (let t = 0; t < 2000 && askedAll().length < 3; t += 16) {
      vi.advanceTimersByTime(16);
      slices.sliceFrame();
      gpuTrackStoreSliced(d, { maxKeys: 1e6 });
    }
    expect(kindModelsState().maxWorkers).toBe(4);
    // Smooth frames: as many as there were.
    for (let t = 0; t < 1000; t += 16) noteModelFrame(10_000 + t);
    expect(kindModelsState().maxWorkers).toBe(4);
    // Three frames past 50 ms within two seconds: half as many.
    for (const t of [11_100, 11_200, 11_300]) noteModelFrame(t);
    expect(kindModelsState()).toMatchObject({ maxWorkers: 2, shrunk: 1 });
  });

  it('start as one, one more while the frames stay smooth, half as many and a pause where they do not', async () => {
    // A faster fill is not worth a dropped frame (43 War Thunder battles, 2026-12-22).
    workerCount = 0;
    vi.stubGlobal('navigator', { hardwareConcurrency: 16 });
    const slices = await import('../../data/slices');
    const { gpuTrackStoreSliced, kindModelsState, noteModelFrame, GROW_AFTER_MS, HOLD_MS } = await import('./store');
    slices.sliceBudget.ms = 8;
    const types = Array.from({ length: 12 }, (_, i) => ['T-72B', 'M1A2 Abrams', 'Su-27', 'Leopard 2A4', 'F-16C', 'T-80U', 'BMP-2', 'Mi-24P', 'Su-25', 'MiG-29A', 'F-15C', 'A-10C'][i]);
    const n = types.length * 4;
    const d = {
      ...mission(),
      count: n,
      px: Float32Array.from({ length: n }, (_, i) => (i % 12) * 100),
      py: new Float32Array(n),
      pz: Float32Array.from({ length: n }, (_, i) => Math.floor(i / 12)),
      time: Float32Array.from({ length: n }, (_, i) => Math.floor(i / 12)),
      personId: Uint32Array.from({ length: n }, (_, i) => i % 12),
      personLabels: types.map((t, i) => `${t} #${i}`),
      attrs: [{ name: 'unitType', kind: 'category', categories: types, data: Uint32Array.from({ length: n }, (_, i) => i % 12), min: 0, max: 11 }],
    } as unknown as Dataset;
    for (let t = 0; t < 2000 && !askedAll().length; t += 16) {
      vi.advanceTimersByTime(16);
      slices.sliceFrame();
      gpuTrackStoreSliced(d, { maxKeys: 1e6 });
    }
    expect(kindModelsState()).toMatchObject({ maxWorkers: 1, ceiling: 4, workers: 1 });
    let now = 100_000;
    const smooth = (ms: number) => {
      for (const end = now + ms; now < end; now += 16) noteModelFrame(now);
    };
    smooth(GROW_AFTER_MS + 100);
    expect(kindModelsState().maxWorkers).toBe(2);
    expect(SlowWorker.all.length).toBe(2);
    smooth(GROW_AFTER_MS + 100);
    expect(kindModelsState().maxWorkers).toBe(3);
    // Three frames past 50 ms within two seconds: half as many, and none more for a while.
    for (let i = 0; i < 3; i++) noteModelFrame((now += 80));
    expect(kindModelsState().maxWorkers).toBe(1);
    // Those past it given nothing more: the kinds asked from here on all go to the first.
    const before = SlowWorker.all.map((x) => x.asked.length);
    for (const x of SlowWorker.all.slice(1)) for (const k of x.asked.slice()) x.answer(k);
    expect(SlowWorker.all.slice(1).map((x, i) => x.asked.length - before[i + 1])).toEqual(SlowWorker.all.slice(1).map(() => 0));
    expect(kindModelsState().workers).toBe(1);
    smooth(HOLD_MS - 1000);
    expect(kindModelsState().maxWorkers).toBe(1);
    smooth(2000);
    expect(kindModelsState().maxWorkers).toBe(2);
  });
});
