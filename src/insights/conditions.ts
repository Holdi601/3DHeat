/**
 * What the winners of the fights had that the losers had not, what shots hit
 * from how far, what a skill, a gadget or an item brought, and when objectives
 * fall: questions that need no game's name, only the kind of data.
 *
 *   conditions.height     the higher of the two won (or the lower)
 *   conditions.speed      the faster of the two won (or the slower)
 *   conditions.ahead      the one further ahead in a column of the data's own
 *                         (level, souls, worth of the kit) won
 *   conditions.mates      the one with a teammate closer than the fight is wide won
 *   conditions.range      shots of a weapon from nearer than usual hit more
 *   conditions.weapon     one weapon hits more (or less) often than the others
 *   conditions.use        after one thing used, knock-outs follow more often than after others
 *   conditions.objective  objectives fall right after a won fight
 *   conditions.site       a side wins more of the rounds played at one site
 *   conditions.pick       the side with one hero, agent or operator wins more of its rounds
 *
 * A fight here is a kill whose killer and victim both have rows: each one's
 * last row before it says how high, how fast and how far ahead they were. The
 * null hypothesis is a coin: neither had an edge. As in `contrast.ts`, one
 * player's kills or one match's are not independent: the worse of the exact
 * test over the events and a t over the independent units counts, and every
 * question asked counts for the false discovery rate.
 *
 * Runs on the main thread in the frames' slices: it needs the columns themselves.
 */

import { CANON } from '../data/canonical';
import { deadAt, type Deaths } from '../data/deaths';
import { matchOfRow } from '../data/matchRows';
import { cell, rowReader } from '../data/packed';
import type { AttributeColumn, Dataset } from '../state/types';
import { MATCH_UNITS, MIN_UNITS, Question } from './contrast';
import { betaInc, bhAdjust, binomTwoSided, confidenceLevel, strengthOf, wilson } from './stats';
import type { DetectorRun, Insight, InsightClaim, InsightFilter } from './types';

/** A kill with both sides' tracks, in its match (an index into `ConditionsInput.starts`). */
export interface Duel {
  t: number;
  match: number;
  killer: number;
  victim: number;
  /** The killer as a person over all of their lives. */
  who: number;
  killerTeam: number;
  victimTeam: number;
}

export interface ConditionsInput {
  ds: Dataset;
  /** World units in a metre. */
  upm: number;
  duels: Duel[];
  /** Per row its match, as the duels number them; -1 none. */
  matchOf: (row: number) => number;
  /** Per match, its start and end, dataset seconds. */
  spans: [number, number][];
  /** Rows covered; null for all. */
  shown: Uint8Array | null;
  deaths: Deaths | null;
  fdr: number;
}

/** Fights that must differ in it before a question is asked. */
export const MIN_DUELS = 20;
/** Share of them from which an edge is worth saying. */
const EDGE = 0.6;
const TOP_UNIT = 0.5;
/** A row this long before a kill still says where someone was, seconds. */
const FRESH = 6;
/** Seconds between the two rows a speed is worked out from, at least. */
const APART = 1;
/** Height that counts: this share of the usual fight's width, never under `LEAST_HEIGHT` metres. */
const HEIGHT_SHARE = 0.02;
const LEAST_HEIGHT = 1.5;
/** A teammate this near counts at least, metres. */
const LEAST_NEAR = 10;
/** Columns that say how far ahead someone is. */
const AHEAD = [/^(hero.?)?level$/i, /^(souls|net.?worth|total.?gold|xp|experience|equip(ment)?.?value|equip|loadout.?value)$/i];
const DISTANCE = /^(launch|shot|hit|fire)?.?(distance|range|dist)(.?m)?$/i;
/** Events in which someone uses something of theirs, and the columns that name it. */
export const USE = /^(ability|ability_?use|abilityused|skill|cast|item|item_?use|gadget_?deploy|utility|throw|thrown|deploy)$/i;
export const USED = [/^(item|ability|gadget.?type|gadget|utility)$/i, /^(text|detail|weapon|name)$/i];
/** Something big taken: a tower, a point, a planted bomb. */
export const OBJECTIVE =
  /^(capture|captured|plant|planted|(tower|roshan|objective|mid.?boss|boss|dragon|baron|barracks|inhibitor|turret|building|tormentor|walker|guardian)_?(kill|killed|taken|captured|destroyed))$/i;
/** Seconds after something used in which a knock-out is put down to it. */
export const USE_SECS = 8;
/** Only what is used this many seconds or less before anybody is knocked out is compared. */
const USE_NEAR = 30;
/** Seconds before an objective falls that count as the fight for it. */
export const OBJECTIVE_SECS = 45;
const STEP = 1 << 15;
const MIN_USES = 25;
const MIN_SHOTS = 30;
const MIN_OBJECTIVES = 8;

/** To three places; a share that is nearly none or nearly all is never rounded to it, since a sentence says "none" and "every". */
const r3 = (v: number) => {
  const r = Math.round(v * 1000) / 1000;
  return !Number.isFinite(v) || r === 0 || r === 1 ? v : r;
};
const r4 = (v: number) => (Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : null);
const median = (v: number[]) => {
  if (!v.length) return NaN;
  const s = [...v].sort((a, b) => a - b);
  return s[(s.length - 1) >> 1];
};

export interface Share {
  k: number;
  n: number;
  expected: number;
  p: number;
  units: number;
  topShare: number;
}

