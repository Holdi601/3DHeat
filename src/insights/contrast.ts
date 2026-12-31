/**
 * Side-by-side comparisons of the kills and deaths (`fights.ts`): is a weapon,
 * a side, a vehicle or a time of the match different here from everywhere
 * else? Each question is a two-by-two: how often something is so inside a
 * group (a place, a time, a vehicle) against outside it.
 *
 *   contrast.weaponPlace   a weapon's share of the kills made from a place
 *   contrast.sidePlace     a side's share of won duels fought from a place
 *   contrast.vehiclePlace  the same for a vehicle
 *   contrast.vehicle       a vehicle's share of won duels, against all others
 *   contrast.sideTime      a side's share of the kills in a stretch of the match
 *   contrast.placeTime     a place that is fought over in one stretch only
 *   contrast.pace          a stretch in which far more people die
 *
 * Kills of one player, or of one match, are not independent: someone who
 * camps one window for an evening makes fifty kills there and says nothing
 * about the window. So each test is held to two standards, and the worse p
 * counts: the exact binomial over the events, and a score test whose variance
 * comes from whole matches (whole players, with few matches), compared within
 * each match (match fixed effects), as Student's t with their number less one.
 * Every test looked at counts for the false discovery rate, also those too
 * weak to work out.
 *
 * Pure: the table and the grid in, findings out; runs in the worker.
 */

import { COARSE, MID, type Grid } from './pass';
import { DEATH, KILL, type FightTable, type NamedColumn } from './fights';
import { betaInc, confidenceLevel, shareTest, strengthOf } from './stats';
import type { Insight, InsightClaim, InsightFilter, InsightPlace } from './types';

/** Events a group must hold to be asked about: fewer say nothing. */
export const MIN_GROUP = 12;
/** And this many of them the way the finding says. */
const MIN_HITS = 8;
/** From this many matches on, whole matches are the independent units; below it, the players. */
export const MATCH_UNITS = 8;
/** Independent units a finding needs in its group. */
export const MIN_UNITS = 4;
/** One unit may make at most this share of a finding. */
const TOP_UNIT = 0.5;
/** Odds ratio from which a difference is worth saying. */
const LARGE = 1.8;
/** Values of a weapon or vehicle column compared, the most frequent. */
const TOP_VALUES = 40;
/** Stretches a match is cut into at most. */
const MAX_BINS = 12;
const BIN_SECS = [5, 10, 15, 20, 30, 60, 120, 180, 300, 600, 900, 1800, 3600, 7200];

export interface ContrastNames {
  eventColumn: string;
}

export interface ContrastInput {
  fights: FightTable;
  grid: Grid;
  names: ContrastNames;
  fdr: number;
  /** Lives that start in a mid cell mark a spawn: a side is strong at its own spawn whatever the ground. */
  spawns?: { x: number; z: number; radius: number }[];
}

export interface ContrastResult {
  insights: Insight[];
  /** Questions asked. */
  tests: number;
}

/** What a group against the rest came to. */
export interface Contrast {
  k: number;
  n: number;
  k0: number;
  n0: number;
  p: number;
  /** Independent units with an event in the group, those in which it holds, and the biggest one's share of the hits. */
  units: number;
  holding: number;
  topShare: number;
  shrunk: number;
  raw: number;
  lo: number;
  hi: number;
}

/** Two-sided p of Student's t. */
const tTwoSided = (t2: number, dof: number) => (dof > 0 ? betaInc(dof / 2, 0.5, dof / (dof + t2)) : 1);

/**
 * One yes/no question over a set of events, ready for many groups: `hit` per
 * event, the events' matches and units. `ask` compares a group with the rest.
 */
export class Question {
  readonly N: number;
  readonly K: number;
  private readonly nM: Float64Array;
  private readonly pM: Float64Array;
  /** Per unit, the hits beyond its matches' shares over all its events: what the rest adds to a unit's score. */
  private readonly rest: Map<number, number> | null;

