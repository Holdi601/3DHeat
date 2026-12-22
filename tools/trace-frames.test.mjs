import { describe, expect, it } from 'vitest';
import { longFrames } from './trace-frames.mjs';

const P = 1;
const T = 7;
const X = (name, ts, dur, tid = T) => ({ ph: 'X', pid: P, tid, name, ts, dur });

/** Frames at 0, 16, 32 ms, then one held 120 ms (a task with a scavenge and script), then 168 ms. */
function trace() {
  const ev = [{ ph: 'M', pid: P, tid: T, name: 'thread_name', args: { name: 'CrRendererMain' } }];
  for (const t of [0, 16, 32, 152, 168]) ev.push(X('FireAnimationFrame', t * 1000, 2000));
  ev.push(X('RunTask', 40_000, 100_000), X('FunctionCall', 41_000, 90_000), X('MinorGC', 60_000, 30_000));
  // Another thread's work is not the page's.
  ev.push(X('MajorGC', 40_000, 100_000, 99));
  ev.push({ ph: 'P', pid: P, tid: T, name: 'Profile', id: '0x1', ts: 0, args: { data: { startTime: 0 } } });
  const nodes = [
    { id: 1, callFrame: { functionName: '(root)', url: '' } },
    { id: 2, callFrame: { functionName: 'onSeek', url: 'http://x/assets/a.js', lineNumber: 0, columnNumber: 0 }, parent: 1 },
    { id: 3, callFrame: { functionName: 'buildAll', url: 'http://x/assets/a.js', lineNumber: 9, columnNumber: 0 }, parent: 2 },
  ];
  // One sample a millisecond: idle until 41 ms, then buildAll until 131 ms.
  const samples = [];
  const deltas = [];
  for (let t = 1; t <= 168; t++) (samples.push(t > 41 && t <= 131 ? 3 : 1), deltas.push(1000));
  ev.push({ ph: 'P', pid: P, tid: T, name: 'ProfileChunk', id: '0x1', ts: 0, args: { data: { cpuProfile: { nodes, samples }, timeDeltas: deltas } } });
  return { traceEvents: ev };
}

describe('long frames in a trace', () => {
  it('finds the held frame and says what held it: the phases by self time and the JS path', async () => {
    const r = await longFrames(trace(), { over: 50 });
    expect(r.frames).toBe(4);
    expect(r.max).toBe(120);
    expect(r.long).toHaveLength(1);
    const f = r.long[0];
    expect(f.ms).toBe(120);
    expect(f.gc).toBe(30);
    expect(Object.fromEntries(f.phases)).toMatchObject({ MinorGC: 30, FunctionCall: 60, RunTask: 10 });
    expect(f.self[0]).toEqual(['buildAll a.js:10', 90]);
    expect(f.paths[0]).toEqual(['onSeek a.js:1 > buildAll a.js:10', 90]);
  });

  it('a trace without the page main thread is said so', async () => {
    expect((await longFrames({ traceEvents: [] })).error).toMatch(/no renderer/);
  });
});
