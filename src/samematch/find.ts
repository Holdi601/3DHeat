/**
 * The recordings among the files of a pick, and which of them show one match (docs/same-match.md). Thousands of files
 * cost a look at each one's list; only the few that could belong together are read.
 */

import { fileStem } from '../match/matches';
import { isContainer } from '../data/container';
import { headOf, keyOf, openRecording, readRecording, sameFrame, type Recording, type RecordingFiles, type RecordingHead } from './facts';
import type { Link } from './links';
import { layOrder, layTogether } from './lay';
import { mergeRecordings, titlesOf, type MergeReport } from './merge';
import { MAX_RECORDINGS } from './plan';
import { compare, compareHeads, gameKey, type Hindrance } from './recognise';

export interface UnitInfo {
  key: string;
  title: string;
  /** Its files in the pick: the recording first, then its match document and what else lies beside it. */
  files: number[];
}

export interface FoundGroup {
  keys: string[];
  verdict: 'same' | 'likely' | 'maybe';
  hindrance: Hindrance | 'size';
  /** Seconds the clocks can still be apart; null where nothing was looked into. */
  sure: number | null;
  names: number;
  ofNames: number;
}

export interface Found {
  units: UnitInfo[];
  groups: FoundGroup[];
  /** Nothing in the files speaks against all of them being one match: the user may say so. */
  open: boolean;
}

interface Unit extends UnitInfo {
  rec: RecordingFiles;
  head: RecordingHead;
  /** What may be the game's number of the match, before its document is read. */
  hint: string | null;
}

/** Up to this many recordings, each is compared with each. */
export const LOOK_ALL = 8;
/** Of more, only so many pairs are read. */
const LOOK_PAIRS = 24;
/** Recordings of one evening on one map that began within this of each other are looked into, in a big pick too. */
const NEAR_START_S = 900;
/** Rows of one merged match, all recordings together. */
export const MAX_ROWS = 12_000_000;

const TABLE = /\.(parquet|pq)$/i;
/** A number long enough to be a game's own of the match, in a file's name: a hint, checked against the document. */
const ID_HINT = /(?:^|[_\-. ])(\d{12,20}|[0-9a-f]{15,16})(?=$|[_\-. ])/i;

const hintIn = (s: unknown): string | null => (typeof s === 'string' ? (ID_HINT.exec(s)?.[1].toLowerCase() ?? null) : null);

async function pooled<T>(items: readonly T[], n: number, work: (x: T, i: number) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      for (let i = next++; i < items.length; i = next++) await work(items[i], i);
    }),
  );
}

/** The recordings in a pick: containers, and loose tables with what lies beside them. Nothing but lists are read. */
export async function unitsOf(files: readonly File[]): Promise<Unit[]> {
  const stems = new Map<string, number>();
  files.forEach((f, i) => TABLE.test(f.name) && stems.set(f.name.replace(TABLE, ''), i));
  const mains: number[] = [];
  const beside = new Map<string, number[]>();
  files.forEach((f, i) => {
    if (isContainer(f.name)) {
      mains.push(i);
      return;
    }
    // `a.flight.parquet` beside `a.parquet` is a part of `a`.
    let owner: string | null = null;
    for (let s = f.name, at = s.lastIndexOf('.'); at > 0; at = s.lastIndexOf('.')) {
      s = s.slice(0, at);
      if (stems.has(s) && stems.get(s) !== i) owner = s;
    }
    if (owner !== null) (beside.get(owner) ?? beside.set(owner, []).get(owner)!).push(i);
    else if (TABLE.test(f.name)) mains.push(i);
  });
  const out: (Unit | null)[] = mains.map(() => null);
  await pooled(mains, 16, async (i, k) => {
    const file = files[i];
    try {
      const more = isContainer(file.name) ? [] : (beside.get(file.name.replace(TABLE, '')) ?? []);
      const doc = more.find((j) => /\.match\.json$/i.test(files[j].name));
      const rec: RecordingFiles = { file, ...(doc !== undefined ? { doc: files[doc] } : {}) };
      const o = await openRecording(rec, false);
      if (!o.table) return;
      out[k] = { key: keyOf(file, o.manifest), title: fileStem(file.name), files: [i, ...more], rec, head: headOf(file, o), hint: hintIn(o.manifest?.match) ?? hintIn(fileStem(file.name)) };
    } catch {
      // Not a recording this reads: the load itself says so.
    }
  });
  // One file picked twice is one recording.
  const seen = new Set<string>();
  return out.filter((u): u is Unit => !!u && !seen.has(u.key) && !!seen.add(u.key));
}