  constructor(
    events: ArrayLike<number>,
    private readonly hit: (e: number) => boolean,
    match: Int32Array | ((e: number) => number),
    private readonly unit: (e: number) => number,
    matches: number,
    byMatch: boolean,
  ) {
    this.matchAt = typeof match === 'function' ? match : (e) => match[e];
    const kM = new Float64Array(matches);
    this.nM = new Float64Array(matches);
    let K = 0;
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      this.nM[this.matchAt(e)]++;
      if (hit(e)) {
        kM[this.matchAt(e)]++;
        K++;
      }
    }
    this.N = events.length;
    this.K = K;
    this.pM = kM.map((k, m) => (this.nM[m] > 0 ? k / this.nM[m] : 0));
    // With matches as units each one's hits beyond its own share add up to nothing.
    this.rest = byMatch ? null : new Map();
    if (this.rest)
      for (let i = 0; i < events.length; i++) {
        const e = events[i];
        const c = unit(e) * matches + this.matchAt(e);
        this.rest.set(c, (this.rest.get(c) ?? 0) + (hit(e) ? 1 : 0) - this.pM[this.matchAt(e)]);
      }
    this.matches = matches;
  }
  private readonly matches: number;
  private readonly matchAt: (e: number) => number;

  ask(group: ArrayLike<number>, only: 'more' | 'both' = 'both'): Contrast | null {
    const n = group.length;
    if (n < MIN_GROUP || n >= this.N) return null;
    let k = 0;
    const score = new Map<number, number>();
    const inM = new Map<number, number>();
    const unitN = new Map<number, number>();
    const unitK = new Map<number, number>();
    for (let i = 0; i < n; i++) {
      const e = group[i];
      const m = this.matchAt(e);
      const h = this.hit(e) ? 1 : 0;
      const u = this.unit(e);
      k += h;
      inM.set(m, (inM.get(m) ?? 0) + 1);
      const c = this.rest ? u * this.matches + m : m;
      score.set(c, (score.get(c) ?? 0) + h - this.pM[m]);
      unitN.set(u, (unitN.get(u) ?? 0) + 1);
      unitK.set(u, (unitK.get(u) ?? 0) + h);
    }
    const base = shareTest(k, n, this.K - k, this.N - n);
    const more = base.raw >= 1;
    if (only === 'more' && !more) return null;
    let U = 0;
    for (const v of score.values()) U += v;
    // Each unit's score: its part in the group, less the group's part of the match times all it did.
    const per = new Map<number, number>();
    if (this.rest) {
      for (const [c, r] of this.rest) {
        const m = c % this.matches;
        const s = (score.get(c) ?? 0) - ((inM.get(m) ?? 0) / Math.max(1, this.nM[m])) * r;
        const u = Math.floor(c / this.matches);
        per.set(u, (per.get(u) ?? 0) + s);
      }
    } else for (const [c, s] of score) per.set(c, s);
    let V = 0;
    for (const s of per.values()) V += s * s;
    // What the events alone would vary by, drawn from each match without putting back.
    let V0 = 0;
    for (const [m, g] of inM) {
      const N = this.nM[m];
      const p = this.pM[m];
      if (N > 1) V0 += (g * (N - g) * p * (1 - p)) / (N - 1);
    }
    const G = unitN.size;
    const v = Math.max(G > 1 ? (V * G) / (G - 1) : V, V0);
    const pUnits = v > 0 && Math.sign(U) === (more ? 1 : -1) ? tTwoSided((U * U) / v, G - 1) : 1;
    // Fewer events' worth where they come in bunches: the interval widens with it.
    const deff = V0 > 0 ? Math.max(1, v / V0) : 1;
    const eff = shareTest(k / deff, n / deff, this.K - k, this.N - n);
    const share0 = (this.K - k) / (this.N - n);
    let holding = 0;
    let top = 0;
    for (const [u, c] of unitN) {
      const h = unitK.get(u)!;
      if (more ? h / c > share0 : h / c < share0) holding++;
      top = Math.max(top, more ? h : c - h);
    }
    const hits = more ? k : n - k;
    return { k, n, k0: this.K - k, n0: this.N - n, p: Math.max(base.p, pUnits), units: G, holding, topShare: hits > 0 ? top / hits : 0, shrunk: eff.shrunk, raw: base.raw, lo: eff.lo, hi: eff.hi };
  }
}

