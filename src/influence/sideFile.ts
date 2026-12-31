/**
 * Influences from each match's side file (`<match>.influences.parquet`, the `influences` member of its `.3dheat`,
 * docs/influences.md): never rows of the main table, so they count in no heat, event list or row count. Read in a
 * worker the first time a card, sign or line asks for a dataset's influences, never at load or on the frame path.
 * Registered as `side file`.
 *
 * Each match of the load (`matchesOf`) is matched to its file by name; its rows' unit is found by the main table's
 * person column, their session is the match's (a match of rounds: its first round, and the later rounds through
 * `InfluenceSpan.sessions`). A match whose file has no side file is "not recorded" (`influenceRecorded`).
 */

import type { Dataset } from '../state/types';
import { isContainer } from '../data/container';
import { rowReader } from '../data/packed';
import { sliced, type SliceJob } from '../data/slices';
import { rowsOf } from '../state/lineage';
import { fileStem, matchesSteps, type MatchEntry } from '../match/matches';
import { clockOrigin, SpanJoiner, type InfluenceRow } from './rows';
import { isInfluenceSideFile, type SideRead } from './sideFileRead';
import { registerInfluenceSource, type InfluenceSpan } from './types';

/** Reads one file's side table (the worker; tests hand in their own). */
export type SideReader = (file: File, keys: string[]) => Promise<SideRead>;

let files = new Map<string, File>();
let gen = 0;
let reader: SideReader | null = null;

/** Takes over from the last load: its containers and loose side files, by match name. */
export function registerInfluenceFiles(list: readonly File[]): void {
  files = new Map();
  gen++;
  for (const f of list) {
    if (!isContainer(f.name) && !isInfluenceSideFile(f.name)) continue;
    const stem = fileStem(f.name).replace(/\.influences$/i, '');
    // A loose side file wins over the container beside it: it is the one the converter wrote last.
    if (!files.has(stem) || isInfluenceSideFile(f.name)) files.set(stem, f);
  }
}

/** For tests: read side files with `r` instead of the worker. */
export function setSideReader(r: SideReader | null): void {
  reader = r;
}

let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, (r: SideRead) => void>();

function workerRead(file: File, keys: string[]): Promise<SideRead> {
  if (!worker) {
    worker = new Worker(new URL('./sideFileWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const done = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      done?.(e.data);
    };
    // A worker that cannot start or dies: every read still waiting is unreadable, and the next one starts a new worker.
    worker.onerror = () => {
      worker?.terminate();
      worker = null;
      const all = [...waiting.values()];
      waiting.clear();
      for (const done of all) done({ status: 'unreadable', version: '', rows: [] });
    };
  }
  const id = nextId++;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    worker!.postMessage({ id, file, keys });
  });
}

/** The columns a side file's unit may be named by: the main table's person column first. */
function keysOf(d: Dataset): string[] {
  const own = d.roleColumns?.person;
  return [...new Set([...(own ? [own] : []), 'name', 'who', 'player', 'entity', 'person'])];
}

interface Result {
  spans: InfluenceSpan[];
  /** Session -> how its match's side file was read. Sessions of no match file are absent. */
  recorded: Map<number, SideStatus>;
}


/** Each match's sessions, by start: one for a match that is a session, its rounds for a match of rounds. */
function* sessionsOf(d: Dataset, entries: readonly MatchEntry[], via: string, column: string | undefined): Generator<void, number[][], void> {
  if (via === 'session') return entries.map((e) => [e.index]);
  if (!d.sessionId || d.sessionLabels.length < 2 || via !== 'column' || !column) return entries.map(() => [0]);
  const a = d.attrs.find((x) => x.name === column);
  if (!a?.categories) return entries.map(() => [0]);
  const at = rowReader(a);
  const byMatch = new Map<number, Set<number>>();
  for (let r0 = 0; r0 < d.count; r0 += 1 << 16) {
    const end = Math.min(d.count, r0 + (1 << 16));
    for (let r = r0; r < end; r++) {
      const m = at(r);
      let s = byMatch.get(m);
      if (!s) byMatch.set(m, (s = new Set()));
      s.add(d.sessionId[r]);
    }
    yield;
  }
  const start = d.sessionStart;
  return entries.map((e) => [...(byMatch.get(e.index) ?? [])].sort((x, y) => (start ? start[x] - start[y] : x - y)));
}

interface Plan {
  sessions: number[][];
  keys: string[];
  /** Each match's file to read, or null for a match of no file. */
  asked: (File | null)[];
}

/** Which file each match of the load is read from (a slice a frame: the matches' spans are worked out first). */
function* planSteps(d: Dataset, mine: Map<string, File>): SliceJob<Plan> {
  const set = yield* matchesSteps(d);
  const entries = set.entries;
  const sessions = yield* sessionsOf(d, entries, set.via, set.column);
  const only = mine.size === 1 && entries.length === 1 ? [...mine.values()][0] : null;
  const asked = entries.map((e) => (e.file ? mine.get(e.file) : undefined) ?? mine.get(e.id) ?? only ?? null);
  return { sessions, keys: keysOf(d), asked };
}

