/** Which of two groups each row is in (`pair.ts`), worked out in a worker a chunk at a time. */

import type { Dataset } from '../state/types';
import { FULL_SCOPE } from '../volumes/stats';
import { compiled, type CompiledVolume, type Volume } from '../volumes/volume';
import { compileRow, computeColumns, inPlace, K, lastPosOf, type Chunk, type GroupReq, type LastPos, type Request } from './engine';
import type { ExprError } from './expr';
import { CHUNK, chunkAt, prepare, type GroupSetup } from './run';

const IN_FLIGHT = 3;

export interface PairJob {
  groups: GroupReq[];
  vols: Volume[];
  meta: Request['meta'];
  /** Each group in its colour (`pair.ts` `each`): a row's code is its first group + 1, 0 in none. */
  each?: boolean;
}

/** What the worker keeps between the chunks, which come in the rows' order. */
export interface PairState {
  job: PairJob;
  vols: CompiledVolume[];
  last: LastPos;
  /** With `each`: rows found in more than one group so far (they count to the first). */
  multi: number;
}

export const pairState = (job: PairJob): PairState => ({ job, vols: job.vols.map((v) => compiled(v)), last: lastPosOf(job.meta), multi: 0 });

/** The codes of one chunk. */
export function pairCodes(st: PairState, ch: Chunk): Uint8Array {
  if (st.job.each) return eachCodes(st, ch);
  computeColumns(st.job.meta, st.last, ch);
  const out = new Uint8Array(ch.n);
  const x = ch.cols[K.x] as Float32Array;
  const y = ch.cols[K.y] as Float32Array;
  const z = ch.cols[K.z] as Float32Array;
  st.job.groups.forEach((g, k) => {
    const f = g.filter ? compileRow(g.filter, ch.cols) : null;
    const vols = g.vols ? g.vols.map((i) => st.vols[i]) : null;
    for (let j = 0; j < ch.n; j++) {
      // A row without a place is on no map, and in no group here.
      if (!(x[j] === x[j] && y[j] === y[j] && z[j] === z[j])) continue;
      if ((!f || f(j)) && inPlace(vols, g.outside, x[j], y[j], z[j])) out[j] |= 1 << k;
    }
  });
  return out;
}

/** Each group in its colour: a row's first group + 1, and how many rows were in more than one. */
function eachCodes(st: PairState, ch: Chunk): Uint8Array {
  computeColumns(st.job.meta, st.last, ch);
  const out = new Uint8Array(ch.n);
  const x = ch.cols[K.x] as Float32Array;
  const y = ch.cols[K.y] as Float32Array;
  const z = ch.cols[K.z] as Float32Array;
  const seen = new Uint8Array(ch.n);
  st.job.groups.forEach((g, k) => {
    if (k >= 255) return;
    const f = g.filter ? compileRow(g.filter, ch.cols) : null;
    const vols = g.vols ? g.vols.map((i) => st.vols[i]) : null;
    for (let j = 0; j < ch.n; j++) {
      if (!(x[j] === x[j] && y[j] === y[j] && z[j] === z[j])) continue;
      if ((!f || f(j)) && inPlace(vols, g.outside, x[j], y[j], z[j])) {
        if (!out[j]) out[j] = k + 1;
        else if (!seen[j]) {
          seen[j] = 1;
          st.multi++;
        }
      }
    }
  });
  return out;
}

/** The two groups bound to the data, or the first mistake in them. The view's filters and time stay out: the heat applies them itself, live. */
export function preparePair(ds: Dataset, groups: readonly GroupSetup[], areas: readonly Volume[], each = false) {
  const p = prepare(ds, { region: { mode: 'all', volumes: [] }, groups: [...groups], areas, split: null, dim: null, metrics: [], ref: 0 }, FULL_SCOPE);
  const error: ExprError | null = p.groupErrors.find((e) => e) ?? null;
  return { p, error, job: { groups: p.req.groups, vols: p.req.groupVols ?? [], meta: p.req.meta, ...(each ? { each: true } : {}) } satisfies PairJob };
}

/** All of it on this thread: the tests. */
export function pairSync(ds: Dataset, groups: readonly GroupSetup[], areas: readonly Volume[], chunk = CHUNK, tally?: { multi: number }, each = false): Uint8Array {
  const { p, job } = preparePair(ds, groups, areas, each);
  const st = pairState(job);
  const out = new Uint8Array(ds.count);
  for (let lo = 0; lo < ds.count; lo += chunk) out.set(pairCodes(st, chunkAt(ds, p, lo, Math.min(chunk, ds.count - lo)).chunk), lo);
  if (tally) tally.multi = st.multi;
  return out;
}

export function runPair(ds: Dataset, prepared: ReturnType<typeof preparePair>, opts: { signal?: AbortSignal; onProgress?: (f: number) => void; tally?: { multi: number } } = {}): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const out = new Uint8Array(ds.count);
    if (!ds.count) return resolve(out);
    const worker = new Worker(new URL('./pairWorker.ts', import.meta.url), { type: 'module' });
    let next = 0;
    let done = 0;
    let inFlight = 0;
    let over = false;
    const end = (f: () => void) => {
      if (over) return;
      over = true;
      worker.terminate();
      f();
    };
    const abort = () => end(() => reject(new DOMException('aborted', 'AbortError')));
    // One chunk's copy a turn, from an idle moment: a busy frame is never made longer by it.
    const idle = (globalThis as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    const soon = () => (idle ? idle(pump, { timeout: 50 }) : setTimeout(pump, 0));
    function pump(): void {
      if (over || inFlight >= IN_FLIGHT || next >= ds.count) return;
      const n = Math.min(CHUNK, ds.count - next);
      const { chunk, transfer } = chunkAt(ds, prepared.p, next, n);
      worker.postMessage({ type: 'chunk', at: next, chunk }, transfer);
      next += n;
      inFlight++;
      if (inFlight < IN_FLIGHT && next < ds.count) soon();
    }
    worker.onmessage = (e: MessageEvent<{ at: number; codes: Uint8Array; multi?: number } | { error: string }>) => {
      if (over) return;
      const m = e.data;
      if ('error' in m) return end(() => reject(new Error(m.error)));
      out.set(m.codes, m.at);
      if (opts.tally && m.multi !== undefined) opts.tally.multi = m.multi;
      done += m.codes.length;
      inFlight--;
      opts.onProgress?.(done / ds.count);
      if (done >= ds.count) end(() => resolve(out));
      else soon();
    };
    worker.onerror = (e) => end(() => reject(new Error(e.message || 'pair worker failed')));
    opts.signal?.addEventListener('abort', abort, { once: true });
    if (opts.signal?.aborted) return abort();
    worker.postMessage({ type: 'start', job: prepared.job });
    pump();
  });
}
