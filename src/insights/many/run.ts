/**
 * "Find what stands out" over many recordings without loading them: one is read by the app's core, put aside packed
 * on the disk (native/crates/core/src/shelf.rs) and let go, then the next; then the search goes over all of them as over
 * one load. What it holds has a limit whatever the number of recordings: one recording at a time, then the lists of
 * people and labels, the few rows the findings are judged from (`MOST_KEPT_MANY`) and the core's tables
 * (`MOST_PEOPLE`). Where that is not enough for all of them, the first ones are searched and it is said how many.
 */

import { inFrames } from '../../data/slices';
import { lineUpSides, lineUpSidesSliced } from '../../data/teamSides';
import type { Dataset } from '../../state/types';
import { FULL_SCOPE } from '../../volumes/stats';
import { searchAway } from '../away/run';
import { BagReader } from '../core/bag';
import type { CoreSearch } from '../core/few';
import { countable, keepPlan } from '../core/plan';
import type { SearchProgress } from '../run';
import type { InsightReport } from '../types';
import { MOST_KEPT_MANY } from './few';
import { ManyRecordings, type ShelfColumn } from './shelf';

/** People, each counted once a match, of one search (`MOST_UNITS` in shelf.rs, which counts them again). */
export const MOST_PEOPLE = 2_900_000;
/** Of the rows judged from, what the recordings may bring: some come with the search. */
const MOST_ROWS = 0.9 * MOST_KEPT_MANY;
/** The recordings' share of the way. */
const READING = 0.75;

/** What the search needs from outside: the app (`native.ts`), or a test. */
export interface ManyHost {
  /** Has the core read recording `i`; null where it cannot be read. */
  read(i: number): Promise<{ ds: Dataset; name: string } | null>;
  /** Lets go of a recording read. */
  drop(ds: Dataset): void;
  /** Puts one behind those of shelf `on` (0: a new one). */
  shelve(ds: Dataset, on: number, columns: ShelfColumn[]): Promise<{ handle: number }>;
  /** A search over a recording, or over a shelf. */
  search(handle: number, onWaiting: (waiting: boolean) => void): CoreSearch;
  close(handle: number): void;
}

export interface ManyProgress {
  /** Recordings done, of all. */
  done: number;
  of: number;
  /** 0 to 1 over everything. */
  all: number;
  /** The search over them, once they are all put aside. */
  search: SearchProgress | null;
  /** It stands still for a game that runs. */
  waiting: boolean;
}

export interface ManyResult {
  report: InsightReport;
  /** Recordings searched, and those left out: the same match again, without times or events, not readable, past the limits. */
  searched: number;
  same: number;
  bare: number;
  failed: number;
  over: number;
  /** The recording a match named in a finding is of: its place in the list given. */
  recordingOf(match: string): number | undefined;
}

export interface ManyOptions {
  name: string;
  signal?: AbortSignal;
  onProgress?: (p: ManyProgress) => void;
}

/** Nothing among the recordings can be searched. */
export class NothingToSearch extends Error {}

/** Searches recordings 0 to `count - 1`. Stopped, it rejects at once; what it had begun is let go behind it. */
export function searchMany(count: number, host: ManyHost, opts: ManyOptions): Promise<ManyResult> {
  const { signal } = opts;
  return new Promise((ok, no) => {
    const stopped = () => no(new DOMException('aborted', 'AbortError'));
    if (signal?.aborted) return stopped();
    signal?.addEventListener('abort', stopped, { once: true });
    go(count, host, opts).then(ok, no).finally(() => signal?.removeEventListener('abort', stopped));
  });
}

async function go(count: number, host: ManyHost, { name, signal, onProgress }: ManyOptions): Promise<ManyResult> {
  const many = new ManyRecordings();
  const left = { same: 0, bare: 0, failed: 0, over: 0 };
  /** The places in the list of the recordings put aside. */
  const at: number[] = [];
  const told: ManyProgress = { done: 0, of: count, all: 0, search: null, waiting: false };
  const tell = (p: Partial<ManyProgress>) => signal?.aborted || onProgress?.({ ...Object.assign(told, p) });
  const check = () => {
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
  };
  const onWaiting = (waiting: boolean) => tell({ waiting });
  let shelf = 0;
  let rows = 0;
  try {
    tell({});
    for (let i = 0; i < count; i++) {
      const got = await host.read(i).catch((e) => {
        console.warn('insights: a recording could not be read', e);
        return null;
      });
      if (!got) left.failed++;
      else
        try {
          check();
          const { ds } = got;
          if (!ds.native || !countable(ds)) left.bare++;
          else {
            // How many rows it brings; and a game that has begun is waited for here.
            const brought = await keptOf(host, ds, onWaiting, signal);
            check();
            if (at.length && (rows + brought > MOST_ROWS || many.units + ds.personLabels.length > MOST_PEOPLE)) {
              left.over = count - i;
              break;
            }
            const columns = await inFrames(many.adding(ds, got.name));
            if (typeof columns === 'string') left[columns]++;
            else {
              shelf = (await host.shelve(ds, shelf, columns)).handle;
              rows += brought;
              at.push(i);
            }
          }
        } finally {
          host.drop(got.ds);
        }
      check();
      tell({ done: i + 1, all: (READING * (i + 1)) / count });
    }
    if (!at.length) throw new NothingToSearch();
    const all = many.dataset(shelf, name);
    await lineUpSidesSliced(all);
    check();
    const report = await searchAway(
      lineUpSides(all),
      FULL_SCOPE,
      null,
      { signal, onProgress: (search) => tell({ search, all: Math.max(told.all, READING + (1 - READING) * search.all) }) },
      host.search(shelf, onWaiting),
    );
    return { report, searched: at.length, ...left, recordingOf: placesOf(many.places, at) };
  } finally {
    if (shelf) host.close(shelf);
  }
}

/** Holds on to nothing else of the search. */
const placesOf = (places: ReadonlyMap<string, number>, at: number[]) => (match: string): number | undefined => at[places.get(match) ?? -1];

/** The rows of a recording the findings would be judged from. */
async function keptOf(host: ManyHost, ds: Dataset, onWaiting: (waiting: boolean) => void, signal?: AbortSignal): Promise<number> {
  const core = host.search(ds.native!.handle, onWaiting);
  const stop = () => core.close();
  signal?.addEventListener('abort', stop, { once: true });
  try {
    return new BagReader(await core.keep(keepPlan(ds))).get('rows', 'u32').length;
  } finally {
    signal?.removeEventListener('abort', stop);
    core.close();
  }
}