/** Whether a comparison is worth saying before its q is known: enough events and units, a real difference, no one unit's doing. */
function sayable(c: Contrast): boolean {
  const more = c.shrunk >= 1;
  if ((more ? c.k : (c.k0 / c.n0) * c.n) < MIN_HITS) return false;
  if (c.units < MIN_UNITS || c.topShare > TOP_UNIT) return false;
  if (c.holding < 0.5 * c.units) return false;
  return more ? c.shrunk >= LARGE : c.shrunk <= 1 / LARGE;
}

/** The stretch length that cuts a match of `secs` into at most `MAX_BINS`. */
export function binFor(secs: number): number {
  return BIN_SECS.find((b) => secs / b <= MAX_BINS) ?? Math.ceil(secs / MAX_BINS / 3600) * 3600;
}

/** To three places; a share that is nearly none or nearly all is never rounded to it, since a sentence says "none" and "every". */
const r3 = (v: number) => {
  const r = Math.round(v * 1000) / 1000;
  return !Number.isFinite(v) || r === 0 || r === 1 ? v : r;
};
const fin = (v: number) => (Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : null);

export function runContrasts(inp: ContrastInput): ContrastResult {
  const { fights: f, grid: g } = inp;
  const size = g.f * COARSE;
  const cell = new Int32Array(f.n).fill(-1);
  const ok: number[] = [];
  const active = new Set<number>();
  for (let i = 0; i < f.n; i++) {
    if (f.match[i] < 0 || f.person[i] < 0) continue;
    ok.push(i);
    active.add(f.match[i]);
    const x = f.x[i];
    const z = f.z[i];
    if (!(x === x && z === z)) continue;
    const fx = Math.min(g.nx - 1, Math.max(0, Math.floor((x - g.x0) / g.f)));
    const fz = Math.min(g.nz - 1, Math.max(0, Math.floor((z - g.z0) / g.f)));
    cell[i] = Math.floor(fz / COARSE) * g.cx + Math.floor(fx / COARSE);
  }
  const byMatch = active.size >= MATCH_UNITS;
  const unit = byMatch ? (e: number) => f.match[e] : (e: number) => f.person[e];
  const ask = (events: number[], hit: (e: number) => boolean) => new Question(events, hit, f.match, unit, f.matches, byMatch);
  const kills = ok.filter((i) => f.kind[i] === KILL);
  const deaths = ok.filter((i) => f.kind[i] === DEATH);
  const drafts: Draft[] = [];
  let tests = 0;
  const groupBy = (events: number[], of: (e: number) => number): Map<number, number[]> => {
    const m = new Map<number, number[]>();
    for (const e of events) {
      const c = of(e);
      if (c < 0) continue;
      const l = m.get(c);
      if (l) l.push(e);
      else m.set(c, [e]);
    }
    return m;
  };
  const topOf = (events: number[], col: NamedColumn): number[] =>
    [...groupBy(events, (e) => col.id[e])].filter(([, l]) => l.length >= 2 * MIN_GROUP).sort((a, b) => b[1].length - a[1].length).slice(0, TOP_VALUES).map(([v]) => v);
  /** Ask every group; every one asked counts as a test, whatever came of it. */
  const each = (q: Question, groups: Map<number, number[]>, only: 'more' | 'both', make: (v: number, c: Contrast) => Omit<Draft, 'c' | 'group' | 'cell'> & { cell?: number }, group: string) => {
    for (const [v, list] of groups) {
      if (list.length < MIN_GROUP) continue;
      // A group where the answer could not be "yes" often enough at the usual share still counts.
      tests++;
      const c = q.ask(list, only);
      if (c && sayable(c)) {
        const d = make(v, c);
        drafts.push({ ...d, c, group, cell: d.cell ?? -1 });
      }
    }
  };
  const place = (events: number[]): InsightPlace => {
    // Centred on the events themselves, no wider than the cell.
    let x = 0;
    let z = 0;
    for (const e of events) {
      x += f.x[e];
      z += f.z[e];
    }
    x /= events.length;
    z /= events.length;
    return { x, y: 0, z, radius: size * 0.71, grid: 'coarse', cell: size };
  };
  const mids = (ci: number): number[] => {
    const R = COARSE / MID;
    const out: number[] = [];
    for (let dz = 0; dz < R; dz++)
      for (let dx = 0; dx < R; dx++) {
        const x = (ci % g.cx) * R + dx;
        const z = Math.floor(ci / g.cx) * R + dz;
        if (x < g.mx && z < g.mz) out.push(z * g.mx + x);
      }
    return out;
  };
  const event = (...values: string[]): InsightFilter => ({ by: 'category', column: inp.names.eventColumn, values });
  const only = (col: NamedColumn, v: number): InsightFilter => ({ by: 'category', column: col.column, values: [col.labels[v]] });
  const shares = (c: Contrast) => ({ herePct: r3(c.k / c.n), elsePct: r3(c.k0 / c.n0) });

  // ---- Places. Few enough cells hold enough events for each to be asked about every weapon, side and vehicle.
  if (f.weapon) {
    const w = f.weapon;
    const armed = kills.filter((e) => w.id[e] >= 0);
    const at = groupBy(armed, (e) => cell[e]);
    for (const v of topOf(armed, w)) {
      each(ask(armed, (e) => w.id[e] === v), at, 'more', (ci, c) => ({
        kind: 'weaponPlace', key: `${w.labels[v]}@${ci}`, cell: ci,
        params: { weapon: w.labels[v], hits: c.k, total: c.n, ...shares(c) },
        evidence: { kills: c.k, killsHere: c.n, killsElsewhere: c.k0, allElsewhere: c.n0 },
        place: place(at.get(ci)!.filter((e) => w.id[e] === v)), cells: mids(ci),
        filters: [event('kill'), only(w, v)],
        claims: [{ what: 'rows', event: ['kill'], value: c.k, column: w.column, label: w.labels[v], cells: mids(ci) }],
      }), `weapon:${v}`);
    }
  }
  const sides = [...groupBy(ok, (e) => f.team[e])].filter(([t, l]) => l.length >= 2 * MIN_GROUP && !!f.teams[t]?.trim()).map(([t]) => t);
  if (sides.length >= 2 && sides.length <= 8) {
    const atSpawn = (ci: number) => {
      const x = g.x0 + ((ci % g.cx) + 0.5) * size;
      const z = g.z0 + (Math.floor(ci / g.cx) + 0.5) * size;
      return (inp.spawns ?? []).some((s) => Math.hypot(s.x - x, s.z - z) < s.radius + size * 0.71);
    };
    for (const t of sides) {
      const own = ok.filter((e) => f.team[e] === t);
      const at = groupBy(own, (e) => cell[e]);
      each(ask(own, (e) => f.kind[e] === KILL), at, 'both', (ci, c) => ({
        kind: 'sidePlace', variant: c.shrunk < 1 ? 'weak' : undefined, key: `${f.teams[t]}@${ci}`, cell: ci, atSpawn: atSpawn(ci),
        params: { team: f.teams[t], kills: c.k, deaths: c.n - c.k, ...shares(c) },
        evidence: { kills: c.k, deaths: c.n - c.k, killsElsewhere: c.k0, deathsElsewhere: c.n0 - c.k0 },
        place: place(at.get(ci)!), cells: mids(ci),
        filters: [event('kill', 'death'), { by: 'team', values: [f.teams[t]] }],
        team: f.teams[t],
        claims: [
          { what: 'rows', event: ['kill'], value: c.k, team: t, cells: mids(ci) },
          { what: 'rows', event: ['death'], value: c.n - c.k, team: t, cells: mids(ci) },
        ],
      }), `side:${t}`);
    }
  }
  if (f.vehicle) {
    const w = f.vehicle;
    const known = ok.filter((e) => w.id[e] >= 0);
    // As few kinds as there are sides are the sides again (a player model each), not something to pick.
    const common = topOf(known, w);
    const top = common.length > Math.max(2, sides.length) || sides.length > 8 ? common : [];
    const duel = (c: Contrast) => ({ kills: c.k, deaths: c.n - c.k, killsElsewhere: c.k0, deathsElsewhere: c.n0 - c.k0 });
    const byV = groupBy(known, (e) => w.id[e]);
    each(ask(known, (e) => f.kind[e] === KILL), new Map(top.map((v) => [v, byV.get(v)!])), 'both', (v, c) => ({
      kind: 'vehicle', variant: c.shrunk < 1 ? 'weak' : undefined, key: w.labels[v],
      params: { vehicle: w.labels[v], kills: c.k, deaths: c.n - c.k, ...shares(c) },
      evidence: duel(c), place: null,
      filters: [event('kill', 'death'), only(w, v)],
      claims: [
        { what: 'rows', event: ['kill'], value: c.k, column: w.column, label: w.labels[v] },
        { what: 'rows', event: ['death'], value: c.n - c.k, column: w.column, label: w.labels[v] },
      ],
    }), 'vehicle');
    for (const v of top) {
      const own = byV.get(v)!;
      const at = groupBy(own, (e) => cell[e]);
      each(ask(own, (e) => f.kind[e] === KILL), at, 'both', (ci, c) => ({
        kind: 'vehiclePlace', variant: c.shrunk < 1 ? 'weak' : undefined, key: `${w.labels[v]}@${ci}`, cell: ci,
        params: { vehicle: w.labels[v], kills: c.k, deaths: c.n - c.k, ...shares(c) },
        evidence: duel(c), place: place(at.get(ci)!), cells: mids(ci),
        filters: [event('kill', 'death'), only(w, v)],
        claims: [
          { what: 'rows', event: ['kill'], value: c.k, column: w.column, label: w.labels[v], cells: mids(ci) },
          { what: 'rows', event: ['death'], value: c.n - c.k, column: w.column, label: w.labels[v], cells: mids(ci) },
        ],
      }), `vehicle:${v}`);
    }
  }

  // ---- Times: over several matches only (one match's turn is the story's to tell).
  const lengths = [...active].map((m) => f.length[m]).sort((a, b) => a - b);
  const typical = lengths[Math.floor((lengths.length - 1) * 0.9)] ?? 0;
  if (active.size >= MIN_UNITS && typical > 0) {
    const W = binFor(typical);
    const bin = (e: number) => (f.clock[e] >= 0 ? Math.floor(f.clock[e] / W) : -1);
    const time = (b: number) => ({ from: b * W, to: (b + 1) * W, ...(f.rounds ? { round: true } : {}) });
    const variant = f.rounds ? 'round' : undefined;
    const clocks = (b: number) => ({ fromClock: b * W, toClock: (b + 1) * W });
    if (sides.length === 2) {
      const [a, b] = sides;
      const two = kills.filter((e) => f.team[e] === a || f.team[e] === b);
      const at = groupBy(two, bin);
      each(ask(two, (e) => f.team[e] === a), at, 'both', (p, c) => {
        // Said of the side that does better then.
        const up = c.shrunk >= 1;
        const t = up ? a : b;
        const k = up ? c.k : c.n - c.k;
        const k0 = up ? c.k0 : c.n0 - c.k0;
        return {
          kind: 'sideTime', variant, key: `${f.teams[t]}@${p}`,
          params: { team: f.teams[t], hits: k, total: c.n, herePct: r3(k / c.n), elsePct: r3(k0 / c.n0), ...clocks(p) },
          evidence: { kills: k, killsThen: c.n, killsElsewhere: k0, allElsewhere: c.n0 },
          place: null, time: time(p), team: f.teams[t], flip: !up,
          filters: [event('kill'), { by: 'team', values: [f.teams[t]] }],
          claims: [{ what: 'rows', event: ['kill'], value: k, team: t, clock: [p * W, (p + 1) * W] }],
        };
      }, 'sideTime');
    }
    const timed = deaths.filter((e) => bin(e) >= 0 && cell[e] >= 0);
    const byBin = groupBy(timed, bin);
    const byCell = groupBy(timed, (e) => cell[e]);
    for (const [p, list] of byBin) {
      if (list.length < 2 * MIN_GROUP) continue;
      each(ask(timed, (e) => bin(e) === p), byCell, 'more', (ci, c) => ({
        kind: 'placeTime', variant, key: `${p}@${ci}`, cell: ci,
        params: { hits: c.k, total: c.n, ...shares(c), ...clocks(p) },
        evidence: { deaths: c.k, deathsHere: c.n, deathsThen: c.k + c.k0, mapDeaths: c.n + c.n0 },
        place: place(byCell.get(ci)!.filter((e) => bin(e) === p)), cells: mids(ci), time: time(p),
        filters: [event('death')],
        claims: [{ what: 'rows', event: ['death'], value: c.k, cells: mids(ci), clock: [p * W, (p + 1) * W] }],
      }), 'placeTime');
    }
    // A round ends when its deaths have been died: how they crowd in time says nothing.
    const pace = f.rounds ? { found: [], tests: 0 } : paces(f, deaths.filter((e) => bin(e) >= 0), bin, W, [...active]);
    tests += pace.tests;
    for (const { p, c } of pace.found)
      drafts.push({
        c, group: 'pace', cell: -1, kind: 'pace', key: String(p),
        params: { hits: c.k, total: c.n, sharePct: r3(c.k / c.n), timePct: r3(c.k0 / c.n0), ...clocks(p) },
        evidence: { deaths: c.k, allDeaths: c.n },
        place: null, time: time(p), filters: [event('death')],
        claims: [{ what: 'rows', event: ['death'], value: c.k, clock: [p * W, (p + 1) * W] }],
      });
  }
  return { insights: finish(drafts, g, byMatch, active.size), tests };
}

