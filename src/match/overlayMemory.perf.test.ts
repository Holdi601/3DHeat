/**
 * Bytes a row the figure overlay holds on the page, by part: the overlay's own rows, and what the figures
 * build from them (the GPU tracks' keys, the despawn ends, the units' index, each person's rows). Run by
 * hand (`OVERLAY_MEMORY_PERF=1`, node with `--expose-gc` helps); prints bytes a row. The worker's time column grows
 * in segments of 16M rows (8 bytes a row), so a load of a few million rows shows it larger than it is at 200M
 * (where it is 8.3 bytes a row). `OVERLAY_MEMORY_SNAP=<file>` writes a heap snapshot after the build.
 */
import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { buildOverlayAsync } from './overlayBuild';
import { OverlayBlockEncoder, OverlaySink } from './overlayWorkerCore';
import { overlayGroups, overlayRowSteps, runSteps } from './overlay';
import { gpuTrackStoreSliced } from '../render/gpuTracks/store';
import { endsSoon } from '../data/despawn';
import { unitsSoon } from '../ui/replay/units';
import { personRows } from '../data/flight';
import { MotionModel } from '../figures/motion';
import { sliceFrame, sliceFrameEnd } from '../data/slices';

/** Frames (slices) until `f` answers. */
function until<T>(f: () => T | null | undefined): T | null {
  for (let k = 0; k < 200_000; k++) {
    sliceFrame();
    const v = f();
    sliceFrameEnd();
    if (v) return v;
  }
  return null;
}

const RUN = !!process.env.OVERLAY_MEMORY_PERF;
const ROWS = Number(process.env.OVERLAY_MEMORY_ROWS ?? 5_000_000);

/** `n` rows: 10 players a match, matches of 2,000 samples each player, in time order. */
function loaded(n: number): Dataset {
  const per = 10 * 2000;
  const matches = Math.ceil(n / per);
  const px = new Float32Array(n);
  const py = new Float32Array(n);
  const pz = new Float32Array(n);
  const time = new Float32Array(n);
  const pid = new Uint32Array(n);
  const team = new Uint16Array(n);
  const sid = new Uint32Array(n);
  for (let r = 0; r < n; r++) {
    const m = Math.floor(r / per);
    const k = r % per;
    const p = k % 10;
    px[r] = Math.cos(k * 0.001 + p) * 1000;
    pz[r] = Math.sin(k * 0.001 + p) * 1000;
    py[r] = p * 10;
    time[r] = m * 200 + Math.floor(k / 10) / 16;
    pid[r] = p;
    team[r] = p % 2;
    sid[r] = m;
  }
  return {
    id: 'mem',
    count: n,
    name: 'memory',
    px,
    py,
    pz,
    time,
    yaw: null,
    pitch: null,
    personId: pid,
    personLabels: Array.from({ length: 10 }, (_, i) => `p${i}`),
    teamId: team,
    teamLabels: ['T', 'CT'],
    sessionId: sid,
    sessionLabels: Array.from({ length: matches }, (_, i) => `m${i}`),
    timeRange: [0, time[n - 1]],
    timeSorted: true,
    attrs: [],
    warnings: [],
    bounds: { minX: -1000, maxX: 1000, minY: 0, maxY: 100, minZ: -1000, maxZ: 1000 },
  } as unknown as Dataset;
}

function arrayBytes(): number {
  (globalThis as { gc?: () => void }).gc?.();
  return process.memoryUsage().arrayBuffers;
}