/** `hit` of each event against what chance would give it (`expected` per event), whole units together. */
export function shareAgainst(hit: ArrayLike<number>, expected: ArrayLike<number>, unit: ArrayLike<number>): Share {
  const n = hit.length;
  const per = new Map<number, [number, number, number]>();
  let k = 0;
  let e = 0;
  let v0 = 0;
  for (let i = 0; i < n; i++) {
    k += hit[i];
    e += expected[i];
    v0 += expected[i] * (1 - expected[i]);
    const u = per.get(unit[i]) ?? per.set(unit[i], [0, 0, 0]).get(unit[i])!;
    u[0] += hit[i] - expected[i];
    u[1] += hit[i];
    u[2]++;
  }
  const up = k >= e;
  let v = 0;
  let top = 0;
  for (const [s, h, m] of per.values()) {
    v += s * s;
    top = Math.max(top, up ? h : m - h);
  }
  const G = per.size;
  const V = Math.max(G > 1 ? (v * G) / (G - 1) : v, v0);
  const t2 = V > 0 ? ((k - e) * (k - e)) / V : 0;
  const cluster = G > 1 ? betaInc((G - 1) / 2, 0.5, (G - 1) / (G - 1 + t2)) : 1;
  return { k, n, expected: e, p: n ? Math.max(binomTwoSided(k, n, Math.min(1 - 1e-9, Math.max(1e-9, e / n))), cluster) : 1, units: G, topShare: top / Math.max(1, up ? k : n - k) };
}

interface Draft {
  kind: string;
  key: string;
  variant?: string;
  share: Share;
  params: Record<string, number | string>;
  evidence: Record<string, number | string>;
  filters: InsightFilter[];
  claims: InsightClaim[];
  /** Said as a comparison of two groups: the effect is theirs. */
  ratio?: number;
  /** Whether it is worth saying, beyond its p. */
  worth: boolean;
}

const AIR = new Set(['fighter', 'attack', 'bomber', 'otherAir', 'helicopter']);
const SEA = new Set(['ship', 'submarine']);

/** Each fight's two sides as they were just before it. */
export interface DuelStates {
  /** Metres the killer was above the victim; NaN unknown. */
  height: Float64Array;
  /** Metres a second, killer and victim; NaN unknown. */
  speed: [Float64Array, Float64Array];
  /** Not a plane against a ship or a gun on the ground: there one is always higher and faster, whoever wins. */
  alike: Uint8Array;
  /** Per `ahead` column, killer and victim. */
  ahead: { column: AttributeColumn; of: [Float64Array, Float64Array] }[];
  /** Metres between the two. */
  apart: Float64Array;
  /** Teammates closer than `near` metres, killer and victim. */
  mates: [Uint16Array, Uint16Array];
  near: number;
}

/** The columns that say how far ahead someone is, one of each sort. */
export function aheadColumns(ds: Dataset): AttributeColumn[] {
  return AHEAD.map((re) => ds.attrs.find((a) => !a.categories && re.test(a.name.trim()))).filter((a): a is AttributeColumn => !!a);
}

