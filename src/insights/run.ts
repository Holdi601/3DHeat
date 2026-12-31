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
import { storySteps as matchStory, type StoryResult } from './story';
import { conditionSteps, MIN_DUELS } from './conditions';
import { rowMatch, validateSteps } from './validate';
import { fightSteps, type FightTable } from './fights';
import type { InsightNames } from './detectors';
import { FDR, finishInsights, judgedOn, type ReportInfo } from './engine';
import { COARSE, createInsightJob, gridFor, MID, stepInsight, stepLevel, type InsightChunk, type InsightMeta } from './pass';
import { createLensJob, safeFinishLens, stepLens, stepLensLevel, type LensOptions } from './lensMetrics';
import type { Insight, InsightReport } from './types';
import { insightView, sideNames, teamsView, type InsightView } from './view';
import { cqbSync, prepareCqb, walkCqb } from './cqb/run';
import { BagReader, part, type Bag } from './core/bag';
import { coreCounts, pageHoldsAll } from './core/few';
import { openCore } from './core/transport';
import { countPlan, duelPlan, type CountPlan, type DuelPlan } from './core/plan';
import { searchAway } from './away/run';
import type { BehaviourMetrics } from './behaviour/types';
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
  /** What a reader calls the sides the data only numbers (`sideNames`). */
  sides: Map<string, string>;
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
      rows: ds.whole?.rows ?? ds.count,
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
    sides: new Map(),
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
  // Only what a filter reads.
  const cmp = { ...p.cmp, meta: { ...p.cmp.meta, values: [] } };
  for (let lo = p.cmp.lo; lo < p.cmp.hi; lo += STEP_ROWS) {
    const n = Math.min(STEP_ROWS, p.cmp.hi - lo);
    const c = chunkAt(cmp, lo, n).chunk;
    for (let j = 0; j < n; j++) if (rowShown(sc, c, j)) out[lo + j] = 1;
    yield;
  }
  return out;
}

/** From this many matches on, the tested findings stand above the match story. */
const TESTED_FIRST = 6;

type Rejected = { id: string; kind: string; why: string }[];

/** Findings of one part of the search, counted again from the rows (`validate.ts`): one whose numbers do not hold is not shown. */
interface Checked {
  kept: Insight[];
  rejected: Rejected;
}

/** What the parts of the search found so far; null where one is not done. */
interface Found {
  /** The detectors' report, and which of its findings hold. */
  rep: InsightReport | null;
  grid: Checked | null;
  /** The match story, and how the fights were won. */
  story: (Checked & { said: boolean }) | null;
  conditions: (Checked & { run: InsightReport['detectors'][number] | null }) | null;
}

const nothing = (): Checked => ({ kept: [], rejected: [] });

/** A step whose own failure costs only its findings; a stopped search and a column still to come (`away/parcel.ts`) are no failures. */
function* safely<T>(what: string, g: Generator<void, T, void>, otherwise: T): Generator<void, T, void> {
  try {
    return yield* g;
  } catch (e) {
    if ((e as Error).name === 'AbortError' || (e as Error).name === 'Missing') throw e;
    console.warn(`insights: ${what} failed`, e);
    return otherwise;
  }
}

/** One match is told by its teams, whichever side they are on; several share only the sides. */
function* toldOf(p: Prep): Generator<void, Dataset, void> {
  return (p.shown ? p.shown.includes(1) : p.ds.count > 0) && matchesOf(p.from).entries.length <= 1 ? yield* teamsView(p.from) : p.ds;
}

interface Told {
  ds: Dataset;
  story: StoryResult;
  /** The matches told, then those shown in which nobody was knocked out: they have rounds, shots and objectives too. */
  matches: MatchEntry[];
}

