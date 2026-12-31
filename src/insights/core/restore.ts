/**
 * The states of the search's counts as the app's core made them over every row (native/crates/search), put back where
 * the page's own count would have left them: the detectors, the lens, the behaviour and the close quarters finish them
 * with the same code. Only what the finishing reads is there; none of them can be counted on.
 */

import { BehaviourAcc } from '../behaviour/acc';
import type { BehaviourJob } from '../behaviour/feed';
import { createWalk, MAX_TEAMS, Slot, type CqbWalk, type Duel, type Rotation, type Round } from '../cqb/walk';
import { ByGroup, Grow, type LensJob } from '../lensMetrics';
import type { InsightJob } from '../pass';
import type { BagReader } from './bag';

const ALL = ['fPres', 'fKills', 'fDeaths', 'fKillY', 'fY', 'fN', 'mPres', 'mEvents', 'mPasses', 'mApproach', 'cKills', 'cDeaths', 'cActKills', 'cActDeaths', 'cTarget', 'events', 'teamPres', 'teamKills', 'teamDeaths', 'mTeamKills', 'mTeamDeaths', 'speedPres', 'speedDeaths', 'valTotal', 'valRows', 'mVal', 'mValN', 'teamVal', 'personVal'] as const;

/** Into a job just made (`createInsightJob`). */
export function restoreInsight(job: InsightJob, b: BagReader): void {
  for (const k of ALL) {
    const v = b.get(`pass.${k}`, 'f64');
    if (v.length !== job[k].length) throw new Error(`the core's ${k} has ${v.length} cells, not ${job[k].length}`);
    job[k] = v;
  }
  job.shown = b.num('pass.shown');
  job.presence = b.num('pass.presence');
  job.mPassBlocks = b.get('pass.mPassBlocks', 'f32');
  if (job.sessAny) job.sessAny = b.get('pass.sessAny', 'u8');
  if (job.sess) {
    const s = job.sess;
    s.pres = b.get('sess.pres', 'f64');
    s.presC = b.get('sess.presC', 'f32');
    s.total = b.get('sess.total', 'f64');
    s.full = b.num('sess.full') === 1;
    const keys = b.get('sess.keys', 'f64');
    const counts = b.get('sess.counts', 'u32');
    for (let i = 0; i < keys.length; i++) s.ev.set(keys[i], counts[i]);
  }
  const l = job.lives;
  for (const k of ['x', 'y', 'z', 'start', 'contact'] as const) l[k] = b.get(`lives.${k}`, 'f32');
  for (const k of ['cell', 'team'] as const) l[k] = b.get(`lives.${k}`, 'i32');
  l.earlyKills = b.get('lives.earlyKills', 'u16');
  for (const k of ['earlyDeath', 'ai'] as const) l[k] = b.get(`lives.${k}`, 'u8');
  l.n = l.x.length;
  const p = job.pairs;
  p.person = b.get('pairs.person', 'i32');
  p.cls = b.get('pairs.cls', 'i8');
  for (const k of ['presence', 'kills', 'deaths', 'ai', 'rows'] as const) p[k] = b.get(`pairs.${k}`, 'f64');
  p.n = p.person.length;
}

/** A match's bin as the lens numbers it (`lensMetrics.ts` `binOf`). */
const binKey = (session: number, bin: number) => (session + 1) * 65536 + bin;

const grown = (a: Float64Array): Grow => {
  const g = new Grow(0);
  g.a = a;
  g.n = a.length;
  return g;
};

