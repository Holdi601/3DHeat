/**
 * The insight engine: the pass's tables through every detector, into one
 * report. Free of any thread, so the worker and the tests run the same code.
 */

import { DETECTOR_LIST, type DetectContext, type InsightNames } from './detectors';
import { COARSE, MID, type InsightJob } from './pass';
import { curateInsights, neverSaid, PLAYER_MATCHES, rankInsights, type Dropped, type SpawnSpot } from './curate';
import { attachSpread } from './consistency';
import { runContrasts } from './contrast';
import { DEATH, KILL, type FightTable } from './fights';
import { bhAdjust, confidenceLevel, strengthOf } from './stats';
import type { DetectorRun, Insight, InsightReport, InsightValue } from './types';

/** False discovery rate every detector holds its findings to. */
export const FDR = 0.05;
/** Insights in a report at most, strongest first. */
export const MAX_INSIGHTS = 40;
/** Mid cells holding at least this share of all life starts (and 3) are a spawn. */
const SPAWN_SHARE = 0.01;

export interface ReportInfo {
  name: string;
  rows: number;
  hasLevel: boolean;
  /** World units in a metre. */
  upm?: number;
  sessionUnit?: 'match' | 'round';
  /** The rows are of several maps: no place is said. */
  manyMaps?: boolean;
}

/** Mean row height per cell of a coarser grid, from the fine cells. */
function heights(job: InsightJob, step: number, w: number, h: number): Float64Array {
  const g = job.meta.grid;
  const sum = new Float64Array(w * h);
  const n = new Float64Array(w * h);
  for (let z = 0; z < g.nz; z++)
    for (let x = 0; x < g.nx; x++) {
      const fi = z * g.nx + x;
      if (!job.fN[fi]) continue;
      const c = Math.floor(z / step) * w + Math.floor(x / step);
      sum[c] += job.fY[fi];
      n[c] += job.fN[fi];
    }
  for (let i = 0; i < sum.length; i++) sum[i] = n[i] > 0 ? sum[i] / n[i] : NaN;
  return sum;
}

/** A place's kills are the place's only when this many people made them, none of them more than this share. */
const PLACE_PEOPLE = 3;
const TOP_PERSON = 0.6;

/**
 * Every finding held to one false discovery rate over everything the
 * detectors looked at together, not each detector to its own: ten detectors
 * at 5% each say something about pure noise two times in five.
 */
export function holdTogether(all: Insight[], tests: number, fdr: number): { kept: Insight[]; chance: Insight[] } {
  const m = Math.max(tests, all.length);
  const q = bhAdjust(all.map((i) => i.confidence.p), m);
  const kept: Insight[] = [];
  const chance: Insight[] = [];
  all.forEach((i, k) => {
    const v = Math.max(i.confidence.p, i.confidence.q, q[k]);
    if (!(v < fdr)) return void chance.push(i);
    // A detector may weigh its own findings less (quiet ground): that weight stays.
    const own = strengthOf(i.effect.value, i.confidence.q);
    i.strength = Math.round((own > 0 ? i.strength / own : 1) * strengthOf(i.effect.value, v) * 1e4) / 1e4;
    i.confidence = { ...i.confidence, q: v, level: confidenceLevel(v), tests: m };
    kept.push(i);
  });
  return { kept, chance };
}

/** Whether a power position is one or two people's kills rather than the place's. */
function oneMansPlace(ins: Insight, f: FightTable, job: InsightJob): boolean {
  if (ins.kind !== 'power.kd' || !ins.cells?.length) return false;
  const g = job.meta.grid;
  const cells = new Set(ins.cells);
  const per = new Map<number, number>();
  let n = 0;
  for (let i = 0; i < f.n; i++) {
    if (f.kind[i] !== KILL) continue;
    const fx = Math.floor((f.x[i] - g.x0) / g.f);
    const fz = Math.floor((f.z[i] - g.z0) / g.f);
    if (!(fx >= 0 && fz >= 0) || !cells.has(Math.floor(fz / MID) * g.mx + Math.floor(fx / MID))) continue;
    per.set(f.person[i], (per.get(f.person[i]) ?? 0) + 1);
    n++;
  }
  return n > 0 && (per.size < PLACE_PEOPLE || Math.max(...per.values()) > TOP_PERSON * n);
}

