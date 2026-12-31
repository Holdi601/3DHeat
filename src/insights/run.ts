/**
 * Running the insights off the main thread, the way the volume comparison
 * runs (`volumes/compareRun.ts`, whose preparation and chunking this shares):
 * slices of the columns copied over a few at a time, the worker folding each
 * into its grids and asking for the next. The level's vertices go first, in
 * slices too, for the geometry density the cover detector reads.
 */

import { unitsPerMetreOf } from '../data/worldUnits';
import { ACTORS, CANON, EVENT_KINDS, VEHICLE_CLASSES } from '../data/canonical';
import type { ModelLevel, Level } from '../render/level';
import { copyRows } from '../data/packed';
import type { AttributeColumn, Dataset } from '../state/types';
import { deathsSteps, ghostRowsSteps } from '../data/deaths';
import { inFrames } from '../data/slices';
import type { CompareScope } from '../volumes/compare';
import { chunkAt, COMPARE_CHUNK, prepareCompare } from '../volumes/compareRun';
import { rowShown } from '../volumes/compare';
import type { FilterSpec } from '../state/types';
import { matchesOf, pickedMatches, type MatchEntry } from '../match/matches';
import { storySteps, type StoryResult } from './story';
import { conditionSteps } from './conditions';
import { rowMatch, validateSteps } from './validate';
import { fightSteps, type FightTable } from './fights';
import type { InsightNames } from './detectors';
import { FDR, finishInsights, judgedOn, type ReportInfo } from './engine';
import { createInsightJob, gridFor, stepInsight, stepLevel, type InsightChunk, type InsightMeta } from './pass';
import { createLensJob, safeFinishLens, stepLens, stepLensLevel, type LensOptions } from './lensMetrics';
import type { Insight, InsightReport } from './types';
import { insightView, sideNames, teamsView, type InsightView } from './view';
import { cqbSync, runCqb } from './cqb/run';
import { mergeOutcome } from './outcomeInsights';
import { behaviourColumns, createBehaviourJob, finishBehaviour, stepBehaviour, type BehaviourColumns } from './behaviour/feed';

const IN_FLIGHT = 3;
/** Rows a chunk to the worker: copied between two frames. */
const CHUNK = 1 << 16;
/** Level floats a slice. */
const LEVEL_CHUNK = 6 << 18;

function taxonomyMap(ds: Dataset, column: string, kinds: readonly string[]): Int8Array | null {
  const a = ds.attrs.find((c) => c.name === column);
  if (!a || !a.categories) return null;
  return Int8Array.from(a.categories, (c) => kinds.indexOf(c));
}

/**
 * World units in a metre, for sizes and the grid: from the file's entity size
 * (as the replay reckons it), but only where that clearly says the data is not
 * in metres (inches, centimetres); a person a little wider or narrower than
 * 0.8 m is still metres.
 */
export function unitsPerMetre(ds: Dataset): number {
  const u = unitsPerMetreOf(ds);
  return u >= 3 ? u : 1;
}

/** The analysis covers the whole time; the filters, hidden groups and match picked still apply. */
export function analysisScope(sc: CompareScope): CompareScope {
  return { ...sc, timeLo: -Infinity, timeHi: Infinity, lifetimeNow: null };
}

interface Prep {
  /** The data as loaded, and as counted (`view.ts`). */
  from: Dataset;
  view: InsightView;
  ds: Dataset;
  meta: InsightMeta;
  scope: CompareScope;
  cmp: ReturnType<typeof prepareCompare>;
  level: ModelLevel | null;
  names: InsightNames;
  info: ReportInfo;
  lens: LensOptions;
  shooterCol: AttributeColumn | null;
  /** Round and loadout columns for the behaviour analysis, where the data has them. */
  bcols: BehaviourColumns | null;
  /** Rows left out of every count: a death said again, a wreck's positions (`ghostRows`). */
  ghost: Uint8Array | null;
  /** The rows covered (null for all) and their kills and deaths, once read (`readFights`). */
  shown: Uint8Array | null;
  fights: FightTable | null;
}