/**
 * A stretch's share of a match's deaths against its share of the match's
 * time, match by match: a one-sample t over the matches of deaths beyond what
 * the time explains.
 */
function paces(f: FightTable, deaths: number[], bin: (e: number) => number, W: number, active: number[]): { found: { p: number; c: Contrast }[]; tests: number } {
  const per = new Map<number, Map<number, number>>();
  const all = new Map<number, number>();
  for (const e of deaths) {
    const m = f.match[e];
    const b = bin(e);
    all.set(m, (all.get(m) ?? 0) + 1);
    const l = per.get(b) ?? per.set(b, new Map()).get(b)!;
    l.set(m, (l.get(m) ?? 0) + 1);
  }
  const N = deaths.length;
  const found: { p: number; c: Contrast }[] = [];
  let tests = 0;
  for (const [b, counts] of per) {
    let k = 0;
    let expected = 0;
    let V = 0;
    let U = 0;
    let V0 = 0;
    let holding = 0;
    let top = 0;
    let G = 0;
    for (const m of active) {
      const n = all.get(m) ?? 0;
      const tau = f.length[m] > 0 ? Math.max(0, Math.min(W, f.length[m] - b * W)) / f.length[m] : 0;
      if (!n || !(tau > 0)) continue;
      const h = counts.get(m) ?? 0;
      const s = h - n * tau;
      G++;
      k += h;
      expected += n * tau;
      U += s;
      V += s * s;
      V0 += n * tau * (1 - tau);
      if (s > 0) holding++;
      top = Math.max(top, h);
    }
    if (expected < MIN_HITS / 2) continue;
    tests++;
    if (k < MIN_GROUP || U <= 0) continue;
    const v = Math.max(G > 1 ? (V * G) / (G - 1) : V, V0);
    // The expected share as a rest of a million, so the usual test reads it as known.
    const share = expected / N;
    const deff = V0 > 0 ? Math.max(1, v / V0) : 1;
    const exact = shareTest(k, N, share * 1e6, 1e6);
    const eff = shareTest(k / deff, N / deff, share * 1e6, 1e6);
    const c: Contrast = { k, n: N, k0: share * 1e6, n0: 1e6, p: Math.max(exact.p, tTwoSided((U * U) / v, G - 1)), units: G, holding, topShare: top / k, shrunk: eff.shrunk, raw: exact.raw, lo: eff.lo, hi: eff.hi };
    if (sayable(c)) found.push({ p: b, c });
  }
  return { found, tests };
}

