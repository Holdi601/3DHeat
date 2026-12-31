/**
 * Running the close-quarters analysis on a loaded dataset: in its own worker,
 * beside the insight pass, over the same chunks of the same rows (the view's
 * filters, hidden groups and match apply; the time does not). The main thread
 * only copies slices; resolving rows (`feed.ts`) and the walk happen in the
 * worker. The result goes into the report as `lens.cqb`.
 */

import { unitsPerMetreOf } from '../../data/worldUnits';
import { EVENT_KINDS } from '../../data/canonical';
import { copyRows } from '../../data/packed';
import type { AttributeColumn, Dataset } from '../../state/types';
import type { CompareScope } from '../../volumes/compare';
import { chunkAt, COMPARE_CHUNK, prepareCompare } from '../../volumes/compareRun';
import { part, type Bag } from '../core/bag';
import { buyScore } from './buy';
import { feedRows, type CqbChunk, type CqbMeta } from './feed';
import { finishCqb, type CqbMetrics, type CqbNames } from './finish';
import { canonKind, createWalk, finishFlags, rawKind, stepWalk } from './walk';

const IN_FLIGHT = 3;
/** Rows a chunk to the worker, one a turn: copied between two frames. */
const CHUNK = 1 << 16;
const OTHER = ['other', 'victim', 'killer', 'attacker', 'target'];
export const PLACE = /^(place|area|callout|zone|room|location|place.?name)$/i;
const WEAPON = /^(weapon|weapon.?name)$/i;
const FLASHED = ['state_flashed', 'flashed', 'blind'];

export interface CqbPrep {
  meta: CqbMeta;
  cmp: ReturnType<typeof prepareCompare>;
  yaw: Float32Array | null;
  cols: Record<'raw' | 'other' | 'place' | 'weapon' | 'won' | 'flashed' | 'buy', AttributeColumn | null>;
  names: CqbNames;
}

/** Null when the data cannot carry the analysis: no time, people, sides or kills. */
export function prepareCqb(ds: Dataset, scope: CompareScope): CqbPrep | null {
  const p = prepare(ds, scope);
  // Its columns, read once before the first chunk is asked for in between: a search's own thread may still wait for one (`away/parcel.ts`).
  if (p && p.cmp.hi > p.cmp.lo) chunk(p, p.cmp.lo, 1);
  return p;
}

function prepare(ds: Dataset, scope: CompareScope): CqbPrep | null {
  if (!ds.time || !ds.personId || !ds.teamId || ds.teamLabels.length < 2) return null;
  const sc = { ...scope, timeLo: -Infinity, timeHi: Infinity, lifetimeNow: null };
  const cmp = prepareCompare(ds, [], sc, null);
  cmp.meta.hasDir = false;
  // Not read by the walk.
  cmp.meta.values = [];
  cmp.meta.actorMap = null;
  cmp.meta.classMap = null;
  const attr = (pred: (n: string) => boolean, kind?: 'category' | 'number') => ds.attrs.find((a) => pred(a.name) && (!kind || (kind === 'category' ? !!a.categories : !a.categories)));
  const rawA = attr((n) => n === 'event', 'category');
  const otherA = OTHER.map((n) => attr((x) => x === n, 'category')).find(Boolean);
  const placeA = attr((n) => PLACE.test(n), 'category');
  const weaponA = attr((n) => WEAPON.test(n), 'category');
  const wonA = attr((n) => /^won$/i.test(n), 'number');
  const flashedA = FLASHED.map((n) => attr((x) => x === n, 'number')).find(Boolean);
  const buyA = attr((n) => /^buy$/i.test(n), 'category');
  const kindOf = cmp.meta.eventMap ? Int8Array.from(cmp.meta.eventMap, (k) => (k >= 0 ? canonKind(EVENT_KINDS[k]) : -1)) : null;
  if (!kindOf || !kindOf.some((k) => k === 1 || k === 2)) return null;
  const persons = new Map(ds.personLabels.map((l, i) => [l, i]));
  const meta: CqbMeta = {
    scope: cmp.scope,
    kindOf,
    rawOf: rawA?.categories ? Int8Array.from(rawA.categories, rawKind) : null,
    otherOf: otherA?.categories ? Int32Array.from(otherA.categories, (c) => persons.get(c) ?? -1) : null,
    buyOf: buyA?.categories ? Float32Array.from(buyA.categories, buyScore) : null,
    upm: unitsPerMetreOf(ds),
  };
  return {
    meta,
    cmp,
    yaw: ds.yaw,
    cols: { raw: rawA ?? null, other: otherA ?? null, place: placeA ?? null, weapon: weaponA ?? null, won: wonA ?? null, flashed: flashedA ?? null, buy: buyA ?? null },
    names: { teams: ds.teamLabels.slice(), places: placeA?.categories?.slice() ?? null, weapons: weaponA?.categories?.slice() ?? null },
  };
}

