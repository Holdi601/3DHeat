/**
 * What a wide load holds on the page, owner by owner, in bytes a row: the rows, the figure overlay made from them and
 * what the Match tab works out from it. Run by hand: `PAGE_MEMORY_PERF=1 npx vitest run src/data/pageMemory.perf.test.ts`
 * (`PAGE_MEMORY_BATTLES`, `PAGE_MEMORY_ROWS`: rows a battle). Every buffer is counted once, for the first owner.
 */
import { describe, it } from 'vitest';
import type { Dataset } from '../state/types';
import { DatasetBuilder } from './builder';
import { wideBattle } from './fixtures/wideBattles';
import { buildOverlayAsync } from '../match/overlayBuild';
import { gpuTrackStoreSliced } from '../render/gpuTracks/store';
import { endsSoon } from './despawn';
import { unitsSoon } from '../ui/replay/units';
import { personRows } from './flight';
import { MotionModel } from '../figures/motion';
import { hitsOf } from '../vehicle/hits';
import { aimOf } from '../figures/aim';
import { deathsOf } from './deaths';
import { firesSteps } from './fires';
import { sliceFrame, sliceFrameEnd } from './slices';
import { columnBuffers, expandedBytes, expandStats } from './packed';

const RUN = !!process.env.PAGE_MEMORY_PERF;
const BATTLES = Number(process.env.PAGE_MEMORY_BATTLES ?? 8);
const ROWS = Number(process.env.PAGE_MEMORY_ROWS ?? 150_000);

const held = () => {
  (globalThis as { gc?: () => void }).gc?.();
  return process.memoryUsage().arrayBuffers;
};

function until<T>(f: () => T | null | undefined): T | null {
  for (let k = 0; k < 200_000; k++) {
    sliceFrame();
    const v = f();
    sliceFrameEnd();
    if (v) return v;
  }
  return null;
}

/** Bytes of a dataset's own buffers, and of them its text and number columns. */
function split(d: Dataset): string {
  const seen = new Set<ArrayBufferLike>();
  const of = (v: unknown) => {
    if (!ArrayBuffer.isView(v) || seen.has(v.buffer)) return 0;
    seen.add(v.buffer);
    return v.buffer.byteLength;
  };
  let roles = 0, text = 0, numbers = 0;
  for (const [k, v] of Object.entries(d)) if (k !== 'attrs') roles += of(v);
  for (const a of d.attrs)
    for (const b of columnBuffers(a)) {
      if (seen.has(b)) continue;
      seen.add(b);
      if (a.kind === 'category') text += b.byteLength;
      else numbers += b.byteLength;
    }
  const b = (n: number) => (n / d.count).toFixed(1);
  return `roles ${b(roles)}, text ${b(text)} (${d.attrs.filter((a) => a.kind === 'category').length} columns), numbers ${b(numbers)} (${d.attrs.filter((a) => a.kind === 'number').length})`;
}

describe.runIf(RUN)('what a wide load holds', () => {
  it(`${BATTLES} battles of ${ROWS} rows`, async () => {
    const out: string[] = [];
    const n = BATTLES * ROWS;
    const start = held();
    let peak = 0;
    const note = () => (peak = Math.max(peak, process.memoryUsage().arrayBuffers - start));
    let b: DatasetBuilder | null = new DatasetBuilder(n);
    for (let m = 0; m < BATTLES; m++) {
      b.append(wideBattle(m, ROWS));
      held();
      note();
    }
    const t0 = performance.now();
    const d = b.finish('wide', note);
    const ms = performance.now() - t0;
    b = null;
    const loaded = held() - start;
    const row = (x: number) => `${(x / n).toFixed(1)} B/row`;
    out.push(`load: ${row(loaded)} held, peak ${row(peak)}, finish ${ms.toFixed(0)} ms; ${split(d)}`);
    let was = held();
    const step = (name: string, v: unknown) => {
      const now = held();
      out.push(`${name}: ${row(now - was)}${v ? '' : ' (nothing)'}`);
      was = now;
    };
    const readers = new Map<string, number>();
    expandStats.onMade = (name) => {
      const at = (new Error().stack ?? '').split('\n').map((l) => /src\/(.*?\.tsx?):(\d+)/.exec(l)).find((m) => m && !/packed|perf\.test/.test(m[1]));
      const who = `${name} by ${at ? `${at[1]}:${at[2]}` : '?'}`;
      readers.set(who, (readers.get(who) ?? 0) + 1);
    };
    const t1 = performance.now();
    const o = (await buildOverlayAsync(d, { groups: null, colour: 'team', only: null }, { worker: false, yieldToPage: async () => {} }))!;
    out.push(`overlay built in ${(performance.now() - t1).toFixed(0)} ms, ${o.count} rows; ${split(o)}`);
    step('overlay', o);
    const keep: unknown[] = [];
    const add = (name: string, v: unknown) => (keep.push(v), step(name, v));
    for (const [name, x] of [['load', d], ['overlay', o]] as const) {
      add(`${name}: person rows`, personRows(x));
      add(`${name}: deaths`, deathsOf(x));
      add(`${name}: hits`, hitsOf(x));
      add(`${name}: aim`, aimOf(x));
      add(`${name}: fires`, until(() => { const r = firesSteps(x); let q = r.next(); while (!q.done) q = r.next(); return q.value; }));
      add(`${name}: units`, until(() => unitsSoon(x)));
      add(`${name}: ends`, until(() => endsSoon(x)));
    }
    add('overlay: motion model', until(() => MotionModel.of(o)));
    add('overlay: tracks', until(() => gpuTrackStoreSliced(o, { maxKeys: 2 ** 28 })));
    out.push(`all: ${row(held() - start)}, of it whole arrays made for readers ${row(expandedBytes())} (${expandStats.made} made, longest ${expandStats.longest} ${expandStats.longestMs.toFixed(1)} ms)`);
    expandStats.onMade = null;
    for (const [who, n] of readers) out.push(`  whole array B/row: ${who} (${n})`);
    process.stdout.write(`\n${out.join('\n')}\n`);
    if (keep.length < 0) throw new Error(String(d.count));
  }, 900_000);
});
