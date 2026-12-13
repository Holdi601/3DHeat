import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { buildOverlay, isOverlay, overlayGroupSteps, OVERLAY_STEP_ROWS, overlayRowSteps, overlayGroups, type OverlayOptions } from './overlay';
import { buildOverlayAsync, OVERLAY_ASYNC_SLICE, type OverlayProgress } from './overlayBuild';
import { OverlaySink, type OverlayWorkerRequest, type OverlayWorkerResponse } from './overlayWorkerCore';

/** `n` rows of five players in `rounds` rounds (sessions), two teams, a number column and a category column. */
function synth(n: number, rounds = 3): Dataset {
  let seed = 11;
  const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
  const labels = Array.from({ length: rounds }, (_, i) => `r${i + 1}`);
  return {
    count: n,
    name: 'synthetic',
    px: Float32Array.from({ length: n }, () => rnd() * 100),
    py: Float32Array.from({ length: n }, () => rnd() * 10),
    pz: Float32Array.from({ length: n }, () => rnd() * 100),
    time: Float32Array.from({ length: n }, (_, i) => i * 0.1),
    yaw: null,
    pitch: null,
    personId: Uint32Array.from({ length: n }, () => Math.floor(rnd() * 5)),
    personLabels: ['a', 'b', 'c', 'd', 'e'],
    teamId: Uint16Array.from({ length: n }, () => Math.floor(rnd() * 2)),
    teamLabels: ['T', 'CT'],
    sessionId: Uint32Array.from({ length: n }, () => Math.floor(rnd() * rounds)),
    sessionLabels: labels,
    timeRange: [0, (n - 1) * 0.1],
    timeSorted: true,
    attrs: [
      { name: 'hp', kind: 'number', data: Float32Array.from({ length: n }, () => rnd()), min: 0, max: 1 },
      { name: 'weapon', kind: 'category', data: Uint32Array.from({ length: n }, () => Math.floor(rnd() * 3)), min: 0, max: 2, categories: ['ak', 'm4', 'awp'] },
    ],
  } as unknown as Dataset;
}

/** What a row of an overlay says: its place, time, thing, team and columns. */
function rowOf(o: Dataset, i: number): unknown[] {
  const w = o.attrs.find((a) => a.name === 'weapon')!;
  return [o.px[i], o.pz[i], o.time![i], o.personLabels[o.personId![i]], o.teamLabels[o.teamId![i]], o.attrs.find((a) => a.name === 'hp')!.data[i], w.categories![w.data[i]]];
}

function same(a: Dataset, b: Dataset): void {
  expect(b.count).toBe(a.count);
  for (let i = 0; i < a.count; i += 13) expect(rowOf(b, i)).toEqual(rowOf(a, i));
  expect(b.timeRange).toEqual(a.timeRange);
}

/** A worker in this thread: `OverlaySink` behind messages, answered a task later, as a real one is. */
function fakeWorker(): () => Worker {
  return () => {
    const sink = new OverlaySink();
    const w = {
      onmessage: null as ((ev: MessageEvent<OverlayWorkerResponse>) => void) | null,
      onerror: null,
      terminated: false,
      postMessage(sent: OverlayWorkerRequest, transfer?: Transferable[]) {
        // Cloned as a real worker gets it (the arrays handed over).
        const m = structuredClone(sent, { transfer: transfer ?? [] });
        setTimeout(() => {
          if (w.terminated) return;
          const answer = (r: OverlayWorkerResponse) => w.onmessage?.({ data: r } as MessageEvent<OverlayWorkerResponse>);
          if (m.kind === 'block') {
            sink.append(m);
            answer({ kind: 'took' });
          } else {
            const d = sink.finish(m.name, (key, done, total) => answer({ kind: 'phase', key, done, total }));
            answer(d ? { kind: 'done', dataset: structuredClone(d) } : { kind: 'error', message: 'no rows' });
          }
        }, 0);
      },
      terminate() {
        w.terminated = true;
      },
    };
    return w as unknown as Worker;
  };
}

const OPTS: OverlayOptions[] = [
  { groups: null, colour: 'team', only: null },
  { groups: [0, 2], colour: 'group', only: null },
  { groups: null, colour: 'team', only: [1] },
];

