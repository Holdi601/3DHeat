/**
 * The page's side of the detector: which picked files are matches it can
 * read, a pool of workers that analyse them (each match once, kept), the one
 * that judges them all together, and the state the "Suspicious play" panel
 * shows. Nothing heavy runs on the page itself.
 */

import { create } from 'zustand';
import { detectBudgets } from '../data/memory';
import { expandContainerFiles } from '../data/container';
import type { ExplainRequest, ExplainResult } from './explain';
import { useInsights } from '../insights/store';
import { useStore } from '../state/store';
import { allGames } from './registry';
import { DEFAULT_PRIOR, type Scored } from './score';
import type { Dataset } from '../state/types';
import { withSuspicion } from './toInsights';
import type { MatchInfo } from './worker';
import { beginsWithName } from '../data/matchNames';

export interface MatchRef {
  game: string;
  files: File[];
  /** Table file name without `.parquet`: the match. */
  name: string;
}

interface SuspicionState {
  /** Matches found among the files handed in (the loaded data, or the panel's own picks). */
  refs: MatchRef[];
  /** Files looked through that had no `view` sidecar (converted before 1.5.0): count, for the hint. */
  withoutView: number;
  running: boolean;
  done: number;
  total: number;
  failed: string[];
  results: MatchInfo[];
  scored: Scored | null;
  /** The loaded data (its id) when the check began; null with none. */
  dataset: string | null;
  prior: number;
  player: string | null;
  situation: number | null;
  explain: ExplainResult | null;
  explaining: boolean;
  set: (p: Partial<SuspicionState>) => void;
}

export const useSuspicion = create<SuspicionState>((set) => ({
  refs: [],
  withoutView: 0,
  running: false,
  done: 0,
  total: 0,
  failed: [],
  results: [],
  scored: null,
  dataset: null,
  prior: DEFAULT_PRIOR,
  player: null,
  situation: null,
  explain: null,
  explaining: false,
  set: (p) => set(p),
}));

/** The files of the data loaded through the source panel (tables, sidecars, documents), for "use loaded data". */
let loadedFiles: File[] = [];

export function noteLoadedFiles(files: File[]): void {
  loadedFiles = files.slice();
}

export function loadedFilesForSuspicion(): File[] {
  return loadedFiles;
}

/** Find the matches among files (containers opened), for every game the detector knows. */
export async function findMatches(files: File[]): Promise<{ refs: MatchRef[]; withoutView: number }> {
  const expanded = await expandContainerFiles(files);
  const refs: MatchRef[] = [];
  const seen = new Set<string>();
  for (const g of allGames()) {
    for (const group of await g.matches(expanded)) {
      const name = group[0].name.replace(/\.parquet$/i, '');
      if (seen.has(name)) continue;
      seen.add(name);
      refs.push({ game: g.game, files: group, name });
    }
  }
  const tables = expanded.filter((f) => /\.parquet$/i.test(f.name) && !/\.(view|events|props|strings|packets|messages|flight|entities|units|combatlog|raw|objectives)\.parquet$/i.test(f.name));
  return { refs, withoutView: Math.max(0, tables.length - refs.length) };
}

// ---------------------------------------------------------------- the workers

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  progress?: (f: number) => void;
}

const pool: { worker: Worker; busy: number }[] = [];
let judge: Worker | null = null;
const pending = new Map<number, Pending>();
let nextId = 1;

function poolSize(): number {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
  let n = Math.max(1, Math.min(4, cores - 2));
  try {
    // About 600 MB a worker while a match is read.
    const b = detectBudgets();
    if (b.ram > 0) n = Math.max(1, Math.min(n, Math.floor(b.ram / 600e6)));
  } catch {
    /* no budget known: the core count decides */
  }
  return n;
}

/** An answer from any of the workers. */
function settle(data: { id: number; ok?: boolean; result?: unknown; error?: string; progress?: number }): boolean {
  const p = pending.get(data.id);
  if (!p) return false;
  if (data.progress !== undefined) {
    p.progress?.(data.progress);
    return false;
  }
  pending.delete(data.id);
  if (data.ok) p.resolve(data.result);
  else p.reject(new Error(data.error ?? 'failed'));
  return true;
}

function judgeWorker(): Worker {
  if (!judge) {
    judge = new Worker(new URL('./scoreWorker.ts', import.meta.url), { type: 'module' });
    judge.onmessage = (ev) => settle(ev.data);
  }
  return judge;
}

function askJudge<T>(msg: Record<string, unknown>): Promise<T> {
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    judgeWorker().postMessage({ id, ...msg });
  });
}