/** The match story (`story.ts`), over one or a few matches. */
function* tell(p: Prep, pick: StoryPick, onMatch?: (done: number, of: number) => void): Generator<void, Told, void> {
  const ds = yield* toldOf(p);
  const story: StoryResult = yield* safely('the match story', matchStory({ ds, filters: pick.filters, session: p.scope.session, upm: p.info.upm ?? 1 }, onMatch), { insights: [], matches: [], duels: [] });
  const picked = pickedMatches(matchesOf(ds), pick.filters, p.scope.session);
  const matches = [...story.matches, ...matchesOf(ds).entries.filter((e) => !(picked && !picked.includes(e.index)) && !story.matches.some((m) => m.index === e.index))];
  // A place is of one map, and so is a side's better start.
  if (p.view.manyMaps) story.insights = story.insights.filter((i) => !i.place && i.kind !== 'story.sides');
  const ids = story.matches.map((m) => m.id);
  for (const ins of story.insights) ins.matchIds = ids;
  return { ds, story, matches };
}

/** How the fights were won, what shots hit, when objectives fall (`conditions.ts`). */
function* winning(p: Prep, t: Told): Generator<void, { insights: Insight[]; run: InsightReport['detectors'][number] | null }, void> {
  const { ds } = t;
  return yield* safely<{ insights: Insight[]; run: InsightReport['detectors'][number] | null }>(
    'how the fights were won',
    (function* () {
      return yield* conditionSteps({
        ds, upm: unitsPerMetreOf(ds), duels: t.story.duels, matchOf: rowMatch(ds, t.matches), spans: t.matches.map((m) => [m.start, m.end]),
        shown: p.shown, deaths: ds.time && ds.personId ? yield* deathsSteps(ds) : null, fdr: FDR,
      });
    })(),
    { insights: [], run: null },
  );
}

/** Counts `list` again from the rows; nothing unchecked is shown. */
function* checked(p: Prep, ds: Dataset, matches: MatchEntry[], list: Insight[]): Generator<void, Checked, void> {
  return yield* safely('the check', validateSteps({ ds, report: { grid: gridOf(p) }, matches, shown: p.shown }, list), nothing());
}

const gridOf = (p: Prep): InsightReport['grid'] => {
  const g = p.meta.grid;
  return { x0: g.x0, z0: g.z0, fine: g.f, mid: g.f * MID, coarse: g.f * COARSE, nx: g.nx, nz: g.nz };
};

/** A report without findings, for a list that fills before the detectors are done. */
function blank(p: Prep): InsightReport {
  const rep = finishInsights(createInsightJob(p.meta, p.scope), p.names, p.info, undefined, null);
  rep.dataset.shownRows = p.info.rows;
  rep.dataset.matches = Math.max(1, matchesOf(p.from).entries.length);
  rep.insights = [];
  rep.detectors = [];
  rep.dropped = [];
  return rep;
}

/**
 * The report of what is found so far: the match story on top (one or a few matches), the detectors' findings below
 * it. A player found on one of their lives alone (a War Thunder track) is the story's to tell, by player.
 */