/** The spans of the side files read: a few hundred rows a match, at once. */
function build(d: Dataset, plan: Plan, answers: readonly (SideRead | null)[]): Result {
  const person = new Map<string, number>();
  d.personLabels.forEach((l, i) => person.set(l, i));
  const origin = clockOrigin(d);
  const joiner = new SpanJoiner(origin);
  const recorded = new Map<number, SideStatus>();
  const later = new Map<number, number[]>();
  const starts = d.sessionStart;
  answers.forEach((a, i) => {
    if (!plan.asked[i] || !a) return;
    const ss = plan.sessions[i];
    for (const s of ss) recorded.set(s, a.status);
    if (a.status !== 'ok') return;
    // A match of rounds: each row on the round it starts in (the last to begin by then), an open one in the later
    // rounds too (`SpanJoiner.finish`).
    ss.forEach((s, j) => later.set(s, ss.slice(j + 1)));
    const roundAt = (t: number): number => {
      if (ss.length < 2 || !starts) return ss[0] ?? 0;
      let at = ss[0];
      for (const s of ss) if (starts[s] <= t) at = s;
      return at;
    };
    const key = plan.keys.find((k) => a.rows.length > 0 && k in a.rows[0]);
    let row: Record<string, unknown> = {};
    const r: InfluenceRow = {
      row: -1,
      session: ss[0] ?? 0,
      person: -1,
      unit: '',
      time: 0,
      text: (n) => {
        const v = row[n];
        return v === null || v === undefined ? '' : String(v);
      },
      num: (n) => {
        const v = row[n];
        return typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : NaN;
      },
    };
    for (const x of a.rows) {
      row = x;
      const unit = key ? String(x[key] ?? '') : '';
      r.unit = unit;
      r.person = person.get(unit) ?? -1;
      const t = typeof x.time === 'number' ? x.time : typeof x.time === 'bigint' ? Number(x.time) : 0;
      r.time = t - origin;
      const from = r.num('inflFrom');
      r.session = roundAt(Number.isFinite(from) ? from - origin : r.time);
      joiner.add(r);
    }
  });
  // A match with no file beside others that have one: not recorded, rather than nothing on.
  if (recorded.size) plan.sessions.forEach((ss, i) => plan.asked[i] || ss.forEach((s) => recorded.has(s) || recorded.set(s, 'missing')));
  return { spans: joiner.finish((s) => (later.get(s)?.length ? later.get(s)! : null)), recorded };
}

interface Held {
  gen: number;
  mine: Map<string, File>;
  key: object;
  answers: (SideRead | null)[] | null;
  left: number;
  result: Result | null;
}

const plans = new WeakMap<object, Plan>();
const planJobs = new WeakMap<object, SliceJob<Plan>>();
const held = new WeakMap<Dataset, Held>();

function heldOf(base: Dataset): Held | null {
  const h = held.get(base);
  return h && h.gen === gen ? h : null;
}

function resultOf(d: Dataset): Result | undefined {
  const base = rowsOf(d);
  let h = heldOf(base);
  if (!h) held.set(base, (h = { gen, mine: files, key: {}, answers: null, left: 0, result: null }));
  if (h.result) return h.result;
  const plan = sliced(plans, planJobs, h.key, () => planSteps(base, h!.mine));
  if (!plan) return undefined;
  if (!h.answers) {
    const mine = h;
    const read = reader ?? workerRead;
    mine.answers = plan.asked.map(() => null);
    plan.asked.forEach((f, i) => {
      if (!f) return;
      mine.left++;
      const done = (r: SideRead) => {
        mine.answers![i] = r;
        mine.left--;
      };
      void read(f, plan.keys).then(done, () => done({ status: 'unreadable', version: '', rows: [] }));
    });
  }
  if (h.left > 0) return undefined;
  h.result = build(base, plan, h.answers!);
  return h.result;
}

/** The dataset's influences from its matches' side files: undefined while being read, null when the load has none. */
export function influenceSideSpans(d: Dataset): readonly InfluenceSpan[] | null | undefined {
  if (!files.size) return null;
  const r = resultOf(d);
  if (!r) return undefined;
  return r.spans.length ? r.spans : null;
}

/** How a match's side file was read: `ok`, `missing` (not recorded for this match), `newer` (a format this 3DHeat does not read yet), `unreadable`. */
export type SideStatus = SideRead['status'];

/**
 * How a session's match has its influences: its side file's status, null when unknown (not read yet, or the session is
 * of no match file). With `session` -1: `ok` when any match has them.
 */
export function influenceStatus(d: Dataset | null, session: number): SideStatus | null {
  if (!d || !files.size) return null;
  const r = heldOf(rowsOf(d))?.result;
  if (!r) return null;
  if (session < 0) return r.recorded.size ? ([...r.recorded.values()].includes('ok') ? 'ok' : [...r.recorded.values()][0]) : null;
  return r.recorded.get(session) ?? null;
}

/** Whether a session's match has its influences recorded: false only without a side file. Null when unknown. */
export function influenceRecorded(d: Dataset | null, session: number): boolean | null {
  const s = influenceStatus(d, session);
  return s === null ? null : s === 'missing' ? false : s === 'ok' ? true : null;
}

registerInfluenceSource('side file', influenceSideSpans);
