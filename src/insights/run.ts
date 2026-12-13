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
import type { Dataset } from '../state/types';
import { ghostRows } from '../data/deaths';
import type { CompareScope } from '../volumes/compare';
import { chunkAt, COMPARE_CHUNK, prepareCompare } from '../volumes/compareRun';
import { rowShown } from '../volumes/compare';
import type { FilterSpec } from '../state/types';
import { storyOf } from './story';
import { validateInsights } from './validate';
import type { InsightNames } from './detectors';
import { finishInsights, type ReportInfo } from './engine';
import { createInsightJob, gridFor, stepInsight, stepLevel, type InsightChunk, type InsightMeta } from './pass';
import { createLensJob, safeFinishLens, stepLens, stepLensLevel, type LensOptions } from './lensMetrics';
import type { Insight, InsightReport } from './types';
import { cqbSync, runCqb } from './cqb/run';
import { mergeOutcome } from './outcomeInsights';
import { behaviourColumns, createBehaviourJob, finishBehaviour, stepBehaviour, type BehaviourColumns } from './behaviour/feed';

const IN_FLIGHT = 3;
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
  ds: Dataset;
  meta: InsightMeta;
  scope: CompareScope;
  cmp: ReturnType<typeof prepareCompare>;
  level: ModelLevel | null;
  names: InsightNames;
  info: ReportInfo;
  lens: LensOptions;
  shooterCol: Uint32Array | null;
  /** Round and loadout columns for the behaviour analysis, where the data has them. */
  bcols: BehaviourColumns | null;
  /** The match column standing in for sessions where none is mapped (`matchColumn`). */
  match: Uint32Array | null;
  /** Rows left out of every count: a death said again, a wreck's positions (`ghostRows`). */
  ghost: Uint8Array | null;
}

/** Columns that name a row's match, in order of preference. */
const MATCH_COLUMNS = /^(match|matchid|match_id|game|mission|recording)$/i;

/**
 * Where the load mapped no session but the rows name their match (several
 * War Thunder battles loaded together, say): that column, so the findings are
 * counted, and checked, per match rather than as one long match.
 */
export function matchColumn(ds: Dataset): { name: string; data: Uint32Array; count: number } | null {
  if (ds.sessionId) return null;
  const a = ds.attrs.find((x) => x.categories && x.categories.length > 1 && MATCH_COLUMNS.test(x.name));
  return a && a.categories ? { name: a.name, data: a.data as Uint32Array, count: a.categories.length } : null;
}

function prepare(ds: Dataset, sc: CompareScope, level: Level | null): Prep {
  const scope = analysisScope(sc);
  const cmp = prepareCompare(ds, [], scope, null);
  // No directions: the insights do not read them, and the view yaw would be packed here, row by row.
  cmp.meta.hasDir = false;
  const b = ds.bounds;
  const ev = (k: string) => EVENT_KINDS.indexOf(k as (typeof EVENT_KINDS)[number]);
  const match = matchColumn(ds);
  const meta: InsightMeta = {
    ...cmp.meta,
    ...(match ? { sessions: match.count, sessionStart: null } : {}),
    grid: gridFor(b.minX, b.minZ, b.maxX, b.maxZ, unitsPerMetre(ds)),
    targetMap: taxonomyMap(ds, CANON.targetClass, VEHICLE_CLASSES),
    spawn: ev('spawn'),
    contact: ['fire', 'launch', 'hit', 'damage', 'kill', 'death'].map(ev),
  };
  const shooter = shooterOf(ds);
  const model = level && level.kind === 'model' && !level.stream && level.vertices.length > 0 ? level : null;
  return {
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
      sessionUnit: /round/i.test(match?.name ?? ds.roleColumns?.session ?? '') ? 'round' : 'match',
    },
    // Units in a metre, as the replay reckons it (`replayData.unitsPerMetre`): from the file's entity size.
    lens: { upm: unitsPerMetreOf(ds), events: { launch: ev('launch'), fire: ev('fire'), takeoff: ev('takeoff'), landing: ev('landing') }, shooterMap: shooter?.map },
    shooterCol: shooter?.col ?? null,
    bcols: behaviourColumns(ds),
    match: match?.data ?? null,
    ghost: ghostRows(ds),
  };
}