/** The bytes the typed arrays of `o` (its own, not shared with `with`) hold. */
function heldBy(o: object, without: Set<ArrayBufferLike>): number {
  let n = 0;
  const seen = new Set<ArrayBufferLike>();
  const walk = (v: unknown, depth: number) => {
    if (!v || typeof v !== 'object' || depth > 3) return;
    if (ArrayBuffer.isView(v)) {
      if (!seen.has(v.buffer) && !without.has(v.buffer)) {
        seen.add(v.buffer);
        n += v.buffer.byteLength;
      }
      return;
    }
    for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(o, 0);
  return n;
}

describe.runIf(RUN)('figure overlay memory', () => {
  it(`the worker's peak while it sorts, at ${ROWS / 1e6}M rows`, () => {
    const d = loaded(ROWS);
    const g = overlayGroups(d)!;
    const sink = new OverlaySink();
    const enc = new OverlayBlockEncoder();
    const a0 = arrayBytes();
    let peak = 0;
    const at: string[] = [];
    runSteps(overlayRowSteps(d, { groups: null, colour: 'team', only: null }, g, null, 1 << 16, (block, n) => sink.append(enc.encode(block, n).message)));
    const appended = arrayBytes() - a0;
    const out = sink.finish('w', (key) => {
      const b = process.memoryUsage().arrayBuffers - a0;
      if (b > peak) peak = b;
      at.push(`${key.replace(/^data\.builder\.phase\./, '')} ${(b / ROWS).toFixed(1)}`);
    })!;
    const kept = arrayBytes() - a0;
    process.stdout.write(`\nworker: blocks appended ${(appended / ROWS).toFixed(1)} B/row; peak at a phase ${(peak / ROWS).toFixed(1)} B/row; the overlay ${(kept / ROWS).toFixed(1)} B/row (${out.count} rows)\n  ${at.join(' | ')}\n`);
  }, 600_000);

  it(`bytes a row at ${ROWS / 1e6}M rows`, async () => {
    const d = loaded(ROWS);
    const base = new Set<ArrayBufferLike>(Object.values(d).filter((v) => ArrayBuffer.isView(v)).map((v) => (v as ArrayBufferView).buffer));
    const a0 = arrayBytes();
    const o = await buildOverlayAsync(d, { groups: null, colour: 'team', only: null }, { worker: false, yieldToPage: async () => {} });
    const a1 = arrayBytes();
    expect(o).not.toBeNull();
    const own = heldBy(o!, base);
    const out = [`overlay rows ${o!.count}: own arrays ${(own / o!.count).toFixed(1)} B/row; array buffers grew ${((a1 - a0) / o!.count).toFixed(1)} B/row`];
    for (const [k, v] of Object.entries(o!)) if (ArrayBuffer.isView(v) && !base.has(v.buffer)) out.push(`  ${k}: ${(v.byteLength / o!.count).toFixed(2)} B/row`);
    for (const a of o!.attrs) out.push(`  attr ${a.name}: ${(a.data.byteLength / o!.count).toFixed(2)} B/row`);
    const step = (name: string, f: () => unknown) => {
      const b0 = arrayBytes();
      const v = until(f);
      const b1 = arrayBytes();
      out.push(`${name}: ${((b1 - b0) / o!.count).toFixed(2)} B/row${v ? '' : ' (not made)'}`);
      return (b1 - b0) / o!.count;
    };
    const persons = step('person rows (flight)', () => personRows(o!));
    step('despawn ends', () => endsSoon(o!));
    step('units index', () => unitsSoon(o!));
    const motion = step('motion model', () => MotionModel.of(o!));
    step('GPU tracks (keys on the page)', () => gpuTrackStoreSliced(o!, { maxKeys: 2 ** 28 }));
    const store = gpuTrackStoreSliced(o!, { maxKeys: 2 ** 28 });
    let kept = 0;
    if (store)
      for (const [k, v] of Object.entries(store))
        if (ArrayBuffer.isView(v)) {
          kept += v.byteLength / o!.count;
          out.push(`  store ${k}: ${(v.byteLength / o!.count).toFixed(2)} B/row (buffer ${(v.buffer.byteLength / o!.count).toFixed(2)})`);
        }
    // What the page holds a row once the figures are drawn: on the CPU path the motion model, where the GPU places
    // them (1,000 figures or more) the tracks' keys and no motion model (`prefetch.ts`; until 2026-12-14 both).
    const ownRow = own / o!.count;
    out.push(`page a row: CPU path ${(ownRow + persons + motion).toFixed(1)} (own ${ownRow.toFixed(1)}, persons ${persons.toFixed(1)}, motion ${motion.toFixed(1)}); GPU path ${(ownRow + persons + kept).toFixed(1)} (keys ${kept.toFixed(1)}; with the motion model as before ${(ownRow + persons + kept + motion).toFixed(1)})`);
    process.stdout.write(`\n${out.join('\n')}\n`);
    if (process.env.OVERLAY_MEMORY_SNAP) {
      (globalThis as { __keep?: unknown }).__keep = [d, o, store];
      const v8 = await import('node:v8');
      process.stdout.write(`snapshot ${v8.writeHeapSnapshot(process.env.OVERLAY_MEMORY_SNAP)}\n`);
    }
  }, 600_000);
});