function compose(p: Prep, f: Found, t0: number): InsightReport {
  const rep = f.rep ?? blank(p);
  // A place as wide as the fighting is no place: measured against where the kills and deaths are, not the
  // data's bounds (aircraft fly far beyond a tank battle).
  const fight = fightExtent(p.fights);
  const tooWide = (i: Insight) => !!i.place && fight > 0 && 2 * i.place.radius > WHOLE_FIGHT * fight;
  const runs = [...rep.detectors];
  if (f.conditions?.run) runs.splice(runs.findIndex((r) => r.id === 'contrast') + 1, 0, f.conditions.run);
  const out: InsightReport = { ...rep, detectors: runs, dropped: [...(rep.dropped ?? [])], ...(rep.lens ? { lens: { ...rep.lens } } : {}) };
  for (const i of rep.insights) if (tooWide(i)) out.dropped!.push({ id: i.id, kind: i.kind, reason: 'wholeMap' });
  const ofGrid = new Set(rep.insights.filter((i) => !tooWide(i) && !(f.story?.said && i.kind.startsWith('players.'))).map((i) => i.id));
  const held = new Set(f.grid?.kept.map((i) => i.id));
  const grid = rep.insights.filter((i) => ofGrid.has(i.id) && held.has(i.id)).map((i) => ({ ...i, usefulness: (i.usefulness ?? i.strength) * 0.8 }));
  const st = [...(f.story?.kept ?? [])].sort((a, b) => b.strength - a.strength);
  const rest = [...(f.conditions?.kept ?? []), ...grid].slice(0, GRID_KEPT);
  // One match is told as a story. Over many, what was tested against chance and the rest of the data comes first.
  const tested = rep.dataset.matches >= TESTED_FIRST ? rest.filter((i) => i.detector === 'contrast' || i.detector === 'conditions') : [];
  out.insights = [...tested, ...st, ...rest.filter((i) => !tested.includes(i))];
  out.rejected = [...(f.story?.rejected ?? []), ...(f.conditions?.rejected ?? []), ...(f.grid?.rejected ?? []).filter((r) => ofGrid.has(r.id))];
  // Said last: the filters and the check know a side by the data's own word for it.
  const names = p.sides;
  if (names.size)
    out.insights = out.insights.map((i) => {
      const params = { ...i.sentence.params };
      for (const k of ['team', 'other']) if (typeof params[k] === 'string') params[k] = names.get(params[k]) ?? params[k];
      return { ...i, sentence: { ...i.sentence, params }, ...(i.side ? { side: { ...i.side, team: names.get(i.side.team) ?? i.side.team } } : {}) };
    });
  out.elapsedMs = performance.now() - t0;
  return out;
}

/** What is read before the parts of the search begin: the rows covered, the deaths said twice, the kills and deaths, the sides' names. */
function* readFights(p: Prep): Generator<void, void, void> {
  p.ghost = yield* ghostRowsSteps(p.ds);
  p.shown = yield* shownRows(p);
  p.fights = yield* fightSteps(p.ds, p.shown, p.ghost);
  p.sides = yield* sideNames(p.ds);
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
  const t0 = performance.now();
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
  const rep = resolve(report, p.view);
  if (!pick) return rep;
  const told = drain(tell(p, pick));
  const cond = drain(winning(p, told));
  return warned(
    compose(
      p,
      {
        rep,
        grid: drain(checked(p, p.ds, told.matches, rep.insights)),
        story: { ...drain(checked(p, told.ds, told.matches, told.story.insights)), said: told.story.insights.length > 0 },
        conditions: { ...drain(checked(p, told.ds, told.matches, cond.insights)), run: cond.run },
      },
      t0,
    ),
  );
}

/** Says which findings were left out, for whoever looks. */
function warned(r: InsightReport): InsightReport {
  for (const x of r.rejected ?? []) console.warn(`insights: left out ${x.id}, its numbers do not hold (${x.why})`);
  return r;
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
  /** It stands still until a game that runs is closed (the app's core, `core/transport.ts`). */
  waiting?: boolean;
}

/** Each part's share of the whole, about. */
const PART_SHARE: Record<SearchPart, number> = { read: 0.2, places: 0.4, rounds: 0.15, players: 0.25 };

export interface RunOptions {
  signal?: AbortSignal;
  onProgress?: (p: SearchProgress) => void;
  /** The findings so far, checked, each time a part is done: the list fills while the search goes on. */
  onPartial?: (r: InsightReport) => void;
  pick?: StoryPick;
  /** Findings of the match story there already (`away/quick.ts`), shown until it is told from all rows. */
  early?: () => Insight[];
  counted?: Counted;
}

/** Where the data given is a few rows picked out of many (`Dataset.whole`, `core/run.ts`): what only all of them can say. */
export interface Counted {
  /** The states of every count over all of them (`core/restore.ts`). */
  count(plan: CountPlan, onProgress: (fraction: number) => void): Promise<Bag>;
  /** The few rows again, with those that say how each fight's two sides stood. */
  near(plan: DuelPlan): Promise<Dataset>;
}