function* prepare(from: Dataset, sc: CompareScope, level: Level | null): Generator<void, Prep, void> {
  const scope = analysisScope(sc);
  const shownAll = !scope.groupShown || scope.groupShown.every((v) => v !== 0);
  const view = yield* insightView(from, scope.session < 0 && shownAll);
  const ds = view.ds;
  // The table of shown groups counts by team: with every one shown it says nothing, and the sides may be other ones now.
  if (shownAll) scope.groupShown = null;
  const cmp = prepareCompare(ds, [], scope, null);
  // No directions: the insights do not read them, and the view yaw would be packed here, row by row.
  cmp.meta.hasDir = false;
  const b = ds.bounds;
  const ev = (k: string) => EVENT_KINDS.indexOf(k as (typeof EVENT_KINDS)[number]);
  const meta: InsightMeta = {
    ...cmp.meta,
    grid: gridFor(b.minX, b.minZ, b.maxX, b.maxZ, unitsPerMetre(ds)),
    targetMap: taxonomyMap(ds, CANON.targetClass, VEHICLE_CLASSES),
    spawn: ev('spawn'),
    contact: ['fire', 'launch', 'hit', 'damage', 'kill', 'death'].map(ev),
  };
  const shooter = shooterOf(ds);
  const model = level && level.kind === 'model' && !level.stream && level.vertices.length > 0 ? level : null;
  return {
    from,
    view,
    ds,
    meta,
    scope,
    cmp,
    level: model,
    names: {
      events: EVENT_KINDS,
      classes: VEHICLE_CLASSES,
      actors: ACTORS,
      teams: ds.teamLabels.slice(),
      eventColumn: CANON.event,
      classColumn: CANON.vehicleClass,
      actorColumn: CANON.actor,
    },
    info: {
      name: ds.name,
      rows: ds.count,
      hasLevel: !!model,
      upm: unitsPerMetre(ds),
      sessionUnit: view.unit,
      manyMaps: view.manyMaps,
    },
    // Units in a metre, as the replay reckons it (`replayData.unitsPerMetre`): from the file's entity size.
    lens: { upm: unitsPerMetreOf(ds), events: { launch: ev('launch'), fire: ev('fire'), takeoff: ev('takeoff'), landing: ev('landing') }, shooterMap: shooter?.map },
    shooterCol: shooter?.col ?? null,
    bcols: behaviourColumns(ds),
    ghost: null,
    shown: null,
    fights: null,
  };
}

function chunk(p: Prep, lo: number, n: number): { chunk: InsightChunk; transfer: ArrayBuffer[] } {
  const { chunk: c, transfer } = chunkAt(p.cmp, lo, n);
  // A death said again and a wreck's positions are no rows: without a place they are not counted.
  if (p.ghost) for (let j = 0; j < n; j++) if (p.ghost[lo + j]) c.px[j] = NaN;
  let target: Uint32Array | null = null;
  if (p.meta.targetMap) {
    const col = p.ds.attrs.find((a) => a.name === CANON.targetClass);
    if (col) {
      target = copyRows(col, lo, lo + n) as Uint32Array;
      transfer.push(target.buffer as ArrayBuffer);
    }
  }
  // The launching unit of weapon rows, for the lens (`lensMetrics.ts`: launch ranges, kill chain).
  let shooter: Uint32Array | null = null;
  if (p.shooterCol) {
    shooter = copyRows(p.shooterCol, lo, lo + n) as Uint32Array;
    transfer.push(shooter.buffer as ArrayBuffer);
  }
  // Rounds and loadouts, for the behaviour analysis (`behaviour/feed.ts`).
  const b = p.bcols;
  const part = (a: AttributeColumn | null): Float32Array | null => {
    if (!a) return null;
    const s = copyRows(a, lo, lo + n) as Float32Array;
    transfer.push(s.buffer as ArrayBuffer);
    return s;
  };
  let blive: Uint8Array | null = null;
  if (b?.clock) {
    blive = Uint8Array.from(copyRows(b.clock, lo, lo + n), (v) => (v >= 0 ? 1 : 0));
    transfer.push(blive.buffer as ArrayBuffer);
  }
  const extra = b ? { bround: part(b.round), bequip: part(b.equip), blive } : {};
  return { chunk: { ...({ ...c, target, shooter } as InsightChunk), ...extra }, transfer };
}

/** Columns naming the unit that fired or launched a row's weapon, in order of preference. */
const SHOOTER_COLUMNS = ['Shooter', 'Launcher', 'shooter', 'launcher', 'attacker', 'Attacker'];

/**
 * The shooter column's categories as person indices: by the whole label, else
 * by its trailing object id (`#5702`), as Tacview-derived labels carry one.
 */