// Capacity benchmark 2026-12-13: building the overlay held the page about 2 s per 20 million rows (48 s at 200
// million). It is built in steps now, the page having its turn between them, and sorted in a worker.
describe('figure overlay built without holding the page', { timeout: 30_000 }, () => {
  it('builds the same overlay in steps, here or through the worker, as in one go', async () => {
    const d = synth(5000);
    for (const opts of OPTS) {
      const whole = buildOverlay(d, opts)!;
      const here = (await buildOverlayAsync(d, opts, { worker: false, sliceRows: 300 }))!;
      const worker = (await buildOverlayAsync(d, opts, { worker: fakeWorker(), sliceRows: 300 }))!;
      for (const o of [here, worker]) {
        expect(isOverlay(o)).toBe(true);
        same(whole, o);
      }
    }
  });

  it('gives the page its turn between short steps, and says how far it is', async () => {
    const d = synth(OVERLAY_STEP_ROWS * 6);
    let turns = 0;
    const seen: OverlayProgress[] = [];
    const o = await buildOverlayAsync(d, OPTS[0], {
      worker: fakeWorker(),
      budgetMs: 0,
      yieldToPage: async () => {
        turns++;
      },
      onProgress: (p) => seen.push(p),
    });
    expect(o).not.toBeNull();
    // A turn after each step: the groups' pass and the rows' pass, a step of rows each.
    expect(turns).toBeGreaterThanOrEqual(2 * Math.floor(d.count / OVERLAY_STEP_ROWS) - 1);
    expect(seen[0]).toEqual({ stage: 'rows', done: 0, total: 2 * d.count });
    expect(seen.some((p) => p.stage === 'sort')).toBe(true);
    // Never backwards while reading the rows.
    const rows = seen.filter((p) => p.stage === 'rows').map((p) => p.done);
    expect(rows).toEqual([...rows].sort((a, b) => a - b));
  });

  it('takes a step of at most a few blocks of rows, however large the load', () => {
    const d = synth(OVERLAY_STEP_ROWS * 5 + 17);
    const steps = (gen: Generator<number, unknown, void>) => {
      const done: number[] = [0];
      for (let r = gen.next(); !r.done; r = gen.next()) done.push(r.value);
      return done.slice(1).map((x, i) => x - done[i]);
    };
    expect(Math.max(...steps(overlayGroupSteps(synth(OVERLAY_STEP_ROWS * 5 + 17))))).toBeLessThanOrEqual(OVERLAY_STEP_ROWS);
    // Few rows picked: a step still looks through a bounded run of the loaded rows.
    const g = overlayGroups(d)!;
    const sparse = steps(overlayRowSteps(d, { groups: [1], colour: 'team', only: null }, g, null, OVERLAY_ASYNC_SLICE, () => {}));
    expect(Math.max(...sparse)).toBeLessThanOrEqual(OVERLAY_STEP_ROWS * 4);
  });

  // A worker that failed left the build waiting for it forever: the overlay never came (app, 2026-12-13).
  it('builds on the page when the worker fails', async () => {
    const d = synth(OVERLAY_STEP_ROWS * 3);
    const broken = () => {
      const w = {
        onmessage: null,
        onerror: null as ((e: ErrorEvent) => void) | null,
        postMessage() {
          setTimeout(() => w.onerror?.({ message: 'no worker here' } as ErrorEvent), 0);
        },
        terminate() {},
      };
      return w as unknown as Worker;
    };
    const warn = console.warn;
    console.warn = () => {};
    try {
      const o = await buildOverlayAsync(d, OPTS[0], { worker: broken, budgetMs: 0, sliceRows: 1000 });
      same(buildOverlay(d, OPTS[0])!, o!);
    } finally {
      console.warn = warn;
    }
  });

  it('answers null once stopped', async () => {
    const d = synth(OVERLAY_STEP_ROWS * 3);
    const stop = new AbortController();
    let turns = 0;
    const o = await buildOverlayAsync(d, OPTS[0], {
      worker: fakeWorker(),
      budgetMs: 0,
      signal: stop.signal,
      yieldToPage: async () => {
        if (++turns === 2) stop.abort();
      },
    });
    expect(o).toBeNull();
  });
});