/** Where the search's steps run: between the page's frames, or in a thread of its own (`away/worker.ts`). */
export interface SearchPlace {
  /** Runs a step to its end; `make` may be asked for it again (a column it reads was not there yet). */
  run<T>(make: () => Generator<void, T, void>): Promise<T>;
}

/** Between the page's frames (`data/slices.ts`), so no frame waits for it. */
const PAGE: SearchPlace = { run: (make) => inFrames(make()) };

/**
 * The search. In a thread of its own, which has a copy of the columns it reads (`away/run.ts`): the page only copies
 * them over. In the app the core counts them (`core/`) where the page holds a share of the rows, or its thread fails;
 * a load the page holds whole goes the page's way, which was up to three times as fast on real ones (2026-12-31).
 * Where that thread cannot start or has no memory for them, the same steps run between the page's frames.
 * Rejects with an AbortError at once when `signal` is aborted.
 */
export async function runInsights(ds: Dataset, scope: CompareScope, level: Level | null, opts: RunOptions = {}): Promise<InsightReport> {
  if (typeof Worker === 'undefined') return searchSteps(ds, scope, level, opts, PAGE);
  // The app's core holds every row: it counts, and the page's copy, which may be a share of them, is not read.
  const inCore = async (): Promise<InsightReport | null> => {
    if (!coreCounts(ds)) return null;
    try {
      let last: SearchProgress = { part: 'read', fraction: 0, all: 0 };
      let waiting = false;
      const onProgress = (p: SearchProgress) => opts.onProgress?.({ ...(last = p), waiting });
      const core = await openCore(ds, (now) => {
        waiting = now;
        onProgress(last);
      });
      return warned(await searchAway(ds, scope, level, { ...opts, onProgress }, core));
    } catch (e) {
      if ((e as Error).name === 'AbortError' || opts.signal?.aborted) throw e;
      console.warn('insights: counting on the page instead of in the core', e);
      return null;
    }
  };
  const whole = pageHoldsAll(ds);
  const counted = whole ? null : await inCore();
  if (counted) return counted;
  try {
    return warned(await searchAway(ds, scope, level, opts));
  } catch (e) {
    if ((e as Error).name === 'AbortError' || opts.signal?.aborted) throw e;
    const instead = whole ? await inCore() : null;
    if (instead) return instead;
    console.warn('insights: searching between the frames instead', e);
    return warned(await searchSteps(ds, scope, level, opts, PAGE));
  }
}

/**
 * The parts of the search, side by side: the rows into the detectors' worker, the behaviour's and the close
 * quarters' (each its own thread), and here the match story and how the fights were won. Each part's findings are
 * counted again from the rows and shown as soon as it is done.
 */