/** Pairs worth a closer look, from the lists alone. */
function candidates(units: readonly Unit[]): [number, number][] {
  const out: [number, number][] = [];
  if (units.length <= LOOK_ALL) {
    for (let i = 0; i < units.length; i++) for (let j = i + 1; j < units.length; j++) out.push([i, j]);
    return out;
  }
  const by = new Map<string, number[]>();
  const add = (k: string, i: number) => {
    const g = by.get(k);
    if (g) g.push(i);
    else by.set(k, [i]);
  };
  units.forEach((u, i) => {
    const id = u.head.matchId ?? u.hint;
    if (id) add(`#${id}`, i);
    else if (u.head.map && u.head.started !== null) add(`${gameKey(u.head.game ?? '')}|${u.head.map}`, i);
  });
  let looked = 0;
  for (const [k, g] of by) {
    if (g.length < 2 || g.length > 64) continue;
    if (k[0] === '#') {
      for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) out.push([g[i], g[j]]);
      continue;
    }
    g.sort((a, b) => units[a].head.started! - units[b].head.started!);
    for (let i = 0; i < g.length; i++)
      for (let j = i + 1; j < g.length && units[g[j]].head.started! - units[g[i]].head.started! <= NEAR_START_S && looked < LOOK_PAIRS; j++) {
        out.push([g[i], g[j]]);
        looked++;
      }
  }
  return out;
}

/** Recordings read already, for the merge that may follow. */
export type Cache = Map<string, Recording>;

async function recordingOf(u: Unit, cache: Cache): Promise<Recording> {
  let r = cache.get(u.key);
  if (!r) cache.set(u.key, (r = await readRecording(u.rec)));
  return r;
}

/** What of a pick shows one match. Copies (one recording converted twice) are named by nobody: they are no second recording. */
export async function findSame(files: readonly File[], cache: Cache = new Map(), stop: () => boolean = () => false): Promise<Found> {
  const units = await unitsOf(files);
  const info = (): UnitInfo[] => units.map(({ key, title, files: f }) => ({ key, title, files: f }));
  if (units.length < 2) return { units: info(), groups: [], open: false };
  const pairs = candidates(units);
  // Who recorded them and the game's own number stand in the match documents.
  const wanted = [...new Set(pairs.flat())];
  await pooled(wanted, 8, async (i) => {
    const u = units[i];
    const o = await openRecording(u.rec).catch(() => null);
    if (!o?.table) return;
    u.head = headOf(u.rec.file, o);
    if (u.head.recorder) u.title = u.head.recorder;
  });
  let open = units.length <= LOOK_ALL;
  const links: { i: number; j: number; g: Omit<FoundGroup, 'keys'> }[] = [];
  const copyOf = new Map<number, number>();
  let read = 0;
  for (const [i, j] of pairs) {
    if (stop()) return { units: info(), groups: [], open: false };
    if (copyOf.has(i) || copyOf.has(j)) continue;
    const said = compareHeads(units[i].head, units[j].head);
    if (said === 'no' || said === 'copy') open = false;
    if (said === 'no') continue;
    if (said === 'copy') {
      copyOf.set(j, i);
      continue;
    }
    // Two people's recordings by the game's own number: known without reading them, in a pick of many.
    const [ra, rb] = [units[i].head.recorder, units[j].head.recorder];
    if (said === 'same' && units.length > LOOK_ALL && ra && rb && ra !== rb) {
      links.push({ i, j, g: { verdict: 'same', hindrance: null, sure: null, names: 0, ofNames: 0 } });
      continue;
    }
    if (read >= LOOK_PAIRS) continue;
    read++;
    try {
      const a = await recordingOf(units[i], cache);
      const b = await recordingOf(units[j], cache);
      if (a.facts.rows + b.facts.rows > MAX_ROWS) {
        if (said === 'same') links.push({ i, j, g: { verdict: 'same', hindrance: 'size', sure: null, names: 0, ofNames: 0 } });
        continue;
      }
      const c = compare(a, b);
      if (c.verdict === 'copy') {
        open = false;
        copyOf.set(units[i].rec.file.size >= units[j].rec.file.size ? j : i, i);
      }
      else if (c.verdict !== 'no') links.push({ i, j, g: { verdict: c.verdict, hindrance: c.hindrance, sure: c.align?.sure ?? null, names: c.names, ofNames: c.ofNames } });
    } catch {
      // A table without positions or times: nothing to compare.
    } finally {
      // Of many, only the last ones are kept.
      if (units.length > LOOK_ALL) for (const k of [...cache.keys()].slice(0, -4)) cache.delete(k);
    }
  }
  // Pairs to groups.
  const root = units.map((_, i) => i);
  const top = (i: number): number => (root[i] === i ? i : (root[i] = top(root[i])));
  const use = links.filter((l) => !copyOf.has(l.i) && !copyOf.has(l.j));
  for (const l of use) root[top(l.j)] = top(l.i);
  const groups = new Map<number, { units: Set<number>; g: Omit<FoundGroup, 'keys'> }>();
  const least = { same: 0, likely: 1, maybe: 2 };
  for (const l of use) {
    const r = top(l.i);
    const at = groups.get(r);
    if (!at) {
      groups.set(r, { units: new Set([l.i, l.j]), g: { ...l.g } });
      continue;
    }
    at.units.add(l.i).add(l.j);
    if (least[l.g.verdict] > least[at.g.verdict]) at.g.verdict = l.g.verdict;
    at.g.hindrance ??= l.g.hindrance;
    if (l.g.sure !== null) at.g.sure = Math.max(at.g.sure ?? 0, l.g.sure);
    at.g.names = Math.max(at.g.names, l.g.names);
    at.g.ofNames = Math.max(at.g.ofNames, l.g.ofNames);
  }
  return { units: info(), groups: [...groups.values()].filter((g) => g.units.size <= MAX_RECORDINGS).map((g) => ({ keys: [...g.units].map((i) => units[i].key), ...g.g })), open };
}