/** Into a job just made (`createLensJob`). */
export function restoreLens(job: LensJob, b: BagReader): void {
  [job.rowsAir, job.rowsGround, job.rowsSea, job.rowsInf, job.rowsAll] = b.get('lens.rows', 'f64');
  for (const k of ['bins', 'seaBins'] as const) {
    const keys = b.get(`lens.${k}.keys`, 'f64');
    const v = b.get(`lens.${k}`, 'f64');
    const w = keys.length ? v.length / (keys.length / 2) : 0;
    for (let i = 0; i * 2 < keys.length; i++) job[k].set(binKey(keys[i * 2], keys[i * 2 + 1]), v.subarray(i * w, i * w + w));
  }
  for (const k of ['frNear', 'frTeam', 'frSess', 'frT', 'frX', 'frZ', 'eKill', 'eDeath', 'dSess', 'dT', 'dX', 'dY', 'dZ', 'dTeam', 'dTrade'] as const) job[k] = grown(b.get(`lens.${k}`, 'f64'));
  job.frCounts = b.get('lens.frCounts', 'u16');
  job.frN = job.frNear.n;
  for (const k of ['rKill', 'rLaunch', 'rFirst', 'cLaunch', 'cFirst'] as const) {
    const g = new ByGroup();
    g.g = g.g.map((_, i) => grown(b.get(`lens.${k}.${i}`, 'f64')));
    job[k] = g;
  }
  job.sorties = b.get('lens.sorties', 'f64');
  const kt = b.get('lens.kt', 'f64');
  for (let i = 0; i < kt.length; i += 3) (job.kt.get(kt[i]) ?? job.kt.set(kt[i], new Map()).get(kt[i])!).set(kt[i + 1], kt[i + 2]);
}

export function restoreBehaviour(job: BehaviourJob, b: BagReader): void {
  const rounds = b.get('beh.rounds', 'f64');
  job.acc = BehaviourAcc.counted(
    { upm: job.acc.upm },
    {
      int: (n) => b.get(`beh.${n}`, 'i32'),
      float: (n) => b.get(`beh.${n}`, 'f32'),
      kind: Int32Array.from(b.get('beh.vKind', 'u8')),
      time: b.get('beh.vT', 'f64'),
      rounds: Array.from({ length: rounds.length / 6 }, (_, i) => {
        const [k, round, equip, live, t0, t1] = rounds.subarray(i * 6, i * 6 + 6);
        return { k, ti: -1, round, equip, live: live === 1, t0, t1 };
      }),
      admitted: b.get('beh.admitted', 'i32'),
      sampled: b.num('beh.sampled') === 1,
    },
  );
}

/** Numbers a round, a slot, a duel, a rotation takes (native/crates/search/src/cqb.rs). */
const ROUND = 11 + 5 * MAX_TEAMS;
const SLOT = 6;
const DUEL = 36;
const ROTATION = 8;

export interface CqbHas {
  yaw: boolean;
  place: boolean;
  won: boolean;
  buy: boolean;
  flashed: boolean;
}