/** Whether a person fought in matches enough to be judged; in a single match everyone did. */
export function judgedOn(f: FightTable | null): (person: number) => boolean {
  if (!f || f.matches < 2) return () => true;
  const of = new Map<number, Set<number>>();
  for (let i = 0; i < f.n; i++) (of.get(f.track[i]) ?? of.set(f.track[i], new Set()).get(f.track[i])!).add(f.match[i]);
  return (p) => (of.get(p)?.size ?? 0) >= PLAYER_MATCHES;
}

/** `fights` (the kills and deaths, `fights.ts`) adds the side-by-side comparisons (`contrast.ts`). */
export function finishInsights(job: InsightJob, names: InsightNames, info: ReportInfo, now: () => number = () => performance.now(), fights: FightTable | null = null): InsightReport {
  const t0 = now();
  const g = job.meta.grid;
  const ctx: DetectContext = {
    job,
    names,
    fdr: FDR,
    midY: heights(job, MID, g.mx, g.mz),
    coarseY: heights(job, COARSE, g.cx, g.cz),
  };
  const runs: DetectorRun[] = [];
  /** Of each detector's tests, those whose finding could be said. */
  const asked = new Map<string, number>();
  let all: Insight[] = [];
  for (const d of DETECTOR_LIST) {
    const s = now();
    const why = d.skip(ctx);
    if (why) {
      runs.push({ id: d.id, ran: false, skipped: why, tests: 0, found: 0, ms: 0 });
      continue;
    }
    const r = d.run(ctx);
    all.push(...r.insights);
    if (r.asked !== undefined) asked.set(d.id, r.asked);
    runs.push({ id: d.id, ran: true, tests: r.tests, found: r.insights.length, ms: Math.round(now() - s) });
  }
  const spots = spawnSpots(job);
  {
    const s = now();
    if (!fights) runs.push({ id: 'contrast', ran: false, skipped: 'insights.skip.noEvents', tests: 0, found: 0, ms: 0 });
    else if (count(fights, KILL) + count(fights, DEATH) < 20) runs.push({ id: 'contrast', ran: false, skipped: 'insights.skip.fewKills', tests: 0, found: 0, ms: 0 });
    else {
      const r = runContrasts({ fights, grid: g, names, fdr: FDR, spawns: spots });
      for (const i of r.insights) if (i.place) i.place.y = heightAt(ctx.coarseY, g, i.place);
      all.push(...r.insights);
      runs.push({ id: 'contrast', ran: true, tests: r.tests, found: r.insights.length, ms: Math.round(now() - s) });
    }
  }
  const early: Dropped[] = [];
  const judged = judgedOn(fights);
  if (fights && fights.matches > 1) {
    // Their kills and their deaths: two questions a player with matches enough.
    const people = [...new Set(fights.track)].filter(judged).length;
    asked.set('players', Math.min(runs.find((r) => r.id === 'players')?.tests ?? 0, 2 * people));
  }
  // What is never said is not asked either: a question whose answer nobody hears still makes every other one harder to pass.
  const powerRan = runs.some((r) => r.id === 'power' && r.ran);
  all = all.filter((i) => {
    const reason = neverSaid(i, { powerRan, manyMaps: !!info.manyMaps }) ?? (i.kind.startsWith('players.') && !judged(i.subject.personIndex ?? -1) ? 'fewMatches' : null);
    if (reason) early.push({ id: i.id, kind: i.kind, reason });
    return !reason;
  });
  {
    const { kept, chance } = holdTogether(all, runs.reduce((a, r) => a + (asked.get(r.id) ?? r.tests), 0), FDR);
    for (const i of chance) early.push({ id: i.id, kind: i.kind, reason: 'chance' });
    all = kept.filter((i) => {
      if (!fights || !oneMansPlace(i, fights, job)) return true;
      early.push({ id: i.id, kind: i.kind, reason: 'onePlayer' });
      return false;
    });
  }
  // How each finding spreads over the matches (or rounds), where there are several.
  const m0 = job.meta;
  const evIndex = (name: string) => names.events.indexOf(name);
  for (const i of all) attachSpread(job, i, m0.kill, m0.death, evIndex);
  // Left out: findings that say nothing (whole-map places, the rear, the spawns, one match's doing); the rest by usefulness.
  const { kept, dropped } = curateInsights(all, {
    mapExtent: Math.max(g.nx, g.nz) * g.f,
    presence: job.presence,
    spawns: spots,
    powerRan,
  });
  dropped.push(...early);
  const ranked = rankInsights(kept, dropped);
  let crossings = 0;
  for (let i = 0; i < job.mPasses.length; i++) crossings += job.mPasses[i];
  let matches = 0;
  if (job.sessAny) for (let s = 0; s < job.sessAny.length; s++) matches += job.sessAny[s];
  const m = job.meta;
  return {
    schema: 'heat3d.insights/1',
    dataset: {
      name: info.name,
      rows: info.rows,
      shownRows: job.shown,
      matches: job.sessAny ? matches : 1,
      persons: m.persons,
      teams: m.teams,
      hasLevel: info.hasLevel,
      exposure: m.hasLife ? 'seconds' : 'samples',
      upm: info.upm ?? 1,
      sessionUnit: info.sessionUnit ?? 'match',
    },
    grid: { x0: g.x0, z0: g.z0, fine: g.f, mid: g.f * MID, coarse: g.f * COARSE, nx: g.nx, nz: g.nz },
    baseline: {
      presence: Math.round(job.presence * 10) / 10,
      kills: m.kill >= 0 ? job.events[m.kill] : 0,
      deaths: m.death >= 0 ? job.events[m.death] : 0,
      spawns: job.lives.n,
      crossings,
    },
    ...(m.values?.length ? { values: valuesOf(job, names) } : {}),
    detectors: runs,
    insights: ranked.slice(0, MAX_INSIGHTS),
    dropped,
    spawnSpots: spots.map((s) => ({ x: Math.round(s.x), z: Math.round(s.z), starts: s.starts })),
    fdr: FDR,
    elapsedMs: Math.round(now() - t0),
  };
}