export interface Joined {
  link: Link;
  file: File;
  report: MergeReport;
  /** The merged recordings' files in the pick: this one stands for all of them. */
  files: number[];
  /** Of those, the recordings themselves. */
  mains: number[];
}

export class CannotJoin extends Error {
  constructor(readonly why: 'frame' | 'time' | 'people' | 'size' | 'read') {
    super(why);
  }
}

/** The merged match of a link's recordings. */
export async function joinUnits(units: readonly Unit[], link: Link, cache: Cache, onProgress: (f: number) => void = () => {}): Promise<Joined> {
  const mine = link.keys.map((k) => units.find((u) => u.key === k)).filter((u): u is Unit => !!u);
  const recs: Recording[] = [];
  for (const u of mine) {
    recs.push(
      await recordingOf(u, cache).catch(() => {
        throw new CannotJoin('read');
      }),
    );
    onProgress((0.3 * recs.length) / mine.length);
  }
  if (recs.reduce((n, r) => n + r.facts.rows, 0) > MAX_ROWS) throw new CannotJoin('size');
  if (recs.some((r) => !sameFrame(recs[0].facts.hints, r.facts.hints))) throw new CannotJoin('frame');
  const order = layOrder(recs);
  const laid = layTogether(order.map((i) => recs[i]), new Map(Object.entries(link.hand ?? {})));
  if (laid.some((l) => !l)) throw new CannotJoin('time');
  // Whoever asks for it - the button, an answer remembered, the Library, a session's host: numbers would be wrong.
  if (laid.some((l) => l!.pairs.some((p) => p.unsure.length))) throw new CannotJoin('people');
  const { file, report } = await mergeRecordings(laid.map((l, k) => ({ ...l!, files: mine[order[k]].rec })), (f) => onProgress(0.3 + 0.7 * f));
  const mains = order.map((i) => mine[i].files[0]);
  return { link, file, report, files: mine.flatMap((u) => u.files), mains };
}

/** Every link whose recordings are all in the pick, merged; one that cannot be is named in `failed`. */
export async function joinLinks(files: readonly File[], links: readonly Link[], cache: Cache = new Map(), onProgress: (f: number) => void = () => {}): Promise<{ units: UnitInfo[]; joined: Joined[]; failed: { link: Link; why: CannotJoin['why'] }[] }> {
  const units = await unitsOf(files);
  const here = new Set(units.map((u) => u.key));
  const used = new Set<string>();
  // The most recordings first: three as one stand before two of them as one.
  const todo = [...links]
    .sort((a, b) => b.keys.length - a.keys.length)
    .filter((l) => l.keys.length >= 2 && l.keys.length <= MAX_RECORDINGS && l.keys.every((k) => here.has(k) && !used.has(k)) && (l.keys.forEach((k) => used.add(k)), true));
  const joined: Joined[] = [];
  const failed: { link: Link; why: CannotJoin['why'] }[] = [];
  for (const [i, link] of todo.entries()) {
    try {
      joined.push(await joinUnits(units, link, cache, (f) => onProgress((i + f) / todo.length)));
    } catch (e) {
      failed.push({ link, why: e instanceof CannotJoin ? e.why : 'read' });
    }
    if (todo.length > 2) for (const k of link.keys) cache.delete(k);
  }
  const of = titlesOf(units.map((u) => ({ rec: { recorder: u.head.recorder, name: u.title } })));
  return { units: units.map((u, i) => ({ key: u.key, title: of[i], files: u.files })), joined, failed };
}