export function restoreWalk(upm: number, has: CqbHas, b: BagReader): CqbWalk {
  const w = createWalk({ upm });
  const f = (n: string) => b.get(`cqb.${n}`, 'f64');
  const each = (v: Float64Array, size: number, go: (at: Float64Array) => void) => {
    for (let i = 0; i < v.length; i += size) go(v.subarray(i, i + size));
  };
  each(f('rounds'), ROUND, (v) => {
    const at = (i: number) => v.slice(11 + i * MAX_TEAMS, 11 + (i + 1) * MAX_TEAMS);
    const r: Round = {
      id: v[0], start: v[1], lastT: v[2], slots: [], standing: new Array<number>(MAX_TEAMS).fill(0), lately: [], by: new Map(),
      plantT: v[3], plantTeam: v[4], plantX: v[5], plantZ: v[6], plantAlive: v[9] ? [...at(0)] : null, defused: v[7] === 1,
      util: [], wonSum: at(2), wonN: at(3), nextClock: v[8], duels: [], snaps: [], pendingKills: [], stack: v[10] ? Int8Array.from(at(1)) : null,
      clutch: new Map(), utilN: at(4), placeT: new Map(), placeE: new Set(),
    };
    w.rounds.set(r.id, r);
    w.order.push(r);
  });
  each(f('slots'), SLOT, ([i, person, team, up, seen, buy]) => {
    const r = w.order[i];
    const s = new Slot(person, team, r.standing);
    s.alive = up === 1;
    s.seen = seen === 1;
    s.buy = buy;
    r.by.set(person, s);
    r.slots.push(s);
  });
  each(f('clutch'), 4, ([i, team, person, snap]) => w.order[i].clutch.set(team, [person, snap]));
  each(f('placeT'), 3, ([i, key, secs]) => w.order[i].placeT.set(key, secs));
  each(f('placeE'), 2, ([i, key]) => w.order[i].placeE.add(key));
  each(f('duels'), DUEL, (v) => {
    const d: Duel = {
      round: v[0], t: v[1], rt: v[2], killer: v[3], victim: v[4], kTeam: v[5], vTeam: v[6], x: v[7], z: v[8], d: v[9], vk: v[10], vv: v[11],
      offK: v[12], offV: v[13], preK: v[14], preV: v[15], pre: v[16], post: v[17], place: v[18], kPlace: v[19], weapon: v[20],
      flashedV: v[21] === 1, flashK: v[22] === 1, flashV: v[23] === 1, smokeK: v[24] === 1, smokeV: v[25] === 1, flashBy: [],
      nearK: v[26], nearV: v[27], crossK: v[28], crossV: v[29], teamkill: v[30] === 1, opening: v[31] === 1, postPlant: v[32] === 1,
      tradedBy: v[33], tradeT: v[34], killRow: -1, deathRow: -1, victimPrev: -1,
    };
    w.rounds.get(d.round)!.duels.push(w.duels.length);
    w.duels.push(d);
  });
  const by = b.get('cqb.flashBy', 'u32');
  for (let i = 0; i < by.length; i += 2) w.duels[by[i]].flashBy.push(by[i + 1]);
  w.duelsSeen = b.num('cqb.duelsSeen');
  each(f('plants'), 5, ([round, person, team, pre, post]) => w.plants.push({ round, person, team, pre, post }));
  each(f('rotations'), ROTATION, ([round, team, person, kind, t0, ax, az, took]) => w.rotations.push({ round, team, person, kind: kind as Rotation['kind'], t0, ax, az, took }));
  w.utilCount = f('utilCount');
  const flashes = b.get('cqb.flashes', 'i32');
  for (let i = 0; i < flashes.length; i += 3) w.flashes.push({ round: flashes[i], team: flashes[i + 1], thrower: flashes[i + 2], duels: [] });
  const of = b.get('cqb.flashDuels', 'u32');
  for (let i = 0; i < of.length; i += 2) w.flashes[of[i]].duels.push(of[i + 1]);
  w.snapRound = b.get('cqb.snapRound', 'i32');
  w.snapT = b.get('cqb.snapT', 'f32');
  w.snapAlive = b.get('cqb.snapAlive', 'u8');
  w.snapPlant = b.get('cqb.snapPlant', 'i8');
  w.snapTsp = b.get('cqb.snapTsp', 'f32');
  w.snapN = w.snapRound.length;
  for (let i = 0; i < w.snapN; i++) w.rounds.get(w.snapRound[i])!.snaps.push(i);
  w.entPlace = b.get('cqb.entPlace', 'i32');
  w.entTeam = b.get('cqb.entTeam', 'i16');
  w.entDied = b.get('cqb.entDied', 'u8');
  w.entKilled = b.get('cqb.entKilled', 'u8');
  w.entN = w.entPlace.length;
  w.lurkT = f('lurkT');
  w.packT = f('packT');
  w.multiDeath = b.num('cqb.multiDeath');
  const some = w.order.length > 0;
  [w.hasYaw, w.hasPlace, w.placeCells, w.hasWon, w.hasBuy, w.hasFlashed] = [has.yaw, has.place, some && !has.place, has.won, has.buy, has.flashed];
  return w;
}