function chunk(p: Prep, lo: number, n: number): { chunk: InsightChunk; transfer: ArrayBuffer[] } {
  const { chunk: c, transfer } = chunkAt(p.cmp, lo, n);
  // A death said again and a wreck's positions are no rows: without a place they are not counted.
  if (p.ghost) for (let j = 0; j < n; j++) if (p.ghost[lo + j]) c.px[j] = NaN;
  if (p.match) {
    const s = p.match.slice(lo, lo + n);
    transfer.push(s.buffer as ArrayBuffer);
    (c as { session: Uint32Array | null }).session = s;
  }
  let target: Uint32Array | null = null;
  if (p.meta.targetMap) {
    const col = p.ds.attrs.find((a) => a.name === CANON.targetClass)?.data as Uint32Array | undefined;
    if (col) {
      target = col.slice(lo, lo + n);
      transfer.push(target.buffer as ArrayBuffer);
    }
  }
  // The launching unit of weapon rows, for the lens (`lensMetrics.ts`: launch ranges, kill chain).
  let shooter: Uint32Array | null = null;
  if (p.shooterCol) {
    shooter = p.shooterCol.slice(lo, lo + n);
    transfer.push(shooter.buffer as ArrayBuffer);
  }
  // Rounds and loadouts, for the behaviour analysis (`behaviour/feed.ts`).
  const b = p.bcols;
  const part = <T extends Float32Array | Uint8Array>(a: T | null): T | null => {
    if (!a) return null;
    const s = a.slice(lo, lo + n) as T;
    transfer.push(s.buffer as ArrayBuffer);
    return s;
  };
  const extra = b ? { bround: part(b.round), bequip: part(b.equip), blive: part(b.live) } : {};
  return { chunk: { ...({ ...c, target, shooter } as InsightChunk), ...extra }, transfer };
}

/** Columns naming the unit that fired or launched a row's weapon, in order of preference. */
const SHOOTER_COLUMNS = ['Shooter', 'Launcher', 'shooter', 'launcher', 'attacker', 'Attacker'];

/**
 * The shooter column's categories as person indices: by the whole label, else
 * by its trailing object id (`#5702`), as Tacview-derived labels carry one.
 */
function shooterOf(ds: Dataset): { col: Uint32Array; map: Int32Array } | null {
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
  return map.some((v) => v >= 0) ? { col: a.data as Uint32Array, map } : null;
}