interface Draft {
  kind: string;
  variant?: string;
  key: string;
  c: Contrast;
  /** Findings of one group next to each other are one: the strongest says it. */
  group: string;
  cell: number;
  params: Record<string, number | string>;
  evidence: Record<string, number | string>;
  place: InsightPlace | null;
  cells?: number[];
  time?: Insight['time'];
  filters: InsightFilter[];
  claims: InsightClaim[];
  team?: string;
  atSpawn?: boolean;
  /** The effect is told the other way round. */
  flip?: boolean;
}

function finish(drafts: Draft[], g: Grid, byMatch: boolean, matches: number): Insight[] {
  const strongest = [...drafts].filter((d) => !d.atSpawn).sort((a, b) => a.c.p - b.c.p || b.c.n - a.c.n);
  const kept: Draft[] = [];
  for (const d of strongest) {
    const near = d.cell >= 0 && kept.some((o) => o.group === d.group && o.cell >= 0 && Math.abs((o.cell % g.cx) - (d.cell % g.cx)) <= 1 && Math.abs(Math.floor(o.cell / g.cx) - Math.floor(d.cell / g.cx)) <= 1);
    if (!near) kept.push(d);
  }
  return kept.map((d) => {
    const c = d.c;
    const inv = (v: number) => (v > 0 ? 1 / v : Infinity);
    const [value, raw, lo, hi] = d.flip ? [inv(c.shrunk), inv(c.raw), inv(c.hi), inv(c.lo)] : [c.shrunk, c.raw, c.lo, c.hi];
    const ins: Insight = {
      id: `contrast:${d.kind}:${d.key}`,
      detector: 'contrast',
      kind: `contrast.${d.kind}`,
      ...(d.variant ? { variant: d.variant } : {}),
      sentence: { key: `insights.say.contrast.${d.kind}`, params: { ratio: r3(value >= 1 ? value : 1 / value), ...d.params } },
      strength: Math.round(strengthOf(value, c.p) * 1e4) / 1e4,
      effect: { measure: 'shareRatio', value: Math.round(value * 1e4) / 1e4, raw: fin(raw), lo: fin(lo), hi: fin(hi) },
      confidence: { p: c.p, q: c.p, level: confidenceLevel(c.p), tests: 1, method: `exact binomial and a score test clustered by ${byMatch ? 'match' : 'player'} within matches, the worse of the two; BH over everything looked at` },
      evidence: { ...d.evidence, events: c.n, [byMatch ? 'matchesWithIt' : 'playersWithIt']: c.units },
      place: d.place,
      time: d.time ?? null,
      filters: d.filters,
      subject: d.team ? { team: d.team } : {},
      claims: d.claims,
    };
    if (d.cells) ins.cells = d.cells;
    if (byMatch) ins.spread = { matches, active: c.units, holding: c.holding, topShare: r3(c.topShare) };
    return ins;
  });
}