function chunk(p: CqbPrep, lo: number, n: number): { chunk: CqbChunk; transfer: ArrayBuffer[] } {
  const { chunk: c, transfer } = chunkAt(p.cmp, lo, n);
  const own = <T>(a: T & { buffer: ArrayBufferLike }): T => {
    transfer.push(a.buffer as ArrayBuffer);
    return a;
  };
  // Of a column only these rows: its whole array is not made for them.
  const cut = <T>(a: AttributeColumn | null): T | null => (a ? (own(copyRows(a, lo, lo + n)) as T) : null);
  const k = p.cols;
  return { chunk: { ...c, row0: lo, yaw: p.yaw ? own(p.yaw.slice(lo, lo + n)) : null, raw: cut(k.raw), other: cut(k.other), place: cut(k.place), weapon: cut(k.weapon), won: cut(k.won), flashed: cut(k.flashed), buy: cut(k.buy) }, transfer };
}

function named(m: CqbMetrics | undefined, ds: Dataset): CqbMetrics | undefined {
  if (m?.impact) for (const v of [...m.impact.wpa, ...m.impact.rapm]) v.person = ds.personLabels[v.personIndex] ?? `#${v.personIndex}`;
  if (m?.outcome) for (const v of [...m.outcome.best, ...m.outcome.worst]) v.person = ds.personLabels[v.personIndex] ?? `#${v.personIndex}`;
  return m;
}

interface Done {
  metrics?: CqbMetrics;
  flags?: Uint32Array;
}

/** On this thread: the tests and small data. */
export function cqbSync(ds: Dataset, scope: CompareScope): CqbMetrics | undefined {
  return syncWalk(ds, scope, false).metrics;
}

/** Each row's situation bits (`walk.ts` F_*), on this thread; null where the data cannot carry them. */
export function cqbFlagsSync(ds: Dataset, scope: CompareScope): Uint32Array | null {
  return syncWalk(ds, scope, true).flags ?? null;
}

function syncWalk(ds: Dataset, scope: CompareScope, flags: boolean): Done {
  const p = prepare(ds, scope);
  if (!p) return {};
  const w = createWalk({ upm: p.meta.upm, rows: flags ? ds.count : 0 });
  for (let lo = p.cmp.lo; lo < p.cmp.hi; lo += COMPARE_CHUNK) stepWalk(w, feedRows(p.meta, chunk(p, lo, Math.min(COMPARE_CHUNK, p.cmp.hi - lo)).chunk));
  if (flags) {
    const f = finishFlags(w);
    return { flags: f ? Uint32Array.from(f) : undefined };
  }
  return { metrics: named(finishCqb(w, p.names), ds) };
}

/**
 * In a worker; undefined when the data cannot carry it or the analysis fails (it never costs the report).
 * `counted`: the walk done already, over rows that are not here (`insights/core/run.ts`).
 */
export function walkCqb(p: CqbPrep | null, ds: Dataset, signal?: AbortSignal, counted?: Promise<Bag>): Promise<CqbMetrics | undefined> {
  return walkInWorker(p, 0, signal, counted).then((d) => named(d.metrics, ds));
}

/** Each row's situation bits, in a worker; null where the data cannot carry them. */
export function runCqbFlags(ds: Dataset, scope: CompareScope, signal?: AbortSignal): Promise<Uint32Array | null> {
  return walkInWorker(prepare(ds, scope), ds.count, signal).then((d) => d.flags ?? null);
}

/** `rows`: the dataset's, for each row's situation; 0 for the measures. */
function walkInWorker(p: CqbPrep | null, rows: number, signal?: AbortSignal, counted?: Promise<Bag>): Promise<Done> {
  if (!p) return Promise.resolve({});
  return new Promise((resolveP) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    let next = p.cmp.lo;
    let inFlight = 0;
    let over = false;
    const end = (d: Done = {}) => {
      if (over) return;
      over = true;
      worker.terminate();
      resolveP(d);
    };
    signal?.addEventListener('abort', () => end(), { once: true });
    const pump = () => {
      if (!over && inFlight < IN_FLIGHT && next < p.cmp.hi) {
        const n = Math.min(CHUNK, p.cmp.hi - next);
        const { chunk: c, transfer } = chunk(p, next, n);
        worker.postMessage({ type: 'chunk', chunk: c }, transfer);
        next += n;
        inFlight++;
        if (inFlight < IN_FLIGHT && next < p.cmp.hi) setTimeout(pump, 0);
      }
      if (!over && next >= p.cmp.hi && inFlight === 0) worker.postMessage({ type: 'finish', names: p.names });
    };
    worker.onmessage = (e: MessageEvent<{ type: 'ack' } | ({ type: 'done' } & Done)>) => {
      if (e.data.type === 'ack') {
        inFlight--;
        pump();
      } else end({ metrics: e.data.metrics, flags: e.data.flags });
    };
    worker.onerror = (e) => {
      console.warn('cqb worker failed', e.message);
      end();
    };
    if (signal?.aborted) return end();
    worker.postMessage({ type: 'start', meta: p.meta, rows });
    if (!counted) return pump();
    next = p.cmp.hi;
    counted.then((all) => {
      if (over) return;
      const { yaw, cols: k } = p;
      const bag = part(all, ['cqb.']);
      inFlight++;
      worker.postMessage({ type: 'counted', bag, has: { yaw: !!yaw, place: !!k.place, won: !!k.won, buy: !!k.buy, flashed: !!k.flashed } }, [bag.bytes]);
    }, () => end());
  });
}