/** One pass over the rows: for each fight, both sides' last row before it, and an earlier one for the speed; then who was near. */
export function* duelStates(inp: ConditionsInput): Generator<void, DuelStates, void> {
  const { ds, duels, upm } = inp;
  const n = duels.length;
  const time = ds.time!;
  const pid = ds.personId!;
  // The fights of each match in time order, and the seconds of it that any fight looks back on.
  const byMatch = new Map<number, number[]>();
  duels.forEach((d, i) => (byMatch.get(d.match) ?? byMatch.set(d.match, []).get(d.match)!).push(i));
  const times = new Map<number, Float64Array>();
  for (const [m, l] of byMatch) {
    l.sort((a, b) => duels[a].t - duels[b].t);
    times.set(
      m,
      Float64Array.from(l, (i) => duels[i].t),
    );
  }
  const late = [new Int32Array(n).fill(-1), new Int32Array(n).fill(-1)];
  const early = [new Int32Array(n).fill(-1), new Int32Array(n).fill(-1)];
  const others: Map<number, number>[] = Array.from({ length: n }, () => new Map());
  const ahead = aheadColumns(ds);
  const lateOf = ahead.map(() => [new Int32Array(n).fill(-1), new Int32Array(n).fill(-1)]);
  const read = ahead.map((a) => rowReader(a));
  // Where the data has rows of plain walking, only those: a kill's own row may be of a moment later, and a killer would always look the faster.
  const ev = ds.attrs.find((a) => a.name === CANON.event && a.categories);
  const still = ev ? ev.categories!.indexOf('position') : -1;
  const kindOf = ev && still >= 0 ? rowReader(ev) : null;
  const placed = (r: number) => (!kindOf || kindOf(r) === still) && !(ds.px[r] === 0 && ds.py[r] === 0 && ds.pz[r] === 0) && ds.px[r] === ds.px[r];
  const later = (at: Int32Array, i: number, r: number) => {
    if (at[i] < 0 || time[r] >= time[at[i]]) at[i] = r;
  };
  /** Every row of the seconds before a fight, with that fight and whether it is one of the killer (0), the victim (1) or anybody else (-1). */
  function* rowsBefore(see: (r: number, i: number, side: number, back: number) => void): Generator<void, void, void> {
    let m = -1;
    let ts: Float64Array | undefined;
    let list: number[] = [];
    for (let r = 0; r < ds.count; r++) {
      if (r && r % STEP === 0) yield;
      const at = inp.matchOf(r);
      if (at !== m) {
        m = at;
        ts = times.get(m);
        list = byMatch.get(m) ?? [];
      }
      if (!ts) continue;
      const t = time[r];
      // The first fight at or after this row.
      let lo = 0;
      let hi = ts.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (ts[mid] < t) lo = mid + 1;
        else hi = mid;
      }
      for (let j = lo; j < ts.length && ts[j] <= t + FRESH + APART; j++) {
        const d = duels[list[j]];
        see(r, list[j], pid[r] === d.killer ? 0 : pid[r] === d.victim ? 1 : -1, ts[j] - t);
      }
    }
  }
  yield* rowsBefore((r, i, side, back) => {
    if (back > FRESH) return;
    if (side >= 0) {
      if (placed(r)) later(late[side], i, r);
      read.forEach((f, c) => {
        const v = f(r);
        if (v === v) later(lateOf[c][side], i, r);
      });
    } else if (ds.teamId && placed(r)) {
      const h = others[i].get(pid[r]);
      if (h === undefined || time[r] >= time[h]) others[i].set(pid[r], r);
    }
  });
  // Where they were a moment before that last row: their speed.
  yield* rowsBefore((r, i, side) => {
    if (side >= 0 && late[side][i] >= 0 && time[late[side][i]] - time[r] >= APART * 0.95 && placed(r)) later(early[side], i, r);
  });
  const apart = new Float64Array(n).fill(NaN);
  const height = new Float64Array(n).fill(NaN);
  const speed: [Float64Array, Float64Array] = [new Float64Array(n).fill(NaN), new Float64Array(n).fill(NaN)];
  const dist = (a: number, b: number) => Math.hypot(ds.px[a] - ds.px[b], ds.py[a] - ds.py[b], ds.pz[a] - ds.pz[b]) / upm;
  for (let i = 0; i < n; i++) {
    const [a, b] = [late[0][i], late[1][i]];
    if (a >= 0 && b >= 0) {
      apart[i] = dist(a, b);
      height[i] = (ds.py[a] - ds.py[b]) / upm;
    }
    for (const s of [0, 1]) {
      const [x, y] = [late[s][i], early[s][i]];
      if (x >= 0 && y >= 0) speed[s][i] = dist(x, y) / (time[x] - time[y]);
    }
  }
  yield;
  const near = Math.max(LEAST_NEAR, median([...apart].filter((v) => v === v)) || 0);
  const mates: [Uint16Array, Uint16Array] = [new Uint16Array(n), new Uint16Array(n)];
  if (ds.teamId)
    for (let i = 0; i < n; i++) {
      if (i % 64 === 0) yield;
      const [a, b] = [late[0][i], late[1][i]];
      if (a < 0 || b < 0) continue;
      for (const [p, r] of others[i]) {
        if (inp.deaths && deadAt(inp.deaths, p, duels[i].t, matchOfRow(ds, r))) continue;
        if (ds.teamId[r] === duels[i].killerTeam && dist(a, r) <= near) mates[0][i]++;
        else if (ds.teamId[r] === duels[i].victimTeam && dist(b, r) <= near) mates[1][i]++;
      }
    }
  const cls = ds.attrs.find((a) => a.name === CANON.vehicleClass && a.categories);
  const realm = (r: number) => {
    const c = cls && r >= 0 ? cls.categories![cell(cls, r)] : undefined;
    return !c || c === 'other' ? '' : AIR.has(c) ? 'air' : SEA.has(c) ? 'sea' : 'ground';
  };
  const alike = Uint8Array.from(late[0], (r, i) => {
    const [a, b] = [realm(r), realm(late[1][i])];
    return !a || !b || a === b ? 1 : 0;
  });
  return {
    height,
    speed,
    apart,
    mates,
    near,
    alike,
    ahead: ahead.map((column, c) => ({ column, of: [0, 1].map((s) => Float64Array.from(lateOf[c][s], (r) => (r >= 0 ? read[c](r) : NaN))) as [Float64Array, Float64Array] })),
  };
}

/** A round figure to say: two figures, never under the value. */
const roundUp = (v: number) => {
  if (!(v > 0)) return 0;
  const k = Math.pow(10, Math.floor(Math.log10(v)) - 1);
  return Math.ceil(v / k - 1e-9) * k;
};