export async function searchSteps(ds: Dataset, scope: CompareScope, level: Level | null, opts: RunOptions, place: SearchPlace): Promise<InsightReport> {
  const { onProgress, onPartial } = opts;
  const t0 = performance.now();
  // One part that fails or a search that is stopped ends the others.
  const ctl = new AbortController();
  const { signal } = ctl;
  const stop = () => ctl.abort();
  opts.signal?.addEventListener('abort', stop, { once: true });
  const check = () => {
    if (signal.aborted || opts.signal?.aborted) throw new DOMException('aborted', 'AbortError');
  };
  let sent = -1;
  const done: Record<SearchPart, number> = { read: 0, places: 0, rounds: 0, players: 0 };
  const progress = (part: SearchPart, fraction: number, matches?: { done: number; of: number }) => {
    done[part] = Math.min(1, Math.max(0, fraction));
    let all = 0;
    for (const q of SEARCH_PARTS) all += PART_SHARE[q] * done[q];
    // The panel draws a percent at a time.
    const step = Math.floor(all * 100) + (matches && matches.done === matches.of ? 0.5 : 0);
    if (step === sent && fraction > 0) return;
    sent = step;
    // The part said is the first of them still under way.
    const now = SEARCH_PARTS.find((q) => done[q] < 1) ?? part;
    onProgress?.({ part: now, fraction: done[now], all: Math.min(1, all), ...(now === part && matches ? { matches } : {}) });
  };
  /** A step that ends at its next yield once the search is stopped. */
  const run = <T>(make: () => Generator<void, T, void>): Promise<T> =>
    place.run(function* () {
      const g = make();
      for (;;) {
        check();
        const r = g.next();
        if (r.done) return r.value;
        yield;
      }
    });
  /** The same with the rows around the fights. */
  const around = async (p: Prep, told: Told, counted: Counted): Promise<[Prep, Told]> => {
    const near = await counted.near(duelPlan(p.from, told.story.duels, told.matches));
    const q = await run(() => prepare(near, scope, null));
    return [q, { ...told, ds: await run(function* () {
      q.shown = yield* shownRows(q);
      return yield* toldOf(q);
    }) }];
  };
  try {
    check();
    progress('read', 0);
    const p = await run(() => prepare(ds, scope, level));
    await run(() => readFights(p));
    // The columns the workers are fed from, before the first chunk is asked for in between.
    const { counted } = opts;
    if (!counted)
      await run(function* () {
        if (p.cmp.hi > p.cmp.lo) chunk(p, p.cmp.lo, 1);
      });
    const cqbPrep = await run(function* () {
      return prepareCqb(p.ds, p.scope);
    });
    progress('read', 1);
    const f: Found = { rep: null, grid: null, story: null, conditions: null };
    const show = () => {
      const early = f.story ? [] : (opts.early?.() ?? []);
      if (onPartial) onPartial(compose(p, early.length ? { ...f, story: { kept: early, rejected: [], said: true } } : f, t0));
    };
    const pick = opts.pick ?? { filters: [], session: p.scope.session };
    const matches = matchesOf(p.ds).entries;
    const grid = async (rep: InsightReport) => {
      f.grid = await run(() => checked(p, p.ds, matches, rep.insights));
      f.rep = rep;
    };
    let bag: Promise<Bag> | undefined;
    if (counted) {
      const plan = countPlan({ from: p.from, ds: p.ds, sideColumn: p.view.sideColumn, meta: p.meta, scope: p.scope, lens: p.lens, shooter: p.shooterCol?.name ?? null, bcols: p.bcols, cqb: cqbPrep });
      if (!plan) throw new Error('a filter that is no column');
      bag = counted.count(plan, (v) => progress('places', 0.9 * v));
    }
    const fed = feedWorkers(p, signal, (v) => progress('places', v), bag);
    const places = fed.places.then(async (r) => {
      check();
      const rep = resolve(r, p.view);
      await grid(rep);
      progress('places', 1);
      show();
      return rep;
    });
    // Close quarters and esports measures in their own worker, alongside (`cqb/run.ts`).
    const rounds = walkCqb(cqbPrep, p.ds, signal, bag)
      .catch(() => undefined)
      .then(async (c) => {
        const rep = await places;
        check();
        if (c && rep.lens) {
          rep.lens.cqb = c;
          // What decided the rounds ranks among the findings.
          mergeOutcome(rep, judgedOn(p.fights));
          resolve(rep, p.view);
          if (rep.insights.some((i) => i.detector === 'outcome')) {
            await grid(rep);
            show();
          }
        }
        progress('rounds', 1);
      });
    const story = (async () => {
      const told = await run(() => tell(p, pick, (n, of) => progress('players', (0.7 * n) / of, { done: n, of })));
      f.story = { ...(await run(() => checked(p, told.ds, told.matches, told.story.insights))), said: told.story.insights.length > 0 };
      show();
      // How a fight's two sides stood, only their own rows just before it say.
      const [q, at] = counted && told.story.duels.length >= MIN_DUELS ? await around(p, told, counted) : [p, told];
      const c = await run(() => winning(q, at));
      f.conditions = { ...(await run(() => checked(q, at.ds, at.matches, c.insights))), run: c.run };
      progress('players', 1);
      if (c.insights.length) show();
    })();
    const [rep, , , behaviour] = await Promise.all([places, rounds, story, fed.behaviour]);
    if (rep.lens && behaviour) rep.lens.behaviour = behaviour;
    check();
    return compose(p, f, t0);
  } catch (e) {
    ctl.abort();
    throw e;
  } finally {
    opts.signal?.removeEventListener('abort', stop);
  }
}

