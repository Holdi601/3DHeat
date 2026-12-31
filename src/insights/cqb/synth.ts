/**
 * Synthetic elimination rounds for the close-quarters tests: two sides of
 * five, duels staged in the seconds before each death with the geometry the
 * walk reads (a peeker moving in, a holder still, perhaps a second holder
 * crossing its line, perhaps a flash), and effects planted on demand - the
 * peeker's advantage, crossfires, flashes, a fatal funnel at one place and
 * better aim winning. With every effect off, the same rounds are the null.
 */

import { rng } from './model';
import { K_DEATH, K_FLASH, K_KILL, K_PLANT, K_POS, type CqbRows } from './walk';

export interface SynthEffects {
  /** Peeker's chance against a lone, dry holder. */
  peek: number;
  /** Added to the holder's chance with a crossfire partner. */
  cross: number;
  /** Added to the peeker's chance behind its own flash. */
  flash: number;
  /** Peeker's death chance entering the funnel place (3); NaN: no funnel. */
  funnel: number;
  /** Whether the winner of a duel was the better-aimed one. */
  aim: boolean;
}

export const NULL_EFFECTS: SynthEffects = { peek: 0.5, cross: 0, flash: 0, funnel: NaN, aim: false };

const HZ = 8;

/** `rounds` rounds as one row slice, time-ordered, rounds as sessions; team 0 and 1, persons 0-4 and 5-9. */
export function synthRounds(rounds: number, fx: SynthEffects, seed = 1): CqbRows {
  const R = rng(seed);
  // Columns, not an object a row: the tests make a hundred of these sets.
  const c = { t: [] as number[], x: [] as number[], z: [] as number[], yaw: [] as number[], p: [] as number[], team: [] as number[], s: [] as number[], k: [] as number[], o: [] as number[], pl: [] as number[], won: [] as number[] };
  const row = (t: number, x: number, z: number, yaw: number, p: number, team: number, s: number, k: number, o: number, pl: number) => {
    c.t.push(t);
    c.x.push(x);
    c.z.push(z);
    c.yaw.push(yaw);
    c.p.push(p);
    c.team.push(team);
    c.s.push(s);
    c.k.push(k);
    c.o.push(o);
    c.pl.push(pl);
    c.won.push(NaN);
  };
  let clock = 0;
  for (let s = 0; s < rounds; s++) {
    const start = clock;
    const alive = new Array(10).fill(true);
    const home = Array.from({ length: 10 }, (_, p) => ({ x: (p % 5) * 60 + (p < 5 ? 0 : 1000), z: p < 5 ? 0 : 400 }));
    const pos = home.map((h) => ({ ...h, yaw: 0 }));
    const from = c.t.length;
    /** A row of a player where he stands. */
    const emit = (t: number, p: number, k: number, o = -1) => row(t, pos[p].x, pos[p].z, pos[p].yaw, p, p < 5 ? 0 : 1, s, k, o, placeOf[p]);
    const move = (t: number, p: number, x: number, z: number, yaw: number) => {
      const q = pos[p];
      q.x = x;
      q.z = z;
      q.yaw = yaw;
      emit(t, p, K_POS);
    };
    const placeOf = new Array(10).fill(0);
    let t = start + 1;
    // A second of everyone at home.
    for (let f = 0; f < HZ; f++) for (let p = 0; p < 10; p++) emit(t + f / HZ, p, K_POS);
    t += 1;
    let duels = 0;
    let planted = false;
    while (duels < 7) {
      const a0 = alive.slice(0, 5).filter(Boolean).length;
      const a1 = alive.slice(5).filter(Boolean).length;
      if (!a0 || !a1) break;
      const peekTeam = R() < 0.5 ? 0 : 1;
      const pick = (team: number) => {
        const c = [0, 1, 2, 3, 4].map((i) => i + team * 5).filter((p) => alive[p]);
        return c[Math.floor(R() * c.length)];
      };
      const P = pick(peekTeam);
      const H = pick(1 - peekTeam);
      const mates = [0, 1, 2, 3, 4].map((i) => i + (1 - peekTeam) * 5).filter((p) => alive[p] && p !== H);
      const C = mates.length && R() < 0.4 ? mates[0] : -1;
      const flash = R() < 0.35;
      const place = 1 + Math.floor(R() * 6);
      // Stage: a site at a fresh spot; holder still at its centre, peeker coming in from 3 m beyond the 10 m mark.
      const cx = 200 + (duels % 3) * 120;
      const cz = 200;
      const ang = R() * Math.PI * 2;
      const hx = cx;
      const hz = cz;
      const end = { x: cx + Math.sin(ang) * 10, z: cz - Math.cos(ang) * 10 };
      const beg = { x: cx + Math.sin(ang) * 13, z: cz - Math.cos(ang) * 13 };
      const cAng = ang + (70 * Math.PI) / 180;
      const cpos = { x: end.x - Math.sin(cAng) * 12, z: end.z + Math.cos(cAng) * 12 };
      // Who wins.
      let pPeek = fx.peek;
      if (C >= 0) pPeek -= fx.cross;
      if (flash) pPeek += fx.flash;
      if (place === 3 && Number.isFinite(fx.funnel)) pPeek = 1 - fx.funnel;
      const peekerWins = R() < pPeek;
      const W = peekerWins ? P : H;
      const L = peekerWins ? H : P;
      const t0 = t;
      const T = t0 + 2;
      const bearing = (from: { x: number; z: number }, to: { x: number; z: number }) => Math.atan2(to.x - from.x, -(to.z - from.z));
      for (let f = 0; f <= 2 * HZ; f++) {
        const tt = t0 + f / HZ;
        const u = Math.max(0, Math.min(1, (tt - (T - 1)) / 1));
        const pp = { x: beg.x + (end.x - beg.x) * u, z: beg.z + (end.z - beg.z) * u };
        for (let p = 0; p < 10; p++) {
          if (!alive[p]) continue;
          if (p === P) {
            const yaw = bearing(pp, { x: hx, z: hz }) + (fx.aim ? (W === P ? 0.05 : 0.6) : (R() - 0.5) * 0.8) * (R() < 0.5 ? 1 : -1);
            // Into the stage's place as the stage begins: every entry is a peek, wherever it is.
            placeOf[p] = place;
            move(tt, p, pp.x, pp.z, yaw);
          } else if (p === H) {
            const yaw = bearing({ x: hx, z: hz }, pp) + (fx.aim ? (W === H ? 0.05 : 0.6) : (R() - 0.5) * 0.8) * (R() < 0.5 ? 1 : -1);
            move(tt, p, hx, hz, yaw);
          } else if (p === C) {
            move(tt, p, cpos.x, cpos.z, bearing(cpos, end));
          } else {
            // Off-stage players far away, still.
            move(tt, p, home[p].x + 2000, home[p].z + 2000, 0);
          }
        }
        if (flash && Math.abs(tt - (T - 1)) < 1e-6) row(tt, end.x, end.z, NaN, P, peekTeam, s, K_FLASH, -1, 0);
      }
      emit(T, L, K_DEATH, W);
      emit(T, W, K_KILL, L);
      alive[L] = false;
      duels++;
      t = T + 1.5;
      if (!planted && duels === 2 && alive.slice(0, 5).some(Boolean) && R() < 0.5) {
        planted = true;
        emit(t, alive.findIndex((v, i) => v && i < 5), K_PLANT);
        t += 1;
      }
    }
    const a0 = alive.slice(0, 5).filter(Boolean).length;
    const a1 = alive.slice(5).filter(Boolean).length;
    const win0 = a0 > a1 || (a0 === a1 && R() < 0.5);
    for (let p = 0; p < 10; p++) emit(t, p, 10);
    for (let i = from; i < c.k.length; i++) if (c.k[i] === 10) c.won[i] = (c.team[i] === 0) === win0 ? 1 : 0;
    clock = t + 5;
  }
  const n = c.t.length;
  const order = Uint32Array.from({ length: n }, (_, i) => i);
  // The rounds follow one another: only the rows of a moment can be out of turn.
  if (c.t.some((t, i) => i > 0 && t < c.t[i - 1])) order.sort((a, b) => c.t[a] - c.t[b] || a - b);
  const col = <T extends { [i: number]: number }>(to: T, of: number[]): T => {
    for (let i = 0; i < n; i++) to[i] = of[order[i]];
    return to;
  };
  return {
    n,
    t: col(new Float64Array(n), c.t),
    x: col(new Float32Array(n), c.x),
    y: new Float32Array(n),
    z: col(new Float32Array(n), c.z),
    yaw: col(new Float32Array(n), c.yaw),
    person: col(new Int32Array(n), c.p),
    team: col(new Int32Array(n), c.team),
    session: col(new Int32Array(n), c.s),
    kind: col(new Int8Array(n), c.k),
    other: col(new Int32Array(n), c.o),
    place: col(new Int32Array(n), c.pl),
    weapon: new Int32Array(n).fill(-1),
    won: col(new Float32Array(n), c.won),
    flashed: null,
    buy: null,
  };
}