export function* conditionSteps(inp: ConditionsInput): Generator<void, { insights: Insight[]; run: DetectorRun; asked: { kind: string; key: string; share: Share }[] }, void> {
  const { ds } = inp;
  const t0 = performance.now();
  const drafts: Draft[] = [];
  let tests = 0;
  const duels = inp.duels;
  const done = (insights: Insight[], skipped?: string) => ({
    insights,
    /** Every question put, whatever came of it. */
    asked: drafts.map(({ kind, key, share }) => ({ kind, key, share })),
    run: { id: 'conditions' as const, ran: !skipped, ...(skipped ? { skipped } : {}), tests, found: insights.length, ms: Math.round(performance.now() - t0) },
  });
  if (!ds.time || !ds.personId) return done([], 'insights.skip.noTracks');
  const ev = ds.attrs.find((a) => a.name === CANON.event && a.categories);
  const event = (...values: string[]): InsightFilter => ({ by: 'category', column: CANON.event, values });
  const byMatch = new Set(duels.map((d) => d.match)).size >= MATCH_UNITS;

  if (duels.length >= MIN_DUELS) {
    const st = yield* duelStates(inp);
    /** Asks who won: `diff` over the fights in which it is at least `least` either way. */
    const ask = (kind: string, diff: (i: number) => number, least: number, column: string | undefined, extra: Record<string, number | string>) => {
      const idx: number[] = [];
      for (let i = 0; i < duels.length; i++) if (st.alike[i] && Math.abs(diff(i)) >= least) idx.push(i);
      if (idx.length < MIN_DUELS) return;
      tests++;
      const share = shareAgainst(
        idx.map((i) => (diff(i) > 0 ? 1 : 0)),
        idx.map(() => 0.5),
        idx.map((i) => (byMatch ? duels[i].match : duels[i].who)),
      );
      const up = share.k * 2 >= share.n;
      const hits = up ? share.k : share.n - share.k;
      drafts.push({
        kind,
        key: column ?? '',
        variant: up ? undefined : 'less',
        share,
        params: { hits, total: share.n, herePct: r3(hits / share.n), ...extra },
        evidence: { won: hits, fights: share.n, allFights: duels.length },
        filters: [event('kill', 'death')],
        claims: [
          {
            what: 'duels',
            edge: kind,
            value: hits,
            of: share.n,
            least,
            less: !up,
            ...(column ? { column } : {}),
            near: st.near,
            pairs: idx.map((i) => [duels[i].killer, duels[i].victim, duels[i].t, duels[i].match]),
          },
        ],
        worth: hits / share.n >= EDGE,
      });
    };
    const wide = median([...st.apart].filter((v) => v === v));
    const high = roundUp(Math.max(LEAST_HEIGHT, HEIGHT_SHARE * (wide || 0)));
    ask('height', (i) => st.height[i], high, undefined, { leastMetres: high });
    const speeds = [...st.speed[0], ...st.speed[1]].filter((v) => v > 0.3);
    const fast = roundUp(Math.max(0.5, 0.25 * (median(speeds) || 0)));
    ask('speed', (i) => st.speed[0][i] - st.speed[1][i], fast, undefined, { leastSpeed: fast });
    for (const a of st.ahead) {
      // A tenth of what they usually have, at least one.
      const usual = median([...a.of[0], ...a.of[1]].filter((v) => v > 0));
      const least = Math.max(1, roundUp(0.1 * (usual || 0)));
      ask('ahead', (i) => a.of[0][i] - a.of[1][i], least, a.column.name, { column: a.column.name, least });
    }
    // Only fights in which one of the two had somebody near and the other had nobody.
    ask('mates', (i) => (st.mates[0][i] > 0 !== st.mates[1][i] > 0 ? (st.mates[0][i] > 0 ? 1 : -1) : 0), 1, undefined, { nearMetres: roundUp(st.near) });
    yield;
  }

  // ---- What the rows themselves say was hit, missed, used, taken.
  if (ev) {
    const raw = ds.attrs.find((a) => /^event$/i.test(a.name.trim()) && a.categories) ?? ev;
    const kindOf = rowReader(ev);
    const rawOf = rowReader(raw);
    const canon = (l: string) => ev.categories!.indexOf(l);
    const [hitK, missK] = [canon('hit'), canon('miss')];
    const isUse = Uint8Array.from(raw.categories!, (c) => (USE.test(c.trim()) ? 1 : 0));
    const isObjective = Uint8Array.from(raw.categories!, (c) => (OBJECTIVE.test(c.trim()) ? 1 : 0));
    const isCapture = canon('capture');
    const range = ds.attrs.find((a) => !a.categories && DISTANCE.test(a.name.trim()));
    const shots: number[] = [];
    const uses: number[] = [];
    const taken: number[] = [];
    const aimed: number[] = [];
    const wantAimed = missK >= 0 && hitK >= 0;
    const wantShots = !!range && wantAimed;
    if (wantAimed || isUse.some(Boolean) || isObjective.some(Boolean) || isCapture >= 0)
      for (let r = 0; r < ds.count; r++) {
        if (r && r % STEP === 0) yield;
        if (inp.shown && !inp.shown[r]) continue;
        const k = kindOf(r);
        const q = rawOf(r);
        if (wantAimed && (k === hitK || k === missK)) {
          aimed.push(r);
          if (wantShots && cell(range!, r) > 0) shots.push(r);
        }
        if (isUse[q]) uses.push(r);
        if (isObjective[q] || k === isCapture) taken.push(r);
      }
    const who = (r: number) => ds.personId![r];
    const unitOf = (m: Set<number>) => (m.size >= MATCH_UNITS ? (r: number) => inp.matchOf(r) : who);
    const matchesIn = (rows: number[]) => new Set(rows.map(inp.matchOf));
    const nM = Math.max(1, inp.spans.length);

    // ---- Range: do shots from nearer than the usual distance hit more?
    if (wantShots && shots.length >= MIN_SHOTS) {
      const named = weaponColumn(ds, shots);
      const groups = new Map<string, number[]>();
      if (named)
        for (const r of shots) {
          const l = named.categories![cell(named, r)]?.trim();
          if (l) (groups.get(l) ?? groups.set(l, []).get(l)!).push(r);
        }
      else groups.set('', shots);
      for (const [weapon, rows] of [...groups]
        .filter(([, l]) => l.length >= MIN_SHOTS)
        .sort((a, b) => b[1].length - a[1].length)
        .slice(0, 12)) {
        yield;
        // Told of the hits alone, the distance says nothing of what missed.
        if (!rows.some((r) => kindOf(r) === missK)) continue;
        const cut = roundUp(median(rows.map((r) => cell(range!, r))));
        const nearRows = rows.filter((r) => cell(range!, r) <= cut);
        const farRows = rows.filter((r) => cell(range!, r) > cut);
        tests++;
        if (nearRows.length < 12 || farRows.length < 12) continue;
        const ms = matchesIn(rows);
        const c = new Question(rows, (r) => kindOf(r) === hitK, inp.matchOf, unitOf(ms), nM, ms.size >= MATCH_UNITS).ask(nearRows);
        if (!c) continue;
        const [near, far] = [c.k / c.n, c.k0 / c.n0];
        const nearer = near >= far;
        drafts.push({
          kind: 'range',
          key: weapon,
          variant: [nearer ? '' : 'far', weapon ? '' : 'any'].filter(Boolean).join('') || undefined,
          share: { k: c.k, n: c.n, expected: c.n * far, p: c.p, units: c.units, topShare: 0 },
          ratio: c.shrunk,
          params: { ...(weapon ? { weapon } : {}), cutMetres: cut, hits: nearer ? c.k : c.k0, total: nearer ? c.n : c.n0, herePct: r3(nearer ? near : far), elsePct: r3(nearer ? far : near) },
          evidence: { hitsNear: c.k, shotsNear: c.n, hitsFar: c.k0, shotsFar: c.n0 },
          filters: [event('hit', 'miss'), ...(weapon ? [{ by: 'category' as const, column: named!.name, values: [weapon] }] : [])],
          claims: [{ what: 'shots', near: [c.k, c.n], far: [c.k0, c.n0], cut, distance: range!.name, ...(weapon ? { column: named!.name, label: weapon } : {}) }],
          worth: Math.max(near, far) >= 1.4 * Math.min(near, far) && Math.abs(near - far) >= 0.08,
        });
      }
    }

    // ---- Weapons: does one hit more often than the others?
    const arm = aimed.length >= 2 * MIN_SHOTS ? weaponColumn(ds, aimed) : null;
    if (arm && namesOn(arm, aimed) >= 2) {
      const label = (r: number) => arm.categories![cell(arm, r)]?.trim() ?? '';
      const told = armsIn(arm, aimed.filter((r) => kindOf(r) === missK));
      const rows = aimed.filter((r) => told.has(label(r)) && inp.matchOf(r) >= 0);
      const groups = new Map<string, number[]>();
      for (const r of rows) (groups.get(label(r)) ?? groups.set(label(r), []).get(label(r))!).push(r);
      const ms = matchesIn(rows);
      const q = new Question(rows, (r) => kindOf(r) === hitK, inp.matchOf, unitOf(ms), nM, ms.size >= MATCH_UNITS);
      for (const [weapon, group] of [...groups]
        .filter(([, l]) => l.length >= MIN_SHOTS && rows.length - l.length >= MIN_SHOTS)
        .sort((a, b) => b[1].length - a[1].length)
        .slice(0, 12)) {
        yield;
        tests++;
        const c = q.ask(group);
        if (!c) continue;
        const [here, else_] = [c.k / c.n, c.k0 / c.n0];
        drafts.push({
          kind: 'weapon',
          key: weapon,
          variant: here >= else_ ? undefined : 'less',
          share: { k: c.k, n: c.n, expected: c.n * else_, p: c.p, units: c.units, topShare: here >= else_ ? c.topShare : 0 },
          ratio: here >= else_ ? c.shrunk : 1 / c.shrunk,
          params: { weapon, hits: c.k, total: c.n, herePct: r3(here), elsePct: r3(else_) },
          evidence: { hits: c.k, shots: c.n, hitsOfOthers: c.k0, shotsOfOthers: c.n0 },
          filters: [event('hit', 'miss'), { by: 'category', column: arm.name, values: [weapon] }],
          claims: [{ what: 'aimed', column: arm.name, label: weapon, value: c.k, of: c.n, others: [c.k0, c.n0] }],
          worth: c.units >= MIN_UNITS && Math.max(here, else_) >= 1.4 * Math.min(here, else_) && Math.abs(here - else_) >= 0.08,
        });
      }
    }

    // ---- Things used: does a knock-out of the user's side follow more often than after the other things used?
    const fights = [...duels].sort((a, b) => a.t - b.t);
    const matchTeam = new Map<string, number[]>();
    const matchVictim = new Map<string, number[]>();
    for (const d of fights) {
      const a = `${d.match}|${d.killerTeam}`;
      const b = `${d.match}|${d.victimTeam}`;
      (matchTeam.get(a) ?? matchTeam.set(a, []).get(a)!).push(d.t);
      (matchVictim.get(b) ?? matchVictim.set(b, []).get(b)!).push(d.t);
    }
    const inSpan = (l: number[] | undefined, from: number, to: number) => {
      if (!l) return 0;
      const first = (v: number) => {
        let lo = 0;
        let hi = l.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (l[mid] < v) lo = mid + 1;
          else hi = mid;
        }
        return lo;
      };
      return first(to) - first(from);
    };
    const teamOf = (r: number) => (ds.teamId ? ds.teamId[r] : -1);
    const own = new Map<string, number[]>();
    for (const d of fights) (own.get(`${d.match}|${d.killer}`) ?? own.set(`${d.match}|${d.killer}`, []).get(`${d.match}|${d.killer}`)!).push(d.t);
    if (uses.length >= 2 * MIN_USES && fights.length >= MIN_DUELS) {
      // Named on the uses alone: a column that is filled on every row says what someone carries, not what was used.
      const still = canon('position');
      const idle: number[] = [];
      for (let r = 0, step = Math.max(1, Math.floor(ds.count / 20_000)); r < ds.count; r += step) if (kindOf(r) === still) idle.push(r);
      const carried = (a: AttributeColumn) => (ds.whole ? ds.whole.filled[a.name] > 0.05 : idle.filter((r) => a.categories![cell(a, r)]?.trim()).length > 0.05 * idle.length);
      const col = USED.map((re) => ds.attrs.find((a) => a.categories && a !== raw && re.test(a.name.trim()) && namesOn(a, uses) >= 2 && !carried(a))).find(Boolean);
      if (col) {
        const label = (r: number) => cell(col, r);
        const follows = (r: number) => inSpan(own.get(`${inp.matchOf(r)}|${who(r)}`), time(ds, r), time(ds, r) + USE_SECS) > 0;
        // Of those used while a fight was near: what is used on an empty map, or before the round starts, says nothing of the fight.
        const all = new Map<number, number[]>();
        for (const d of fights) (all.get(d.match) ?? all.set(d.match, []).get(d.match)!).push(d.t);
        const good = uses.filter((r) => col.categories![label(r)]?.trim() && inSpan(all.get(inp.matchOf(r)), time(ds, r), time(ds, r) + USE_NEAR) > 0);
        const ms = matchesIn(good);
        const q = new Question(good, follows, inp.matchOf, unitOf(ms), nM, ms.size >= MATCH_UNITS);
        const by = new Map<number, number[]>();
        for (const r of good) (by.get(label(r)) ?? by.set(label(r), []).get(label(r))!).push(r);
        for (const [v, rows] of [...by]
          .filter(([, l]) => l.length >= MIN_USES)
          .sort((a, b) => b[1].length - a[1].length)
          .slice(0, 40)) {
          yield;
          tests++;
          const c = q.ask(rows, 'more');
          if (!c || c.k < 8 || c.units < MIN_UNITS || c.topShare > TOP_UNIT) continue;
          const used = col.categories![v];
          drafts.push({
            kind: 'use',
            key: used,
            share: { k: c.k, n: c.n, expected: (c.n * c.k0) / c.n0, p: c.p, units: c.units, topShare: c.topShare },
            ratio: c.shrunk,
            params: { used, hits: c.k, total: c.n, herePct: r3(c.k / c.n), elsePct: r3(c.k0 / c.n0), withinSecs: USE_SECS },
            evidence: { followed: c.k, uses: c.n, followedOthers: c.k0, otherUses: c.n0 },
            filters: [
              { by: 'category', column: raw.name, values: raw.categories!.filter((_, i) => isUse[i]) },
              { by: 'category', column: col.name, values: [used] },
            ],
            claims: [{ what: 'uses', value: c.k, of: c.n, events: raw.categories!.filter((_, i) => isUse[i]), eventColumn: raw.name, column: col.name, label: used, secs: USE_SECS, near: USE_NEAR }],
            worth: c.k / c.n >= 1.4 * (c.k0 / c.n0),
          });
        }
      }
    }

    // ---- Objectives: how many fell right after the side that took them had won the fight?
    const sided = taken.filter((r) => teamOf(r) >= 0 && !!ds.teamLabels[teamOf(r)]?.trim() && inp.matchOf(r) >= 0);
    if (sided.length >= MIN_OBJECTIVES && fights.length >= MIN_DUELS) {
      tests++;
      const ahead = (m: number, tm: number, t: number) => inSpan(matchTeam.get(`${m}|${tm}`), t - OBJECTIVE_SECS, t) - inSpan(matchVictim.get(`${m}|${tm}`), t - OBJECTIVE_SECS, t) > 0;
      // How much of the match that side is ahead by a fight anyway: what chance would give.
      const usual = new Map<string, number>();
      const chance = (m: number, tm: number) => {
        const key = `${m}|${tm}`;
        let v = usual.get(key);
        if (v === undefined) {
          const [a, b] = inp.spans[m];
          const S = Math.max(1, (b - a) / 400);
          let n = 0;
          let k = 0;
          for (let t = a; t <= b; t += S) {
            n++;
            if (ahead(m, tm, t)) k++;
          }
          usual.set(key, (v = Math.min(0.98, Math.max(0.02, k / n))));
        }
        return v;
      };
      const many = matchesIn(sided).size >= MIN_UNITS;
      const share = shareAgainst(
        sided.map((r) => (ahead(inp.matchOf(r), teamOf(r), time(ds, r)) ? 1 : 0)),
        sided.map((r) => chance(inp.matchOf(r), teamOf(r))),
        sided.map((r, i) => (many ? unitOf(matchesIn(sided))(r) : i)),
      );
      drafts.push({
        kind: 'objective',
        key: '',
        share,
        ratio: share.expected > 0 ? share.k / share.expected : undefined,
        params: { hits: share.k, total: share.n, herePct: r3(share.k / share.n), elsePct: r3(share.expected / share.n), beforeSecs: OBJECTIVE_SECS },
        evidence: { afterFight: share.k, objectives: share.n },
        filters: [{ by: 'category', column: raw.name, values: raw.categories!.filter((c, i) => isObjective[i] || (/^capture/i.test(c) && isCapture >= 0)) }],
        claims: [{ what: 'objectives', value: share.k, of: share.n, events: raw.categories!.filter((_, i) => isObjective[i]), eventColumn: raw.name, secs: OBJECTIVE_SECS }],
        worth: share.k >= 6 && share.k / share.n >= 1.5 * (share.expected / share.n),
      });
    }
  }
  yield* rounds(inp, (d) => {
    tests++;
    if (d) drafts.push(d);
  });
  if (!tests) return done([], 'insights.skip.fewKills');
  const q = bhAdjust(
    drafts.map((d) => d.share.p),
    tests,
  );
  const out: Insight[] = [];
  drafts.forEach((d, i) => {
    const s = d.share;
    if (!(q[i] < inp.fdr) || !d.worth) return;
    if (d.kind !== 'objective' && (s.units < MIN_UNITS || s.topShare > TOP_UNIT)) return;
    const [lo, hi] = wilson(s.k, s.n);
    const odds = (v: number) => v / Math.max(1e-9, 1 - v);
    const less = d.variant === 'less';
    // Shrunk towards even by ten fights that say nothing.
    const base = s.expected / s.n;
    const value = d.ratio ?? odds(((less ? s.n - s.k : s.k) + 5) / (s.n + 10)) / odds(0.5);
    out.push({
      id: `conditions:${d.kind}:${d.key}`,
      detector: 'conditions',
      kind: `conditions.${d.kind}`,
      ...(d.variant ? { variant: d.variant } : {}),
      sentence: { key: `analysis.ins.conditions.${d.kind}${d.variant ? `.${d.variant}` : ''}.what`, params: d.params },
      strength: Math.round(strengthOf(value, q[i]) * 1e4) / 1e4,
      usefulness: Math.round(strengthOf(value, q[i]) * 1e4) / 1e4,
      effect: { measure: 'shareRatio', value: Math.round(value * 1e4) / 1e4, raw: r4(odds(s.k / s.n) / odds(base)), lo: r4(odds(lo) / odds(base)), hi: r4(odds(hi) / odds(base)) },
      confidence: { p: s.p, q: q[i], level: confidenceLevel(q[i]), tests, method: 'binomial against chance, and over whole matches or players' },
      evidence: { ...d.evidence, events: s.n },
      place: null,
      time: null,
      filters: d.filters,
      subject: {},
      claims: d.claims,
    });
  });
  out.sort((a, b) => b.strength - a.strength);
  return done(out);
}

