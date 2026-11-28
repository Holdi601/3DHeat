/**
 * The page's side of the detector: which picked files are matches it can
 * read, a pool of workers that analyse them (each match once, cached), the
 * scoring over all of them, and the state the "Suspicious play" panel shows.
 */

import { create } from 'zustand';
import { detectBudgets } from '../data/memory';
import { expandContainerFiles } from '../data/container';
import type { MatchResult } from './analyse';
import type { ExplainRequest, ExplainResult } from './explain';
import { allGames } from './registry';
import { DEFAULT_PRIOR, scoreAll, type Scored } from './score';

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
  results: MatchResult[];
  scored: Scored | null;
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

function worker(): { worker: Worker; busy: number } {
  if (!pool.length) {
    for (let k = 0; k < poolSize(); k++) {
      const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (ev: MessageEvent<{ id: number; ok?: boolean; result?: unknown; error?: string; progress?: number }>) => {
        const p = pending.get(ev.data.id);
        if (!p) return;
        if (ev.data.progress !== undefined) {
          p.progress?.(ev.data.progress);
          return;
        }
        pending.delete(ev.data.id);
        const slot = pool.find((x) => x.worker === w);
        if (slot) slot.busy--;
        if (ev.data.ok) p.resolve(ev.data.result);
        else p.reject(new Error(ev.data.error ?? 'failed'));
      };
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

/** Analyse every match (cached ones come back at once) and score them together. */
export async function runSuspicion(refs: MatchRef[]): Promise<void> {
  const st = useSuspicion.getState();
  if (st.running) return;
  st.set({ running: true, done: 0, total: refs.length, failed: [], results: [], scored: null, player: null, situation: null, explain: null });
  const results: MatchResult[] = [];
  const failed: string[] = [];
  let done = 0;
  await Promise.all(
    refs.map((r) =>
      ask<MatchResult>({ kind: 'analyse', game: r.game, files: r.files })
        .then((res) => results.push(res))
        .catch(() => failed.push(r.name))
        .finally(() => useSuspicion.getState().set({ done: ++done })),
    ),
  );
  results.sort((a, b) => a.match.localeCompare(b.match));
  const scored = results.length ? scoreAll(results, { prior: useSuspicion.getState().prior }) : null;
  useSuspicion.getState().set({ running: false, results, scored, failed });
}

/** Score again (a new prior). */
export function rescore(prior: number): void {
  const st = useSuspicion.getState();
  st.set({ prior, scored: st.results.length ? scoreAll(st.results, { prior }) : null });
}

/** The full story of one moment, read by a worker from the match's files. */
export async function explain(ref: MatchRef, q: ExplainRequest): Promise<ExplainResult> {
  return ask<ExplainResult>({ kind: 'explain', game: ref.game, files: ref.files, ...q });
}

export function stopSuspicionWorkers(): void {
  for (const p of pool) p.worker.terminate();
  pool.length = 0;
  pending.clear();
}