function worker(): { worker: Worker; busy: number } {
  if (!pool.length) {
    for (let k = 0; k < poolSize(); k++) {
      const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (ev) => {
        if (!settle(ev.data)) return;
        const slot = pool.find((x) => x.worker === w);
        if (slot) slot.busy--;
      };
      const { port1, port2 } = new MessageChannel();
      w.postMessage({ kind: 'judge', port: port1 }, [port1]);
      judgeWorker().postMessage({ kind: 'port', port: port2 }, [port2]);
      pool.push({ worker: w, busy: 0 });
    }
  }
  return pool.reduce((a, b) => (b.busy < a.busy ? b : a));
}

function ask<T>(msg: Record<string, unknown>, progress?: (f: number) => void, pin?: Worker): Promise<T> {
  const id = nextId++;
  const slot = pin ? pool.find((x) => x.worker === pin) ?? worker() : worker();
  slot.busy++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, progress });
    slot.worker.postMessage({ id, ...msg });
  });
}

/** Analyse every match (ones read before come back at once) and judge them together. */
export async function runSuspicion(refs: MatchRef[]): Promise<void> {
  const st = useSuspicion.getState();
  if (st.running) return;
  st.set({ running: true, dataset: useStore.getState().dataset?.id ?? null, done: 0, total: refs.length, failed: [], results: [], scored: null, player: null, situation: null, explain: null });
  const results: MatchInfo[] = [];
  const failed: string[] = [];
  let done = 0;
  let scored: Scored | null = null;
  try {
    await askJudge({ kind: 'begin' });
    await Promise.all(
      refs.map((r, ref) =>
        ask<MatchInfo>({ kind: 'analyse', ref, game: r.game, files: r.files })
          .then((res) => results.push(res))
          .catch(() => failed.push(r.name))
          .finally(() => useSuspicion.getState().set({ done: ++done })),
      ),
    );
    results.sort((a, b) => a.match.localeCompare(b.match));
    if (results.length) scored = await askJudge<Scored | null>({ kind: 'score', prior: useSuspicion.getState().prior, matches: results.length });
  } finally {
    useSuspicion.getState().set({ running: false, results, scored, failed });
    tellInsights();
  }
}

// ---------------------------------------------------------------- "Find what stands out"

/** The report as this module left it. */
let told: unknown = null;

/** Whether the loaded data has a match that was checked: the same data, or the same matches loaded again. */
function holdsChecked(ds: Dataset, dataset: string | null, results: readonly MatchInfo[]): boolean {
  return ds.id === dataset || !!ds.sessionLabels?.some((l) => results.some((r) => beginsWithName(l, r.match)));
}

/** Players worth a look go to the end of the findings, while those are about the matches that were checked. */
function tellInsights(): void {
  const { scored, dataset, running, results } = useSuspicion.getState();
  const ins = useInsights.getState();
  const ds = useStore.getState().dataset;
  if (!scored || running || !ds || !holdsChecked(ds, dataset, results) || !ins.report || ins.running || ins.partial || !ins.key?.startsWith(`${ds.id}|`)) return;
  told = withSuspicion(ins.report, scored, ds.personLabels);
  ins.set({ report: told as typeof ins.report });
}

// A new search brings a report without them.
useInsights.subscribe((s, old) => {
  if (s.report && s.report !== told && (s.report !== old.report || s.running !== old.running)) tellInsights();
});

let latest = 0;
/** Judge again (another idea of how common help is); only the last of several quick changes is shown. */
export async function rescore(prior: number): Promise<void> {
  const st = useSuspicion.getState();
  st.set({ prior });
  if (!st.results.length || st.running) return;
  const mine = ++latest;
  await new Promise((r) => setTimeout(r, 120));
  if (mine !== latest) return;
  const scored = await askJudge<Scored | null>({ kind: 'score', prior, matches: st.results.length });
  if (mine === latest && useSuspicion.getState().results === st.results) {
    useSuspicion.getState().set({ scored });
    tellInsights();
  }
}

/** Forget the matches checked before (kept on this PC to compare with). */
export async function forgetChecked(): Promise<void> {
  await askJudge({ kind: 'forget' });
  await rescore(useSuspicion.getState().prior);
}

/** The full story of one moment, read by a worker from the match's files. */
export async function explain(ref: MatchRef, q: ExplainRequest): Promise<ExplainResult> {
  return ask<ExplainResult>({ kind: 'explain', game: ref.game, files: ref.files, ...q });
}

export function stopSuspicionWorkers(): void {
  for (const p of pool) p.worker.terminate();
  pool.length = 0;
  judge?.terminate();
  judge = null;
  pending.clear();
}
