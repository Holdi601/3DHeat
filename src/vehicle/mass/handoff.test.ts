import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Thousands of picked files go to the hit worker in parts, a task each: one message of 17,600 files held
// the page's main thread for over a second (tools/smoke-vehicle-hits.mjs, long frame at the load's start).

vi.mock('../../data/hostMemory', () => ({ probeHostMemory: async () => null, knownHostMemory: () => null }));
vi.mock('../../data/native/core', () => ({ inNativeApp: () => false, coreEndpoint: async () => null }));
vi.mock('../plates', () => ({ namesOf: () => [], packUnitOf: () => null, platesOf: () => [] }));

interface Posted {
  type: string;
  files?: File[];
  total?: number;
}

const posted: Posted[] = [];
const tasks: number[] = [];
let task = 0;

class FakeWorker {
  onmessage: unknown = null;
  postMessage(m: Posted) {
    posted.push(m);
    tasks.push(task);
  }
  terminate() {}
}

describe('hit load hand-off', () => {
  // The first import reads the whole client: on a busy PC that alone passed a test's 5 s.
  beforeAll(async () => {
    await import('./client');
  }, 60_000);
  beforeEach(() => {
    posted.length = 0;
    tasks.length = 0;
    vi.stubGlobal('Worker', FakeWorker);
    // Count the tasks: each setTimeout callback is a new one.
    const real = globalThis.setTimeout;
    vi.stubGlobal('setTimeout', ((fn: () => void, ms?: number) => real(() => (task++, fn()), ms)) as typeof setTimeout);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('sends the files in parts, each in its own task, all of them in order', async () => {
    const { loadHits, releaseHits, FILES_PER_MESSAGE } = await import('./client');
    const n = FILES_PER_MESSAGE * 3 + 17;
    const files = Array.from({ length: n }, (_, i) => new File(['x'], `m${i}.3dheat`));
    await loadHits(files);
    const load = posted.filter((m) => m.type === 'load');
    const more = posted.filter((m) => m.type === 'files');
    expect(load).toHaveLength(1);
    expect(load[0].total).toBe(n);
    expect(more).toHaveLength(3);
    const parts = [load[0], ...more];
    for (const p of parts) expect(p.files!.length).toBeLessThanOrEqual(FILES_PER_MESSAGE);
    expect(parts.flatMap((p) => p.files!)).toEqual(files);
    // Never two parts in one task.
    const at = posted.filter((m) => m.type === 'load' || m.type === 'files').map((m) => tasks[posted.indexOf(m)]);
    expect(new Set(at).size).toBe(at.length);
    releaseHits();
  });

  it('stops sending when the load is let go', async () => {
    const { loadHits, releaseHits, FILES_PER_MESSAGE } = await import('./client');
    const files = Array.from({ length: FILES_PER_MESSAGE * 4 }, (_, i) => new File(['x'], `m${i}.3dheat`));
    const running = loadHits(files);
    // Released once the first part is out.
    while (!posted.some((m) => m.type === 'load')) await new Promise((r) => queueMicrotask(() => r(null)));
    releaseHits();
    await running;
    expect(posted.filter((m) => m.type === 'files')).toHaveLength(0);
  });
});

describe('hit worker, files arriving in parts', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads every file, also those that arrive after the readers ran out, and ends once', async () => {
    const replies: { type: string; stats?: { done: number; files: number; running: boolean } }[] = [];
    const scanned: number[] = [];
    // A reader answers each file a little later: no hits in it.
    class FakeScan {
      onmessage: ((e: { data: unknown }) => void) | null = null;
      onerror: unknown = null;
      postMessage(m: { type: string; index?: number }) {
        if (m.type !== 'scan') return;
        scanned.push(m.index!);
        setTimeout(() => this.onmessage?.({ data: { type: 'block', index: m.index, block: null, cached: false } }), 1);
      }
      terminate() {}
    }
    const self = { location: { origin: 'http://localhost' }, postMessage: (m: (typeof replies)[number]) => replies.push(m), onmessage: null as null | ((e: { data: unknown }) => void) };
    vi.stubGlobal('self', self);
    vi.stubGlobal('Worker', FakeScan);
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 404 }));
    vi.resetModules();
    await import('./hitWorker');
    const file = (i: number) => new File(['x'], `m${i}.3dheat`);
    const send = (data: unknown) => self.onmessage!({ data });
    send({ type: 'load', files: [file(0), file(1)], total: 5, tokens: null, core: null, partNames: null, pose: false, cache: false, budget: 1e9, jobs: 2, add: false });
    // The readers finish the first part before the rest is here.
    await new Promise((r) => setTimeout(r, 30));
    expect(replies.some((m) => m.type === 'progress' && m.stats && !m.stats.running && m.stats.done)).toBe(false);
    send({ type: 'files', files: [file(2), file(3)], tokens: null });
    await new Promise((r) => setTimeout(r, 5));
    send({ type: 'files', files: [file(4)], tokens: null });
    await new Promise((r) => setTimeout(r, 30));
    expect(scanned.sort()).toEqual([0, 1, 2, 3, 4]);
    const ends = replies.filter((m) => m.type === 'progress' && m.stats && !m.stats.running && m.stats.done === 5);
    expect(ends).toHaveLength(1);
    expect(ends[0].stats!.files).toBe(5);
  });
});
