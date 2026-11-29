/**
 * More signals only a CS2 demo can give (beside `signals.ts`):
 *
 * - `bhop`: chains of four or more bunny hops: the share of them taken on the first tick back on the ground.
 *   A jump script lands every one; so can scroll-wheel jumping, which is allowed - a weak signal on its own.
 * - `strafe`: in the air, how much of the most speed the game's air control can add per tick the player gained
 *   (1 = every tick perfect). An auto-strafer turns exactly right every tick; hands do not.
 * - `backtrack`: a bullet that hit where the enemy was some ticks ago, much further back than the shooter's own
 *   usual delay (their connection): lag-compensation abuse ("backtrack").
 * - `fakelag`: the server getting no movement from a moving player for three or more ticks and then all of it at
 *   once, again and again within seconds (choking packets on purpose - or a very bad connection).
 * - `fakeangle`: the view the server gave the player differs from the one their own command asked for (the
 *   server clamps angles it does not allow). Zero in every checked fair match.
 * - `prenade`: a grenade that hurt or blinded an enemy whom nothing could have told the thrower about when it was
 *   thrown (against how often other players' grenades do).
 * - `spraysame`: two sprays of the same gun whose mouse movement is the same count for count (a recoil macro
 *   plays back one pattern).
 * - `hs`, `firstshot`: kills that were headshots, first shots that hit: the player's share over all their
 *   matches against everyone's (statistics - weak alone, telling over many matches).
 */

import { dirOf, sampleAt } from '../../kit';
import type { MatchInput, Observation, SignalModule, ViewTrack } from '../../types';
import type { Cs2Extra } from './read';
import { GUNS } from './signals';

const M = 0.0254;
/** The most horizontal speed squared (m^2/s^2) air control adds in one tick: 30 units/s at a right angle. */
const AIR_GAIN = (30 * M) ** 2;
/** Shotguns (item numbers): many pellets a shot. */
const PELLETS = new Set([25, 27, 29, 35]);
const NOT_A_GUN = /grenade|molotov|incendiary|inferno|knife|bayonet|c4|world|decoy|flash|smoke|zeus|taser|^$/i;

/** Index of the track sample at exactly time t (within half a tick), else -1. */
function at(tr: ViewTrack, t: number): number {
  const i = sampleAt(tr, t + 0.25 / tr.rate);
  return i >= 0 && Math.abs(tr.t[i] - t) <= 0.6 / tr.rate ? i : -1;
}

/** Distance (m) between a ray and a vertical segment (x, y, z0..z1): the bullet past a standing body. */
function rayToUpright(
  o: ArrayLike<number>,
  d: ArrayLike<number>,
  x: number,
  y: number,
  z0: number,
  z1: number,
): number {
  let best = Infinity;
  for (let k = 0; k <= 6; k++) {
    const z = z0 + ((z1 - z0) * k) / 6;
    const wx = x - o[0];
    const wy = y - o[1];
    const wz = z - o[2];
    const along = Math.max(0, wx * d[0] + wy * d[1] + wz * d[2]);
    best = Math.min(best, Math.hypot(wx - along * d[0], wy - along * d[1], wz - along * d[2]));
  }
  return best;
}