/** The match story alone, checked: over rows few enough to tell it at once. */
export async function storySteps(ds: Dataset, scope: CompareScope, opts: Pick<RunOptions, 'pick'>, place: SearchPlace): Promise<InsightReport> {
  const t0 = performance.now();
  const p = await place.run(() => prepare(ds, scope, null));
  await place.run(() => readFights(p));
  const told = await place.run(() => tell(p, opts.pick ?? { filters: [], session: p.scope.session }));
  const story = { ...(await place.run(() => checked(p, told.ds, told.matches, told.story.insights))), said: told.story.insights.length > 0 };
  return compose(p, { rep: null, grid: null, conditions: null, story }, t0);
}

/** The heights of the places in the counts, moved as the page moved the units there (`Dataset.whole.lifted`): the mean of the few rows in a cell, or of all where it has none. */
export function liftCounts(ds: Dataset, g: InsightMeta['grid'], b: BagReader): void {
  const by = ds.whole?.lifted;
  if (!by) return;
  const sum = new Float64Array(g.nx * g.nz);
  const n = new Float64Array(g.nx * g.nz);
  let all = 0;
  for (let r = 0; r < ds.count; r++) {
    const [i, j] = [Math.floor((ds.px[r] - g.x0) / g.f), Math.floor((ds.pz[r] - g.z0) / g.f)];
    if (!(i >= 0 && j >= 0 && i < g.nx && j < g.nz)) continue;
    sum[j * g.nx + i] += by[r];
    n[j * g.nx + i]++;
    all += by[r];
  }
  const [y, seen, killY, kills] = (['fY', 'fN', 'fKillY', 'fKills'] as const).map((k) => b.get(`pass.${k}`, 'f64'));
  const mean = all / Math.max(1, ds.count);
  for (let c = 0; c < sum.length; c++) {
    const d = n[c] ? sum[c] / n[c] : mean;
    y[c] += seen[c] * d;
    killY[c] += kills[c] * d;
  }
}

/** A worker's answer, or its end. */
type Reply<T> = { type: 'ack' } | { type: 'done'; value: T };

/**
 * Feeds the rows, chunk by chunk, to the detectors' worker and to the behaviour's: the same chunk to both, a few in
 * flight each. The level's vertices go first, to the detectors alone. `counted`: no rows go, but the states of the
 * counts over all of them.
 */