const time = (ds: Dataset, r: number) => ds.time![r];

/** How many names a column has on these rows. */
function namesOn(a: AttributeColumn, rows: number[]): number {
  const seen = new Set<number>();
  for (const r of rows) {
    const c = cell(a, r);
    if (a.categories![c]?.trim()) seen.add(c);
  }
  return seen.size;
}

const WEAPON = /^(weapon.?(type|name)?|ammo.?name|gun|projectile|name|type)$/i;
/** The column naming what was shot, on the shots' own rows. */
export function weaponColumn(ds: Dataset, rows: number[]): AttributeColumn | null {
  const step = Math.max(1, Math.floor(rows.length / 5000));
  const some = rows.filter((_, i) => i % step === 0);
  const told = (a: AttributeColumn) => some.filter((r) => a.categories![cell(a, r)]?.trim()).length;
  // The one that says it of most of them; of two that do, the weapon's own name before its type.
  const rank = (a: AttributeColumn) => {
    const n = a.name.trim();
    return /^weapon.?name$/i.test(n) ? 0 : /^weapon$/i.test(n) ? 1 : /^weapon.?type$/i.test(n) ? 2 : 3;
  };
  const have = ds.attrs
    .filter((a) => a.categories && WEAPON.test(a.name.trim()))
    .map((a) => ({ a, n: told(a) }))
    .filter((x) => x.n > 0);
  const most = Math.max(0, ...have.map((x) => x.n));
  return have.filter((x) => x.n >= 0.9 * most).sort((x, y) => rank(x.a) - rank(y.a))[0]?.a ?? null;
}