const count = (f: FightTable, kind: number): number => {
  let n = 0;
  for (let i = 0; i < f.n; i++) if (f.kind[i] === kind) n++;
  return n;
};

/** The ground's height at a place, from the coarse cell's rows. */
function heightAt(y: Float64Array, g: InsightJob['meta']['grid'], p: { x: number; z: number }): number {
  const s = g.f * COARSE;
  const v = y[Math.min(g.cz - 1, Math.max(0, Math.floor((p.z - g.z0) / s))) * g.cx + Math.min(g.cx - 1, Math.max(0, Math.floor((p.x - g.x0) / s)))];
  return Number.isFinite(v) ? v : 0;
}

/** Where lives start: the mid cells that hold at least `SPAWN_SHARE` of all life starts. */
function spawnSpots(job: InsightJob): SpawnSpot[] {
  const lv = job.lives;
  if (lv.n < 10) return [];
  const g = job.meta.grid;
  const per = new Map<number, number>();
  for (let i = 0; i < lv.n; i++) per.set(lv.cell[i], (per.get(lv.cell[i]) ?? 0) + 1);
  const floor = Math.max(3, lv.n * SPAWN_SHARE);
  const size = g.f * MID;
  const out: SpawnSpot[] = [];
  for (const [mi, n] of per) {
    if (n < floor) continue;
    out.push({ x: g.x0 + ((mi % g.mx) + 0.5) * size, z: g.z0 + (Math.floor(mi / g.mx) + 0.5) * size, radius: size * 0.71, starts: n });
  }
  return out;
}

/** Each value column's totals: by group, and the ten players with the most. */
function valuesOf(job: InsightJob, names: InsightNames): InsightValue[] {
  const cols = job.meta.values ?? [];
  const T = job.teamVal.length / Math.max(1, cols.length);
  const P = job.meta.persons;
  return cols.map((column, c) => {
    const byTeam: Record<string, number> = {};
    for (let g = 0; g < T; g++) {
      const v = job.teamVal[c * T + g];
      if (v !== 0) byTeam[names.teams[g] ?? `#${g}`] = Math.round(v);
    }
    const top: { personIndex: number; value: number }[] = [];
    for (let p = 0; p < P; p++) {
      const v = job.personVal[c * P + p];
      if (v === 0) continue;
      if (top.length < 10 || Math.abs(v) > Math.abs(top[top.length - 1].value)) {
        top.push({ personIndex: p, value: Math.round(v) });
        top.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
        if (top.length > 10) top.pop();
      }
    }
    return { column, total: Math.round(job.valTotal[c]), rows: job.valRows[c], byTeam, topPlayers: top };
  });
}