export function cs2MoreSignals(extraOf: (m: MatchInput) => Cs2Extra | undefined): SignalModule[] {
  const adjacentTicks = (ex: Cs2Extra, tr: ViewTrack, a: number, b: number) => {
    const tk = ex.tick.get(tr.player);
    return tk ? tk[b] - tk[a] === b - a : tr.t[b] - tr.t[a] <= (b - a + 0.5) / tr.rate;
  };

  const bhop: SignalModule = {
    id: 'bhop',
    family: 'movement',
    games: ['cs2'],
    judge: { kind: 'value', tail: 'high', power: 0.2, cap: 1, minBaseline: 20 },
    observe(m) {
      const out: Observation[] = [];
      const ex = extraOf(m);
      if (!ex) return out;
      for (const tr of m.tracks) {
        const air = tr.airborne;
        if (!air) continue;
        let chain: { t: number; ground: number }[] = [];
        const flush = () => {
          if (chain.length >= 4) {
            const perfect = chain.filter((h) => h.ground <= 1).length;
            out.push({
              signal: 'bhop',
              player: tr.player,
              t0: chain[0].t - 1,
              t1: chain[chain.length - 1].t + 1,
              value: perfect / chain.length,
              facts: { hops: chain.length, perfect },
            });
          }
          chain = [];
        };
        let landed = -1;
        for (let i = 1; i < tr.t.length; i++) {
          if (!adjacentTicks(ex, tr, i - 1, i)) {
            flush();
            landed = -1;
            continue;
          }
          if (air[i - 1] && !air[i]) landed = i;
          else if (!air[i - 1] && air[i] && landed >= 0) {
            const ground = i - landed;
            if (ground <= 3) chain.push({ t: tr.t[i], ground });
            else flush();
            landed = -1;
          } else if (!air[i] && landed >= 0 && i - landed > 3) {
            flush();
            landed = -1;
          }
        }
        flush();
      }
      return out;
    },
  };

  const strafe: SignalModule = {
    id: 'strafe',
    family: 'movement',
    games: ['cs2'],
    // Above 0.95 is above every fair jump of 165 pro matches (highest 0.93 of 5,791): judged so even alone. Its cap
    // stays at 2: a fair player's best jumps come close.
    judge: { kind: 'value', tail: 'high', hardLimit: 0.95, power: 0.5, cap: 2, minBaseline: 50 },
    observe(m) {
      const out: Observation[] = [];
      const ex = extraOf(m);
      if (!ex) return out;
      for (const tr of m.tracks) {
        const air = tr.airborne;
        const sp = tr.speed;
        if (!air || !sp) continue;
        let gains: number[] = [];
        let a = -1;
        // A tick that gains more than air control can was something else (a boost, a slope, a hit): the jump is not
        // measured.
        let pushed = false;
        const flush = (b: number) => {
          if (gains.length >= 24 && !pushed) {
            // The weaker quarter of its ticks: hands switching direction lose speed now and then even in a good jump;
            // an auto-strafer gains near the most on nearly every tick.
            const g = gains.slice().sort((x, y) => x - y)[Math.floor(gains.length * 0.25)];
            if (g > 0.1)
              out.push({
                signal: 'strafe',
                player: tr.player,
                t0: tr.t[a] - 0.5,
                t1: tr.t[b] + 0.5,
                value: g,
                facts: { ticks: gains.length, share: Math.round(g * 100) },
              });
          }
          gains = [];
          a = -1;
          pushed = false;
        };
        for (let i = 1; i < tr.t.length; i++) {
          const ok =
            air[i] && air[i - 1] && adjacentTicks(ex, tr, i - 1, i) && sp[i - 1] > 250 * M && Number.isFinite(sp[i]);
          if (!ok) {
            flush(i - 1);
            continue;
          }
          if (a < 0) a = i - 1;
          const g = (sp[i] ** 2 - sp[i - 1] ** 2) / AIR_GAIN;
          if (g > 1.05) pushed = true;
          gains.push(Math.max(-2, g));
        }
        flush(tr.t.length - 1);
      }
      return out;
    },
  };

  const backtrack: SignalModule = {
    id: 'backtrack',
    family: 'aim',
    games: ['cs2'],
    // Per hit: how many ticks back the enemy had to be for the bullet to meet them, less the shooter's own quickest
    // usual number in the match (the fifth of their hits nearest to now: their connection's delay), in seconds.
    judge: {
      kind: 'value',
      tail: 'high',
      power: 0.5,
      cap: 2,
      minBaseline: 200,
    },
    observe(m, kit) {
      const out: Observation[] = [];
      const ex = extraOf(m);
      if (!ex) return out;
      const byPlayer = new Map<number, number[]>();
      m.shots.forEach((s, k) => {
        if (!s.origin || s.yaw === undefined || s.pitch === undefined) return;
        let l = byPlayer.get(s.player);
        if (!l) byPlayer.set(s.player, (l = []));
        l.push(k);
      });
      const found: {
        player: number;
        target: number;
        t: number;
        back: number;
        miss: number;
        errs: number[];
      }[] = [];
      m.hits.forEach((h, hk) => {
        if (NOT_A_GUN.test(ex.hitWeapon[hk] ?? '') || h.through === 1) return;
        const shot = (byPlayer.get(h.attacker) ?? [])
          .map((k) => m.shots[k])
          .find((s) => Math.abs(s.t - h.t) <= 0.6 / 64);
        const vt = kit.trackOf(h.victim);
        if (!shot || !vt) return;
        const k = at(vt, h.t);
        if (k < 30) return;
        // The enemy has to have moved, or every tick back fits as well.
        const p0 = [vt.pos[k * 3], vt.pos[k * 3 + 1]];
        const q = k - 12;
        if (!adjacentTicks(ex, vt, q, k) || Math.hypot(vt.pos[q * 3] - p0[0], vt.pos[q * 3 + 1] - p0[1]) < 0.6) return;
        const d = dirOf(shot.yaw!, shot.pitch!);
        let best = -1;
        let bestErr = Infinity;
        const errs: number[] = [];
        for (let L = 0; L <= 28 && k - L >= 0; L++) {
          const j = k - L;
          if (L > 0 && !adjacentTicks(ex, vt, j, k)) break;
          const e = rayToUpright(
            shot.origin!,
            d,
            vt.pos[j * 3],
            vt.pos[j * 3 + 1],
            vt.pos[j * 3 + 2] - 1.5,
            vt.pos[j * 3 + 2] + 0.1,
          );
          errs.push(e);
          if (e < bestErr) [best, bestErr] = [L, e];
        }
        // Only where the bullet really meets the enemy then (within a body's width) and clearly not at once.
        if (best < 0 || bestErr > 0.3) return;
        found.push({
          player: h.attacker,
          target: h.victim,
          t: h.t,
          back: best,
          miss: errs[0],
          errs,
        });
      });
      const usual = new Map<number, number>();
      for (const p of new Set(found.map((f) => f.player))) {
        const backs = found
          .filter((f) => f.player === p)
          .map((f) => f.back)
          .sort((x, y) => x - y);
        usual.set(p, backs[Math.floor(backs.length * 0.2)]);
      }
      for (const f of found) {
        const u = usual.get(f.player)!;
        if (found.filter((g) => g.player === f.player).length < 5) continue;
        // A hit the usual delay explains as well (the bullet passes the enemy there too, within a body's width) is
        // not further back: only one that misses them at the usual tick and meets them further back counts.
        const plain = (f.errs[u] ?? Infinity) <= 0.45;
        out.push({
          signal: 'backtrack',
          player: f.player,
          target: f.target,
          t0: f.t - 1,
          t1: f.t + 0.5,
          value: plain ? 0 : (f.back - u) / 64,
          facts: {
            back: Math.round((f.back * 1000) / 64),
            usual: Math.round((u * 1000) / 64),
            miss: Math.round(f.miss * 100),
          },
        });
      }
      return out;
    },
  };

  const fakelag: SignalModule = {
    id: 'fakelag',
    family: 'movement',
    games: ['cs2'],
    // Fair play here: a moving player stands still for at most one tick (checked matches); choking packets
    // holds them for several, again and again. A very bad connection can do the same: power below a cheat's.
    judge: { kind: 'self', tail: 'high', power: 0.5, cap: 2, minBaseline: 0 },
    observe(m) {
      const out: Observation[] = [];
      const ex = extraOf(m);
      if (!ex) return out;
      for (const tr of m.tracks) {
        const sp = tr.speed;
        if (!sp) continue;
        const holds: { t: number; n: number }[] = [];
        let run = 0;
        for (let i = 1; i < tr.t.length; i++) {
          const still =
            adjacentTicks(ex, tr, i - 1, i) &&
            sp[i] > 100 * M &&
            Math.hypot(tr.pos[i * 3] - tr.pos[i * 3 - 3], tr.pos[i * 3 + 1] - tr.pos[i * 3 - 2]) < 1e-4;
          if (still) run++;
          else {
            if (run >= 3) holds.push({ t: tr.t[i], n: run });
            run = 0;
          }
        }
        let last = -Infinity;
        for (let a = 0; a < holds.length; a++) {
          let b = a;
          while (b + 1 < holds.length && holds[b + 1].t - holds[a].t <= 4) b++;
          if (b - a + 1 >= 4 && holds[a].t - last > 4) {
            last = holds[b].t;
            const most = Math.max(...holds.slice(a, b + 1).map((h) => h.n));
            out.push({
              signal: 'fakelag',
              player: tr.player,
              t0: holds[a].t - 1,
              t1: holds[b].t + 1,
              value: b - a + 1,
              p: 1e-3,
              facts: {
                times: b - a + 1,
                ticks: most,
                ms: Math.round((most * 1000) / 64),
              },
            });
          }
        }
      }
      return out;
    },
  };

  const fakeangle: SignalModule = {
    id: 'fakeangle',
    family: 'aim',
    games: ['cs2'],
    judge: { kind: 'self', tail: 'high', power: 0.8, cap: 3, minBaseline: 0 },
    observe(m) {
      const out: Observation[] = [];
      const ex = extraOf(m);
      if (!ex) return out;
      // The server sets everyone's view at a round's start (and at other moments of its own, for many players at
      // once): those are left out.
      const starts = (m.rounds ?? []).map((r) => r.t0);
      const nearStart = (t: number) => starts.some((s0) => t >= s0 - 0.5 && t - s0 < 3);
      const runs: { player: number; t: number; top: number }[] = [];
      for (const tr of m.tracks) {
        const off = ex.cmdOff.get(tr.player);
        if (!off) continue;
        let run = 0;
        let top = 0;
        let last = -Infinity;
        for (let i = 0; i < tr.t.length; i++) {
          if (off[i] > 1 && !nearStart(tr.t[i]) && (i === 0 || adjacentTicks(ex, tr, i - 1, i))) {
            run++;
            top = Math.max(top, off[i]);
            if (run === 8 && tr.t[i] - last > 5) {
              last = tr.t[i];
              runs.push({ player: tr.player, t: tr.t[i], top });
            }
          } else {
            run = 0;
            top = 0;
          }
        }
      }
      for (const r of runs) {
        if (runs.filter((q) => q.player !== r.player && Math.abs(q.t - r.t) < 0.25).length >= 2) continue;
        out.push({
          signal: 'fakeangle',
          player: r.player,
          t0: r.t - 1,
          t1: r.t + 1,
          value: r.top,
          p: 1e-4,
          facts: { deg: Math.round(r.top) },
        });
      }
      return out;
    },
  };

  const prenade: SignalModule = {
    id: 'prenade',
    family: 'info',
    games: ['cs2'],
    judge: {
      kind: 'rate',
      tail: 'high',
      power: 0.3,
      cap: 1.5,
      minBaseline: 100,
    },
    observe(m, kit) {
      const out: Observation[] = [];
      const ex = extraOf(m);
      if (!ex || !m.sight) return out;
      const enemy = (a: number, b: number) => m.players[a].team !== m.players[b].team;
      for (const u of ex.utility) {
        if (u.kind === 'smoke') continue;
        const victims = new Set<number>();
        if (u.kind === 'flash') {
          for (const f of ex.flashed)
            if (f.thrower === u.player && Math.abs(f.t - u.t) < 0.1 && f.d >= 1 && enemy(u.player, f.victim))
              victims.add(f.victim);
        } else {
          const name = u.kind === 'he' ? /high explosive|hegrenade/i : /molotov|incendiary|inferno/i;
          const until = u.kind === 'he' ? u.t + 0.1 : u.t + 7.5;
          m.hits.forEach((h, k) => {
            if (
              h.attacker === u.player &&
              h.t >= u.t - 0.05 &&
              h.t <= until &&
              name.test(ex.hitWeapon[k] ?? '') &&
              enemy(u.player, h.victim)
            )
              victims.add(h.victim);
          });
        }
        for (const v of victims) {
          const sight = kit.info.inSight(u.player, v, u.thrown);
          if (sight === null) continue;
          const known = sight || !!kit.info.knows(u.player, v, u.thrown);
          out.push({
            signal: 'prenade',
            player: u.player,
            target: v,
            t0: u.thrown - 2,
            t1: u.t + 1,
            value: known ? 0 : 1,
            facts: {
              what: u.kind,
              fuse: Math.round((u.t - u.thrown) * 10) / 10,
            },
          });
        }
      }
      return out;
    },
  };

  const spraysame: SignalModule = {
    id: 'spraysame',
    family: 'recoil',
    games: ['cs2'],
    // Per spray of 8+ bullets: how far its mouse movement, bullet by bullet, is from the closest other spray of
    // the same gun by the same player (0 = the same count for count), for the size of the movement.
    // Below 0.1 is below every fair spray of 165 pro matches (lowest 0.20 of 11,646): judged so even alone, and it
    // may count for more than the softer aim signals.
    judge: {
      kind: 'value',
      tail: 'low',
      hardLimit: 0.1,
      power: 0.5,
      cap: 3,
      minBaseline: 100,
    },
    observe(m, kit) {
      const out: Observation[] = [];
      const ex = extraOf(m);
      if (!ex?.hasMouse) return out;
      const byPlayer = new Map<number, number[]>();
      m.shots.forEach((s, k) => {
        let l = byPlayer.get(s.player);
        if (!l) byPlayer.set(s.player, (l = []));
        l.push(k);
      });
      for (const [p, ks] of byPlayer) {
        const tr = kit.trackOf(p);
        if (!tr?.mouseX || !tr.mouseY) continue;
        const sprays: {
          item: number;
          t0: number;
          t1: number;
          moves: number[];
        }[] = [];
        let spray: number[] = [];
        const flush = () => {
          if (spray.length >= 8) {
            const moves: number[] = [];
            for (let b = 1; b < Math.min(spray.length, 16); b++) {
              const i0 = at(tr, m.shots[spray[b - 1]].t);
              const i1 = at(tr, m.shots[spray[b]].t);
              if (i0 < 0 || i1 <= i0 || i1 - i0 > 12) break;
              let dx = 0;
              let dy = 0;
              for (let q = i0 + 1; q <= i1; q++) {
                dx += tr.mouseX![q];
                dy += tr.mouseY![q];
              }
              moves.push(dx, dy);
            }
            const size = moves.reduce((s, x) => s + Math.abs(x), 0);
            if (moves.length >= 14 && size >= 60)
              sprays.push({
                item: ex.shotItem[spray[0]],
                t0: m.shots[spray[0]].t,
                t1: m.shots[spray[spray.length - 1]].t,
                moves,
              });
          }
          spray = [];
        };
        for (const k of ks) {
          const last = spray[spray.length - 1];
          if (last !== undefined && (m.shots[k].t - m.shots[last].t > 0.2 || ex.shotItem[k] !== ex.shotItem[last]))
            flush();
          spray.push(k);
        }
        flush();
        for (const a of sprays) {
          let best = Infinity;
          let with_ = -1;
          sprays.forEach((b, j) => {
            if (b === a || b.item !== a.item) return;
            const n = Math.min(a.moves.length, b.moves.length);
            let diff = 0;
            let size = 0;
            for (let q = 0; q < n; q++) {
              diff += (a.moves[q] - b.moves[q]) ** 2;
              size += (a.moves[q] ** 2 + b.moves[q] ** 2) / 2;
            }
            const d = Math.sqrt(diff / Math.max(1e-9, size));
            if (d < best) [best, with_] = [d, j];
          });
          if (with_ < 0) continue;
          out.push({
            signal: 'spraysame',
            player: p,
            t0: a.t0 - 0.5,
            t1: a.t1 + 0.5,
            value: best,
            facts: {
              bullets: a.moves.length / 2 + 1,
              other: Math.round(sprays[with_].t0),
            },
          });
        }
      }
      return out;
    },
  };

  const hs: SignalModule = {
    id: 'hs',
    family: 'stats',
    games: ['cs2'],
    judge: { kind: 'rate', tail: 'high', power: 0.3, cap: 1, minBaseline: 300 },
    observe(m) {
      const out: Observation[] = [];
      const ex = extraOf(m);
      if (!ex) return out;
      m.hits.forEach((h, k) => {
        if (!h.kill || NOT_A_GUN.test(ex.hitWeapon[k] ?? '') || m.players[h.attacker].team === m.players[h.victim].team)
          return;
        out.push({
          signal: 'hs',
          player: h.attacker,
          target: h.victim,
          t0: h.t - 1,
          t1: h.t + 0.5,
          value: h.part === 'head' ? 1 : 0,
        });
      });
      return out;
    },
  };

  const firstshot: SignalModule = {
    id: 'firstshot',
    family: 'stats',
    games: ['cs2'],
    judge: { kind: 'rate', tail: 'high', power: 0.3, cap: 1, minBaseline: 300 },
    observe(m) {
      const out: Observation[] = [];
      const ex = extraOf(m);
      if (!ex) return out;
      const hitsBy = new Map<number, number[]>();
      m.hits.forEach((h, k) => {
        if (NOT_A_GUN.test(ex.hitWeapon[k] ?? '') || m.players[h.attacker].team === m.players[h.victim].team) return;
        let l = hitsBy.get(h.attacker);
        if (!l) hitsBy.set(h.attacker, (l = []));
        l.push(h.t);
      });
      const lastShot = new Map<number, number>();
      for (const [k, s] of m.shots.entries()) {
        if (!GUNS[ex.shotItem[k]] || PELLETS.has(ex.shotItem[k])) continue;
        const prev = lastShot.get(s.player) ?? -Infinity;
        lastShot.set(s.player, s.t);
        if (s.t - prev < 0.5) continue;
        const hit = (hitsBy.get(s.player) ?? []).some((t) => Math.abs(t - s.t) <= 1 / 64);
        out.push({
          signal: 'firstshot',
          player: s.player,
          t0: s.t - 1,
          t1: s.t + 0.5,
          value: hit ? 1 : 0,
        });
      }
      return out;
    },
  };

  return [bhop, strafe, backtrack, fakelag, fakeangle, prenade, spraysame, hs, firstshot];
}
