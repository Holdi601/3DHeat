/**
 * What a wide load holds on the page, owner by owner, in bytes a row: the rows, the figure overlay made from them and
 * what the Match tab works out from it. Run by hand: `PAGE_MEMORY_PERF=1 npx vitest run src/data/pageMemory.perf.test.ts`
 * (`PAGE_MEMORY_BATTLES`, `PAGE_MEMORY_ROWS`: rows a battle). Every buffer is counted once, for the first owner.
 *
 * Beside each owner's arrays stand its objects (MB of the collector's own heap) and how long a whole collection takes
 * with them. The two do different harm: a held array costs memory and nothing a collection; what a collection's pause
 * grows with is the number of live objects, and how often one comes with the arrays made anew (measured 2026-12-31).
 */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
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
import { matchesSteps } from '../match/matches';
import { togetherSteps } from '../match/together';
import { roundPlanSteps } from '../match/roundInfo';
import { findEngagements } from '../ui/replay/engagements';
import { eventsSteps } from '../render/weapons';
import { categoryRowCounts } from './validate';

const RUN = !!process.env.PAGE_MEMORY_PERF;
const BATTLES = Number(process.env.PAGE_MEMORY_BATTLES ?? 8);
const ROWS = Number(process.env.PAGE_MEMORY_ROWS ?? 150_000);

setFlagsFromString('--expose_gc');
const collect = runInNewContext('gc') as () => void;
/** Bytes of arrays held now, after a collection. */
const held = () => {
  collect();
  return process.memoryUsage().arrayBuffers;
};
/** MB of objects, and how long a collection of everything takes: the least of three. */
const objects = () => {
  let ms = Infinity;
  for (let k = 0; k < 3; k++) {
    const t = performance.now();
    collect();
    ms = Math.min(ms, performance.now() - t);
  }
  return { mb: process.memoryUsage().heapUsed / 2 ** 20, ms };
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

function whole<T>(g: Generator<unknown, T, void>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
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
    const first = objects();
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
    let had = objects();
    out.push(`  objects: ${first.mb.toFixed(0)} MB before (a collection ${first.ms.toFixed(0)} ms), ${had.mb.toFixed(0)} MB loaded (${had.ms.toFixed(0)} ms)`);
    const step = (name: string, v: unknown) => {
      const now = held();
      const now2 = objects();
      out.push(`${name}: ${row(now - was)}${v ? '' : ' (nothing)'}; objects ${(now2.mb - had.mb).toFixed(1)} MB, a collection ${now2.ms.toFixed(0)} ms`);
      was = now;
      had = now2;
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
    // The Match tab plays one battle of the load: its model alone, then of them all.
    for (const [name, session] of [['one match', BATTLES - 1], ['all', -1]] as const) {
      const from = performance.now();
      const m = until(() => MotionModel.of(d, session));
      add(`load: motion model, ${name} (${(performance.now() - from).toFixed(0)} ms)`, m);
    }
    add('overlay: matches', whole(matchesSteps(o)));
    add('overlay: together', whole(togetherSteps(o)));
    add('overlay: rounds', whole(roundPlanSteps(o)));
    add('overlay: fights', whole(findEngagements(o)));
    add('overlay: shots and bursts', whole(eventsSteps(o, 1, null, () => null)));
    add('overlay: filter counts', o.attrs.map((a) => (a.categories ? categoryRowCounts(a) : null)));
    add('overlay: tracks', until(() => gpuTrackStoreSliced(o, { maxKeys: 2 ** 28 })));
    out.push(`all: ${row(held() - start)}, of it whole arrays made for readers ${row(expandedBytes())} (${expandStats.made} made, longest ${expandStats.longest} ${expandStats.longestMs.toFixed(1)} ms)`);
    expandStats.onMade = null;
    for (const [who, n] of readers) out.push(`  whole array B/row: ${who} (${n})`);
    process.stdout.write(`\n${out.join('\n')}\n`);
    if (keep.length < 0) throw new Error(String(d.count));
  }, 900_000);
});