/**
 * The weapons named on these rows. Of the misses: those whose misses the data writes at all. A flight
 * recording tells a missile's end either way, but a gun's shells only where they hit, and of hits alone
 * nobody knows out of how many.
 */
export function armsIn(arm: AttributeColumn, rows: Iterable<number>): Set<string> {
  const out = new Set<string>();
  for (const r of rows) {
    const l = arm.categories![cell(arm, r)]?.trim();
    if (l) out.add(l);
  }
  return out;
}

const ROUND = /^round(.?(number|no|index))?$/i;
export const SITE = /^(bomb.?site|site|plant.?site)$/i;
export const PICK = /^(hero|champion|agent|operator|legend)$/i;
const MIN_ROUNDS = 12;

/** A round (or a match without rounds): who won it, where it was played, who played what. */
export interface Round {
  match: number;
  won: Map<number, [number, number]>;
  site: Map<number, number>;
  picks: Map<number, [team: number, hero: number]>;
}

/** The rounds in the rows, by match and the round's number. */
export function* roundsOf(ds: Dataset, matchOf: (r: number) => number, won: AttributeColumn, site: AttributeColumn | null, pick: AttributeColumn | null): Generator<void, Round[], void> {
  const round = ds.attrs.find((a) => ROUND.test(a.name.trim()));
  const of = new Map<string, Round>();
  const wonOf = rowReader(won);
  const [roundOf, siteOf, pickOf] = [round, site, pick].map((a) => (a ? rowReader(a) : null));
  let lastKey = '';
  let last: Round | null = null;
  for (let r = 0; r < ds.count; r++) {
    if (r && r % STEP === 0) yield;
    const w = wonOf(r);
    const tm = ds.teamId![r];
    const m = matchOf(r);
    if (!(w === 0 || w === 1) || m < 0) continue;
    const key = `${m}|${roundOf ? roundOf(r) : ''}`;
    if (key !== lastKey) {
      last = of.get(key) ?? null;
      if (!last) of.set(key, (last = { match: m, won: new Map(), site: new Map(), picks: new Map() }));
      lastKey = key;
    }
    const g = last!;
    const s = g.won.get(tm) ?? g.won.set(tm, [0, 0]).get(tm)!;
    const n = ds.whole ? ds.whole.weight[r] : 1;
    s[0] += w * n;
    s[1] += n;
    const place = siteOf ? siteOf(r) : -1;
    if (siteOf && site!.categories![place]?.trim()) g.site.set(place, (g.site.get(place) ?? 0) + n);
    const hero = pickOf ? pickOf(r) : -1;
    if (pickOf && pick!.categories![hero]?.trim() && !g.picks.has(ds.personId![r])) g.picks.set(ds.personId![r], [tm, hero]);
  }
  return [...of.values()];
}