function shooterOf(ds: Dataset): { col: AttributeColumn; map: Int32Array } | null {
  const a = SHOOTER_COLUMNS.map((n) => ds.attrs.find((x) => x.name === n && x.categories)).find(Boolean);
  if (!a || !a.categories) return null;
  const byLabel = new Map<string, number>();
  const byId = new Map<string, number>();
  ds.personLabels.forEach((l, i) => {
    byLabel.set(l, i);
    const id = /#[0-9a-f]+$/i.exec(l)?.[0];
    // An id worn by two people (recordings reuse them) names neither.
    if (id) byId.set(id, byId.has(id) ? -1 : i);
  });
  const map = Int32Array.from(a.categories, (c) => byLabel.get(c) ?? byId.get(/#[0-9a-f]+$/i.exec(c)?.[0] ?? '') ?? -1);
  return map.some((v) => v >= 0) ? { col: a, map } : null;
}

/** The people the report names by index, named; the matches counted where no column names them. */
function resolve(r: InsightReport, view: InsightView): InsightReport {
  const ds = view.ds;
  if (r.dataset.matches <= 1 && (ds.recordingsAligned ?? 0) > 1) r.dataset.matches = ds.recordingsAligned!;
  for (const ins of r.insights) {
    // Sides read from a column of their own are picked by that column.
    if (view.sideColumn) ins.filters = ins.filters.map((f) => (f.by === 'team' ? { by: 'category', column: view.sideColumn!, values: f.values } : f));
    const i = ins.subject.personIndex;
    if (i === undefined) continue;
    const name = ds.personLabels[i] ?? `#${i}`;
    ins.subject.person = name;
    if ('player' in ins.sentence.params) ins.sentence.params.player = name;
    for (const f of ins.filters) if (f.by === 'person') f.values = [name];
  }
  for (const v of r.values ?? []) for (const p of v.topPlayers) p.person = ds.personLabels[p.personIndex] ?? `#${p.personIndex}`;
  return r;
}

/** What the story picks its matches by: the filters and the session played (`match/matches.ts`). */
export interface StoryPick {
  filters: FilterSpec[];
  session: number;
}

/** A place wider than this share of the fighting's extent is the whole fight. */
const WHOLE_FIGHT = 0.3;

/** How far the kills and deaths spread on the ground (5th to 95th percentile, the larger side), world units; 0 for none. */
function fightExtent(f: FightTable | null): number {
  if (!f) return 0;
  // Of very many, every so-manieth: two percentiles need no more.
  const step = Math.max(1, Math.floor(f.n / 20_000));
  const xs: number[] = [];
  const zs: number[] = [];
  for (let i = 0; i < f.n; i += step) {
    if (!(f.x[i] === f.x[i] && f.z[i] === f.z[i])) continue;
    xs.push(f.x[i]);
    zs.push(f.z[i]);
  }
  if (xs.length < 20) return 0;
  const span = (v: number[]) => {
    v.sort((a, b) => a - b);
    return v[Math.floor(v.length * 0.95)] - v[Math.floor(v.length * 0.05)];
  };
  return Math.max(span(xs), span(zs));
}

/** Findings of the detectors kept below the story's, at most. */
const GRID_KEPT = 20;
/** Rows gone through between yields. */
const STEP_ROWS = 1 << 15;

/** The rows the analysis covers, where the scope leaves some out; null for all. */
function* shownRows(p: Prep): Generator<void, Uint8Array | null, void> {
  const sc = p.scope;
  const narrowed = sc.filters.length > 0 || sc.session >= 0 || (sc.groupShown && sc.groupShown.some((v) => v === 0));
  if (!narrowed) return null;
  const out = new Uint8Array(p.ds.count);
  for (let lo = p.cmp.lo; lo < p.cmp.hi; lo += STEP_ROWS) {
    const n = Math.min(STEP_ROWS, p.cmp.hi - lo);
    const c = chunkAt(p.cmp, lo, n).chunk;
    for (let j = 0; j < n; j++) if (rowShown(sc, c, j)) out[lo + j] = 1;
    yield;
  }
  return out;
}

/** From this many matches on, the tested findings stand above the match story. */
const TESTED_FIRST = 6;

/**
 * The match story (`story.ts`) on top (one or a few matches), the detectors' findings below it, and
 * every one of them counted again from the rows (`validate.ts`): a finding
 * whose numbers do not hold is not shown. A player found on one of their
 * lives alone (a War Thunder track) is the story's to tell, by player.
 */
function* finishStory(rep: InsightReport, p: Prep, pick: StoryPick, withStory: boolean, onMatch?: (done: number, of: number) => void): Generator<void, InsightReport, void> {
  const t0 = performance.now();
  let story: StoryResult = { insights: [], matches: [], duels: [] };
  let conditions: Insight[] = [];
  let matches: MatchEntry[] = [];
  const runs = [...rep.detectors];
  // One match is told by its teams, whichever side they are on; several share only the sides.
  const told = withStory && rep.dataset.matches > 0 && matchesOf(p.from).entries.length <= 1 ? yield* teamsView(p.from) : p.ds;
  if (withStory) {
    try {
      story = yield* storySteps({ ds: told, filters: pick.filters, session: p.scope.session, upm: p.info.upm ?? 1 }, onMatch);
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      console.warn('insights: the match story failed', e);
    }
    // The matches told, then those shown in which nobody was knocked out: they have rounds, shots and objectives too.
    const picked = pickedMatches(matchesOf(told), pick.filters, p.scope.session);
    matches = [...story.matches, ...matchesOf(told).entries.filter((e) => !(picked && !picked.includes(e.index)) && !story.matches.some((m) => m.index === e.index))];
    try {
      const c = yield* conditionSteps({
        ds: told, upm: unitsPerMetreOf(told), duels: story.duels, matchOf: rowMatch(told, matches), spans: matches.map((m) => [m.start, m.end]),
        shown: p.shown, deaths: told.time && told.personId ? yield* deathsSteps(told) : null, fdr: FDR,
      });
      conditions = c.insights;
      runs.splice(runs.findIndex((r) => r.id === 'contrast') + 1, 0, c.run);
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      console.warn('insights: how the fights were won failed', e);
    }
    // A place is of one map, and so is a side's better start.
    if (p.view.manyMaps) story.insights = story.insights.filter((i) => !i.place && i.kind !== 'story.sides');
    const ids = story.matches.map((m) => m.id);
    for (const ins of story.insights) ins.matchIds = ids;
  }
  // A place as wide as the fighting is no place: measured against where the kills and deaths are, not the
  // data's bounds (aircraft fly far beyond a tank battle).
  const fight = fightExtent(p.fights);
  const tooWide = (i: Insight) => !!i.place && fight > 0 && 2 * i.place.radius > WHOLE_FIGHT * fight;
  const out: InsightReport = { ...rep, detectors: runs, dropped: [...(rep.dropped ?? [])] };
  for (const i of rep.insights) if (tooWide(i)) out.dropped!.push({ id: i.id, kind: i.kind, reason: 'wholeMap' });
  const grid = rep.insights
    .filter((i) => !tooWide(i))
    .filter((i) => !(story.insights.length && i.kind.startsWith('players.')))
    .map((i) => ({ ...i, usefulness: (i.usefulness ?? i.strength) * 0.8 }));
  let kept: Insight[] = [];
  let rejected: { id: string; kind: string; why: string }[] = [];
  try {
    const check = (ds: Dataset, list: Insight[]) => validateSteps({ ds, report: rep, matches, shown: p.shown }, list);
    const a = yield* check(told, [...story.insights, ...conditions]);
    const b = yield* check(p.ds, grid);
    kept = [...a.kept, ...b.kept];
    rejected = [...a.rejected, ...b.rejected];
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    // Nothing unchecked is shown.
    console.warn('insights: the check failed', e);
    kept = [];
  }
  out.elapsedMs += performance.now() - t0;
  for (const r of rejected) console.warn(`insights: left out ${r.id}, its numbers do not hold (${r.why})`);
  const st = kept.filter((i) => i.detector === 'story').sort((a, b) => b.strength - a.strength);
  const rest = kept.filter((i) => i.detector !== 'story').slice(0, GRID_KEPT);
  // One match is told as a story. Over many, what was tested against chance and the rest of the data comes first.
  const tested = rep.dataset.matches >= TESTED_FIRST ? rest.filter((i) => i.detector === 'contrast' || i.detector === 'conditions') : [];
  out.insights = [...tested, ...st, ...rest.filter((i) => !tested.includes(i))];
  out.rejected = rejected;
  // Said last: the filters and the check know a side by the data's own word for it.
  const names = yield* sideNames(p.ds);
  if (names.size)
    out.insights = out.insights.map((i) => {
      const params = { ...i.sentence.params };
      for (const k of ['team', 'other']) if (typeof params[k] === 'string') params[k] = names.get(params[k]) ?? params[k];
      return { ...i, sentence: { ...i.sentence, params }, ...(i.side ? { side: { ...i.side, team: names.get(i.side.team) ?? i.side.team } } : {}) };
    });
  return out;
}

/** What the main thread reads before the worker starts: the rows covered, the deaths said twice, the kills and deaths. */
function* readFights(p: Prep): Generator<void, void, void> {
  p.ghost = yield* ghostRowsSteps(p.ds);
  p.shown = yield* shownRows(p);
  p.fights = yield* fightSteps(p.ds, p.shown, p.ghost);
}

function drain<T>(g: Generator<void, T, void>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** The whole thing on this thread: for the tests and small data. */
/** `pick` adds the match story and the check (`finishStory`), as the panel shows it; without, the detectors' report. */
export function insightsSync(ds: Dataset, scope: CompareScope, level: Level | null = null, pick: StoryPick | null = null): InsightReport {
  const p = drain(prepare(ds, scope, level));
  drain(readFights(p));
  const job = createInsightJob(p.meta, p.scope);
  const lens = createLensJob(p.meta, p.scope, p.lens);
  const beh = createBehaviourJob(p.meta, p.scope, p.lens);
  if (p.level) {
    stepLevel(job, p.level.vertices, 6);
    stepLensLevel(lens, p.level.vertices, 6);
  }
  for (let lo = p.cmp.lo; lo < p.cmp.hi; lo += COMPARE_CHUNK) {
    const c = chunk(p, lo, Math.min(COMPARE_CHUNK, p.cmp.hi - lo)).chunk;
    stepInsight(job, c);
    stepLens(lens, c);
    stepBehaviour(beh, c);
  }
  const report = finishInsights(job, p.names, p.info, undefined, p.fights);
  report.lens = safeFinishLens(lens, job, p.names.teams);
  if (report.lens) report.lens.behaviour = finishBehaviour(beh);
  // Close quarters and esports measures (`cqb/`), where the data carries them.
  if (report.lens) report.lens.cqb = cqbSync(p.ds, p.scope);
  mergeOutcome(report, judgedOn(p.fights));
  const named = resolve(report, p.view);
  return pick ? drain(finishStory(named, p, pick, true)) : named;
}

/** The parts of the search, in the order the panel lists them. */
export const SEARCH_PARTS = ['read', 'places', 'rounds', 'players'] as const;
export type SearchPart = (typeof SEARCH_PARTS)[number];

export interface SearchProgress {
  part: SearchPart;
  /** Of this part, 0..1. */
  fraction: number;
  /** Of the whole search, 0..1. */
  all: number;
  /** Matches read, in the part that goes match by match. */
  matches?: { done: number; of: number };
}

/** Each part's share of the whole, about. */
const PART_SHARE: Record<SearchPart, number> = { read: 0.2, places: 0.45, rounds: 0.05, players: 0.3 };

export interface RunOptions {
  signal?: AbortSignal;
  onProgress?: (p: SearchProgress) => void;
  /** The findings so far, checked, each time a part is done: the list fills while the search goes on. */
  onPartial?: (r: InsightReport) => void;
  pick?: StoryPick;
}

/**
 * The search: the rows in a worker, what needs the loaded data itself in the
 * frames' slices (`data/slices.ts`), so no frame waits for it. Rejects with an
 * AbortError within one step when `signal` is aborted.
 */
export async function runInsights(ds: Dataset, scope: CompareScope, level: Level | null, opts: RunOptions = {}): Promise<InsightReport> {
  const { signal, onProgress, onPartial } = opts;
  const check = () => {
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
  };
  let sent = -1;
  const tell = (part: SearchPart, fraction: number, matches?: { done: number; of: number }) => {
    let before = 0;
    for (const q of SEARCH_PARTS) {
      if (q === part) break;
      before += PART_SHARE[q];
    }
    const all = Math.min(1, before + PART_SHARE[part] * Math.min(1, Math.max(0, fraction)));
    // The panel draws a percent at a time.
    const step = Math.floor(all * 100) + (matches && matches.done === matches.of ? 0.5 : 0);
    if (step === sent && fraction > 0) return;
    sent = step;
    onProgress?.({ part, fraction, all, matches });
  };
  /** A job in the frames' slices that ends at its next step once the search is cancelled. */
  const slices = <T>(g: Generator<void, T, void>): Promise<T> =>
    inFrames(
      (function* () {
        for (;;) {
          check();
          const r = g.next();
          if (r.done) return r.value;
          yield;
        }
      })(),
    );
  check();
  tell('read', 0);
  const p = await slices(prepare(ds, scope, level));
  await slices(readFights(p));
  check();
  tell('places', 0);
  // Close quarters and esports measures in their own worker, alongside (`cqb/run.ts`).
  const cqb = runCqb(p.ds, p.scope, signal).catch(() => undefined);
  const pick = opts.pick ?? { filters: [], session: p.scope.session };
  const rep = resolve(await inWorker(p, signal, (f) => tell('places', f)), p.view);
  check();
  if (onPartial) onPartial(await slices(finishStory(rep, p, pick, false)));
  tell('rounds', 0);
  const c = await cqb;
  check();
  if (c && rep.lens) {
    rep.lens.cqb = c;
    // What decided the rounds ranks among the findings.
    mergeOutcome(rep, judgedOn(p.fights));
    resolve(rep, p.view);
    if (onPartial && rep.insights.some((i) => i.detector === 'outcome')) onPartial(await slices(finishStory(rep, p, pick, false)));
  }
  tell('players', 0);
  return slices(finishStory(rep, p, pick, true, (done, of) => tell('players', done / of, { done, of })));
}

function inWorker(p: Prep, signal: AbortSignal | undefined, onProgress: (fraction: number) => void): Promise<InsightReport> {
  const lv = p.level?.vertices ?? null;
  return new Promise((resolveP, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    let nextLevel = 0;
    let next = p.cmp.lo;
    let inFlight = 0;
    let finishing = false;
    let over = false;
    const total = p.cmp.hi - p.cmp.lo;
    const abort = () => fail(new DOMException('aborted', 'AbortError'));
    const end = () => {
      over = true;
      signal?.removeEventListener('abort', abort);
      worker.terminate();
    };
    const fail = (e: unknown) => {
      if (over) return;
      end();
      reject(e);
    };
    signal?.addEventListener('abort', abort, { once: true });
    const pump = () => {
      while (!over && inFlight < IN_FLIGHT && lv && nextLevel < lv.length) {
        const v = lv.slice(nextLevel, Math.min(lv.length, nextLevel + LEVEL_CHUNK));
        worker.postMessage({ type: 'level', v, stride: 6 }, [v.buffer]);
        nextLevel += LEVEL_CHUNK;
        inFlight++;
      }
      // One chunk a turn: a copy of a dozen columns is a few milliseconds, three in a row are a dropped frame.
      if (!over && inFlight < IN_FLIGHT && (!lv || nextLevel >= lv.length) && next < p.cmp.hi) {
        const n = Math.min(CHUNK, p.cmp.hi - next);
        const { chunk: c, transfer } = chunk(p, next, n);
        worker.postMessage({ type: 'chunk', chunk: c }, transfer);
        next += n;
        inFlight++;
        if (inFlight < IN_FLIGHT && next < p.cmp.hi) setTimeout(pump, 0);
      }
      if (!over && !finishing && (!lv || nextLevel >= lv.length) && next >= p.cmp.hi && inFlight === 0) {
        finishing = true;
        const f = p.fights;
        // The main thread needs the table no more, but for how far the fighting spreads.
        worker.postMessage({ type: 'finish', names: p.names, info: p.info, fights: f });
      }
    };
    worker.onmessage = (e: MessageEvent<{ type: 'ack' } | { type: 'done'; report: InsightReport }>) => {
      if (over) return;
      const m = e.data;
      if (m.type === 'ack') {
        inFlight--;
        onProgress(total > 0 ? Math.max(0, next - p.cmp.lo - inFlight * CHUNK) / total : 1);
        pump();
      } else {
        end();
        resolveP(m.report);
      }
    };
    worker.onerror = (e) => fail(new Error(e.message || 'insight worker failed'));
    if (signal?.aborted) return abort();
    worker.postMessage({ type: 'start', meta: p.meta, scope: p.scope, lens: p.lens });
    pump();
  });
}