/** The people the report names by index, named; the matches counted where no column names them. */
function resolve(r: InsightReport, ds: Dataset): InsightReport {
  if (r.dataset.matches <= 1 && (ds.recordingsAligned ?? 0) > 1) r.dataset.matches = ds.recordingsAligned!;
  for (const ins of r.insights) {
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
function fightExtent(ds: Dataset): number {
  const ev = ds.attrs.find((a) => a.name === CANON.event && a.categories);
  if (!ev) return 0;
  const want = ev.categories!.map((c) => c === 'kill' || c === 'death');
  const data = ev.data as Uint32Array;
  const xs: number[] = [];
  const zs: number[] = [];
  for (let r = 0; r < ds.count; r++) {
    if (!want[data[r]]) continue;
    const x = ds.px[r];
    const z = ds.pz[r];
    if (!(x === x && z === z) || (x === 0 && z === 0)) continue;
    xs.push(x);
    zs.push(z);
  }
  if (xs.length < 20) return 0;
  const span = (v: number[]) => {
    v.sort((a, b) => a - b);
    return v[Math.floor(v.length * 0.95)] - v[Math.floor(v.length * 0.05)];
  };
  return Math.max(span(xs), span(zs));
}

/** Grid findings kept below the story's, at most. */
const GRID_KEPT = 4;

/** The rows the analysis covers, where the scope leaves some out; null for all. */
function shownRows(p: Prep): Uint8Array | null {
  const sc = p.scope;
  const narrowed = sc.filters.length > 0 || sc.session >= 0 || (sc.groupShown && sc.groupShown.some((v) => v === 0));
  if (!narrowed) return null;
  const out = new Uint8Array(p.ds.count);
  for (let lo = p.cmp.lo; lo < p.cmp.hi; lo += COMPARE_CHUNK) {
    const n = Math.min(COMPARE_CHUNK, p.cmp.hi - lo);
    const c = chunkAt(p.cmp, lo, n).chunk;
    for (let j = 0; j < n; j++) if (rowShown(sc, c, j)) out[lo + j] = 1;
  }
  return out;
}

/**
 * The match story (`story.ts`) on top, the grid's findings below it, at most
 * a few, and every one of them counted again from the rows (`validate.ts`):
 * a finding whose numbers do not hold is not shown. A player found on one of
 * their lives alone (a War Thunder track) is the story's to tell, by player.
 */
function finishStory(rep: InsightReport, p: Prep, pick: StoryPick): InsightReport {
  const t0 = performance.now();
  let story: ReturnType<typeof storyOf> = { insights: [], matches: [] };
  try {
    story = storyOf({ ds: p.ds, filters: pick.filters, session: p.scope.session, upm: p.info.upm ?? 1 });
  } catch (e) {
    console.warn('insights: the match story failed', e);
  }
  for (const ins of story.insights) ins.matchIds = story.matches.map((m) => m.id);
  // A place as wide as the fighting is no place: measured against where the kills and deaths are, not the
  // data's bounds (aircraft fly far beyond a tank battle).
  const fight = fightExtent(p.ds);
  const tooWide = (i: Insight) => !!i.place && fight > 0 && 2 * i.place.radius > WHOLE_FIGHT * fight;
  for (const i of rep.insights) if (tooWide(i)) (rep.dropped ??= []).push({ id: i.id, kind: i.kind, reason: 'wholeMap' });
  const grid = rep.insights
    .filter((i) => !tooWide(i))
    .filter((i) => !(story.insights.length && i.kind.startsWith('players.')))
    .map((i) => Object.assign(i, { usefulness: (i.usefulness ?? i.strength) * 0.8 }));
  let kept: Insight[] = [];
  let rejected: { id: string; kind: string; why: string }[] = [];
  try {
    ({ kept, rejected } = validateInsights({ ds: p.ds, report: rep, matches: story.matches, shown: shownRows(p) }, [...story.insights, ...grid]));
  } catch (e) {
    // Nothing unchecked is shown.
    console.warn('insights: the check failed', e);
    kept = [];
  }
  rep.elapsedMs += performance.now() - t0;
  console.info(`insights: story and check ${Math.round(performance.now() - t0)} ms`);
  for (const r of rejected) console.warn(`insights: left out ${r.id}, its numbers do not hold (${r.why})`);
  const st = kept.filter((i) => i.detector === 'story').sort((a, b) => b.strength - a.strength);
  const rest = kept.filter((i) => i.detector !== 'story').slice(0, GRID_KEPT);
  rep.insights = [...st, ...rest];
  rep.rejected = rejected;
  return rep;
}

/** The whole thing on this thread: for the tests and small data. */
/** `pick` adds the match story and the check (`finishStory`), as the panel shows it; without, the detectors' report. */
export function insightsSync(ds: Dataset, scope: CompareScope, level: Level | null = null, pick: StoryPick | null = null): InsightReport {
  const p = prepare(ds, scope, level);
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
  const report = finishInsights(job, p.names, p.info);
  report.lens = safeFinishLens(lens, job, p.names.teams);
  if (report.lens) report.lens.behaviour = finishBehaviour(beh);
  // Close quarters and esports measures (`cqb/`), where the data carries them.
  if (report.lens) report.lens.cqb = cqbSync(ds, scope);
  mergeOutcome(report);
  return pick ? finishStory(resolve(report, ds), p, pick) : resolve(report, ds);
}

/** The insights in a worker; rejects with an AbortError when `signal` is aborted. */
export function runInsights(
  ds: Dataset,
  scope: CompareScope,
  level: Level | null,
  opts: { signal?: AbortSignal; onProgress?: (fraction: number) => void; pick?: StoryPick } = {},
): Promise<InsightReport> {
  const p = prepare(ds, scope, level);
  // Close quarters and esports measures in their own worker, alongside (`cqb/run.ts`).
  const cqb = runCqb(ds, scope, opts.signal).catch(() => undefined);
  const lv = p.level?.vertices ?? null;
  return new Promise((resolveP, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    let nextLevel = 0;
    let next = p.cmp.lo;
    let inFlight = 0;
    let finishing = false;
    let over = false;
    const total = p.cmp.hi - p.cmp.lo;
    const end = () => {
      over = true;
      worker.terminate();
    };
    const fail = (e: unknown) => {
      if (over) return;
      end();
      reject(e);
    };
    opts.signal?.addEventListener('abort', () => fail(new DOMException('aborted', 'AbortError')), { once: true });
    const pump = () => {
      while (!over && inFlight < IN_FLIGHT && lv && nextLevel < lv.length) {
        const v = lv.slice(nextLevel, Math.min(lv.length, nextLevel + LEVEL_CHUNK));
        worker.postMessage({ type: 'level', v, stride: 6 }, [v.buffer]);
        nextLevel += LEVEL_CHUNK;
        inFlight++;
      }
      while (!over && inFlight < IN_FLIGHT && (!lv || nextLevel >= lv.length) && next < p.cmp.hi) {
        const n = Math.min(COMPARE_CHUNK, p.cmp.hi - next);
        const { chunk: c, transfer } = chunk(p, next, n);
        worker.postMessage({ type: 'chunk', chunk: c }, transfer);
        next += n;
        inFlight++;
      }
      if (!over && !finishing && (!lv || nextLevel >= lv.length) && next >= p.cmp.hi && inFlight === 0) {
        finishing = true;
        worker.postMessage({ type: 'finish', names: p.names, info: p.info });
      }
    };
    worker.onmessage = (e: MessageEvent<{ type: 'ack' } | { type: 'done'; report: InsightReport }>) => {
      if (over) return;
      const m = e.data;
      if (m.type === 'ack') {
        inFlight--;
        opts.onProgress?.(total > 0 ? Math.max(0, next - p.cmp.lo - inFlight * COMPARE_CHUNK) / total : 1);
        pump();
      } else {
        end();
        const rep = resolve(m.report, ds);
        void cqb.then((c) => {
          if (c && rep.lens) {
            rep.lens.cqb = c;
            // What decided the rounds ranks among the findings.
            mergeOutcome(rep);
            resolve(rep, ds);
          }
          if (opts.signal?.aborted) return;
          resolveP(finishStory(rep, p, opts.pick ?? { filters: [], session: p.scope.session }));
        });
      }
    };
    worker.onerror = (e) => fail(new Error(e.message || 'insight worker failed'));
    if (opts.signal?.aborted) return fail(new DOMException('aborted', 'AbortError'));
    worker.postMessage({ type: 'start', meta: p.meta, scope: p.scope, lens: p.lens });
    pump();
  });
}