/** The side that won a round; -1 where the rows do not say it of just one of two. */
export function winnerOf(g: Round): number {
  const up = [...g.won].filter(([, [w, n]]) => w / n > 0.5).map(([t]) => t);
  return up.length === 1 && g.won.size >= 2 ? up[0] : -1;
}

/** Which site suits which side, and which pick goes with won rounds. */
function* rounds(inp: ConditionsInput, asked: (d: Draft | null) => void): Generator<void, void, void> {
  const { ds } = inp;
  const won = ds.attrs.find((a) => /^won$/i.test(a.name.trim()) && !a.categories);
  if (!won || !ds.teamId) return;
  const site = ds.attrs.find((a) => a.categories && SITE.test(a.name.trim()) && a.categories.filter((c) => c.trim()).length >= 2) ?? null;
  const pick = ds.attrs.find((a) => a.categories && PICK.test(a.name.trim()) && a.categories.filter((c) => c.trim()).length >= 2) ?? null;
  if (!site && !pick) return;
  const list = (yield* roundsOf(ds, inp.matchOf, won, site, pick)).filter((g) => winnerOf(g) >= 0);
  if (list.length < 2 * MIN_ROUNDS) return;
  const nM = Math.max(1, inp.spans.length);
  const by = <T>(of: (i: number) => T, n: number) => {
    const m = new Map<T, number[]>();
    for (let i = 0; i < n; i++) (m.get(of(i)) ?? m.set(of(i), []).get(of(i))!).push(i);
    return m;
  };
  const unit = ds.attrs.some((a) => ROUND.test(a.name.trim())) ? 'round' : 'match';
  const enough = (c: { units: number; topShare: number; k: number }) => c.units >= MIN_UNITS && c.topShare <= TOP_UNIT && c.k >= 8;
  const sides = [...new Set(list.map(winnerOf))].sort((a, b) => a - b);
  if (site && sides.length === 2) {
    // A round is of one site: the one most of its rows name, where they name a second only in passing.
    const siteOf = (g: Round) => {
      const s = [...g.site].sort((a, b) => b[1] - a[1]);
      return s.length && (s.length === 1 || s[1][1] < 0.1 * s[0][1]) ? s[0][0] : -1;
    };
    const known = list.filter((g) => siteOf(g) >= 0);
    // Rounds are the units: a side's strength in a match is held by comparing within it.
    const q = new Question(
      known.map((_, i) => i),
      (i) => winnerOf(known[i]) === sides[0],
      (i) => known[i].match,
      (i) => known[i].match,
      nM,
      true,
    );
    for (const [s, group] of by((i) => siteOf(known[i]), known.length)) {
      if (group.length < MIN_ROUNDS) continue;
      const c = q.ask(group);
      if (!c) continue;
      const up = c.k / c.n >= c.k0 / c.n0;
      const team = up ? sides[0] : sides[1];
      const [k, k0] = up ? [c.k, c.k0] : [c.n - c.k, c.n0 - c.k0];
      const label = site.categories![s];
      asked({
        kind: 'site',
        key: label,
        share: { k, n: c.n, expected: (c.n * k0) / c.n0, p: c.p, units: c.units, topShare: 0 },
        ratio: up ? c.shrunk : 1 / c.shrunk,
        params: { site: label, team: ds.teamLabels[team], hits: k, total: c.n, herePct: r3(k / c.n), elsePct: r3(k0 / c.n0), unit },
        evidence: { won: k, rounds: c.n, wonElsewhere: k0, roundsElsewhere: c.n0 },
        filters: [{ by: 'category', column: site.name, values: [label] }],
        claims: [{ what: 'rounds', column: site.name, label, team, value: k, of: c.n }],
        worth: c.units >= MIN_UNITS && k / c.n - k0 / c.n0 >= 0.12,
      });
    }
  }
  yield;
  if (pick) {
    const all = list.flatMap((g) => [...g.picks.values()].filter(([t]) => g.won.has(t)).map(([t, hero]) => ({ g, hero, won: winnerOf(g) === t })));
    const q = new Question(
      all.map((_, i) => i),
      (i) => all[i].won,
      (i) => all[i].g.match,
      (i) => all[i].g.match,
      nM,
      inp.spans.length >= MATCH_UNITS,
    );
    for (const [hero, group] of [...by((i) => all[i].hero, all.length)].filter(([, l]) => l.length >= 2 * MIN_ROUNDS)) {
      const c = q.ask(group, 'more');
      if (!c) {
        asked(null);
        continue;
      }
      const label = pick.categories![hero];
      asked({
        kind: 'pick',
        key: label,
        share: { k: c.k, n: c.n, expected: (c.n * c.k0) / c.n0, p: c.p, units: c.units, topShare: c.topShare },
        ratio: c.shrunk,
        params: { hero: label, hits: c.k, total: c.n, herePct: r3(c.k / c.n), elsePct: r3(c.k0 / c.n0), unit },
        evidence: { won: c.k, rounds: c.n },
        filters: [{ by: 'category', column: pick.name, values: [label] }],
        claims: [{ what: 'rounds', column: pick.name, label, value: c.k, of: c.n }],
        worth: enough(c) && c.k / c.n - c.k0 / c.n0 >= 0.1,
      });
    }
  }
}