function feedWorkers(p: Prep, signal: AbortSignal, onProgress: (fraction: number) => void, counted?: Promise<Bag>): { places: Promise<InsightReport>; behaviour: Promise<BehaviourMetrics | undefined> } {
  const lv = p.level?.vertices ?? null;
  const total = p.cmp.hi - p.cmp.lo;
  let nextLevel = 0;
  let next = p.cmp.lo;
  let queued = false;
  let bag: Bag | null = null;
  let there = !counted;
  /** One worker's end: what it was sent and has not read, and its answer. */
  const end = <T>(worker: Worker, name: string, finish: () => unknown) => {
    const it = { inFlight: 0, over: false, finishing: false, worker, send: (m: unknown, transfer: Transferable[] = []) => {
      it.inFlight++;
      worker.postMessage(m, transfer);
    }, finish: () => {
      if (it.over || it.finishing || it.inFlight) return;
      it.finishing = true;
      worker.postMessage(finish());
    }, fail: (_: unknown) => {}, answer: null as unknown as Promise<T> };
    it.answer = new Promise<T>((resolveP, reject) => {
      const close = () => {
        it.over = true;
        signal.removeEventListener('abort', abort);
        worker.terminate();
      };
      const fail = (e: unknown) => {
        if (it.over) return;
        close();
        reject(e);
      };
      it.fail = fail;
      const abort = () => fail(new DOMException('aborted', 'AbortError'));
      signal.addEventListener('abort', abort, { once: true });
      worker.onmessage = (e: MessageEvent<Reply<T>>) => {
        if (it.over) return;
        if (e.data.type === 'ack') {
          it.inFlight--;
          pump();
        } else {
          close();
          resolveP(e.data.value);
        }
      };
      worker.onerror = (e) => fail(new Error(e.message || `${name} worker failed`));
      if (signal.aborted) abort();
    });
    return it;
  };
  const places = end<InsightReport>(new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }), 'insight', () => ({ type: 'finish', names: p.names, info: p.info, fights: p.fights }));
  const behaviour = end<BehaviourMetrics | undefined>(new Worker(new URL('./behaviour/worker.ts', import.meta.url), { type: 'module' }), 'behaviour', () => ({ type: 'finish' }));
  const all = [places, behaviour];
  function pump(): void {
    if (signal.aborted) return;
    while (!places.over && places.inFlight < IN_FLIGHT && lv && nextLevel < lv.length) {
      const v = lv.slice(nextLevel, Math.min(lv.length, nextLevel + LEVEL_CHUNK));
      places.send({ type: 'level', v, stride: 6 }, [v.buffer]);
      nextLevel += LEVEL_CHUNK;
    }
    if (lv && nextLevel < lv.length) return;
    if (counted) {
      if (bag) {
        liftCounts(p.ds, p.meta.grid, new BagReader(bag));
        const [a, b] = [part(bag, ['pass.', 'sess.', 'lives.', 'pairs.', 'lens.']), part(bag, ['beh.'])];
        [bag, there] = [null, true];
        if (!places.over) places.send({ type: 'counted', bag: a }, [a.bytes]);
        if (!behaviour.over) behaviour.send({ type: 'counted', bag: b }, [b.bytes]);
      }
      if (there) for (const w of all) w.finish();
      return;
    }
    // One chunk a turn: a copy of a dozen columns is a few milliseconds, three in a row are a dropped frame.
    if (next < p.cmp.hi && all.every((w) => w.over || w.inFlight < IN_FLIGHT)) {
      const n = Math.min(CHUNK, p.cmp.hi - next);
      const { chunk: c, transfer } = chunk(p, next, n);
      if (!behaviour.over) behaviour.send({ type: 'chunk', chunk: c });
      if (!places.over) places.send({ type: 'chunk', chunk: c }, transfer);
      next += n;
      onProgress(total > 0 ? (0.9 * (next - p.cmp.lo)) / total : 1);
      if (!queued && next < p.cmp.hi) {
        queued = true;
        setTimeout(() => {
          queued = false;
          pump();
        }, 0);
      }
    }
    if (next >= p.cmp.hi) for (const w of all) w.finish();
  }
  places.worker.postMessage({ type: 'start', meta: p.meta, scope: p.scope, lens: p.lens });
  behaviour.worker.postMessage({ type: 'start', meta: p.meta, scope: p.scope, lens: p.lens });
  pump();
  counted?.then((b) => {
    bag = b;
    pump();
  }, (e) => all.forEach((w) => w.fail(e)));
  // A search that is stopped leaves neither answer waited for.
  behaviour.answer.catch(() => undefined);
  places.answer.catch(() => undefined);
  return {
    places: places.answer,
    behaviour: behaviour.answer.catch((e) => {
      if ((e as Error).name === 'AbortError') throw e;
      // Its measures only: it never costs the findings.
      console.warn('insights: the behaviour analysis failed', e);
      return undefined;
    }),
  };
}
