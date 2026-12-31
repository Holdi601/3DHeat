/**
 * Signals only a CS2 demo can give:
 *
 * - `silent`: a bullet that left in a different direction from where the player looked (the game records each
 *   bullet's own direction; legit play puts it on the view plus the recoil kick, within ~2 degrees). A shot right after
 *   the shooter was hit does not count: the hit throws the aim off, up to 72 degrees.
 * - `nomouse`: the view turned by 6 degrees or more in a quarter second while the mouse movement the player's
 *   input carried explains little of it - something else turned it.
 * - `recoil`: the bullets of a spray stay on the enemy despite the kick, closer than people's hands keep them.
 * - `rof`: shots closer together than the gun can fire.
 * - `damage`: a hit that dealt more damage than the gun can deal there.
 * - `angles`: a view angle the game does not allow (looking past straight up or down), or spinning faster than
 *   anyone turns.
 */

import { angleBetween, wrap } from '../../kit';
import type { MatchInput, Observation, SignalModule, ViewTrack } from '../../types';
import type { Cs2Extra } from './read';

/**
 * Guns by the game's item number: name in hurt rows, base damage, headshot multiplier, seconds between shots.
 * From the game's weapons script (`scripts/weapons.vdata`, CS2 1.42).
 */
export const GUNS: Record<number, [string, number, number, number]> = {
  1: ['deagle', 53, 3.9, 0.225], 2: ['elite', 38, 4, 0.12], 3: ['fiveseven', 32, 4, 0.15], 4: ['glock', 30, 4, 0.15],
  7: ['ak47', 36, 4, 0.1], 8: ['aug', 28, 4, 0.09], 9: ['awp', 115, 4, 1.463], 10: ['famas', 30, 4, 0.09],
  11: ['g3sg1', 80, 4, 0.25], 13: ['galilar', 30, 4, 0.09], 14: ['m249', 32, 4, 0.08], 16: ['m4a1', 33, 4, 0.09],
  17: ['mac10', 29, 4, 0.075], 19: ['p90', 26, 4, 0.07], 23: ['mp5sd', 28, 4, 0.08], 24: ['ump45', 35, 4, 0.09],
  25: ['xm1014', 20, 4, 0.35], 26: ['bizon', 27, 4, 0.08], 27: ['mag7', 30, 4, 0.85], 28: ['negev', 35, 4, 0.075],
  29: ['sawedoff', 32, 4, 0.85], 30: ['tec9', 33, 4, 0.12], 32: ['hkp2000', 35, 4, 0.17], 33: ['mp7', 30, 4, 0.08],
  34: ['mp9', 26, 4, 0.07], 35: ['nova', 26, 4, 0.88], 36: ['p250', 38, 4, 0.15], 38: ['scar20', 80, 4, 0.25],
  39: ['sg556', 30, 4, 0.09], 40: ['ssg08', 88, 4, 1.25], 60: ['m4a1_silencer', 38, 3.475, 0.1],
  61: ['usp_silencer', 35, 4, 0.17], 63: ['cz75a', 31, 4, 0.1], 64: ['revolver', 86, 4, 0.4],
};
/** Hurt rows name some guns by one name for two (m4a1 = M4A4 and M4A1-S): the larger numbers are taken. */
const BY_NAME = new Map<string, [number, number]>();
for (const g of Object.values(GUNS)) {
  const have = BY_NAME.get(g[0]);
  BY_NAME.set(g[0], have ? [Math.max(have[0], g[1]), Math.max(have[1], g[2])] : [g[1], g[2]]);
}
BY_NAME.set('m4a1', [38, 4]);
// The R8 revolver shows as deagle in hurt rows.
BY_NAME.set('deagle', [86, 4]);
BY_NAME.set('hkp2000', [35, 4]);
BY_NAME.set('usp_silencer_off', [35, 4]);
/** The Glock and the FAMAS: three bullets closer together than that in their burst mode, then half a second none. */
const BURSTS = new Set([4, 10]);
/** Seconds after being hit in which a shot goes elsewhere by the hit itself: it fades within 16 ticks. */
const FLINCH = 0.25;
/** The part struck against a body hit. */
const PART: Record<string, number> = { head: 1, body: 1.25, arm: 1, leg: 0.75, other: 1.25 };
/** Shotguns fire pellets: a hit row can hold several. */
const PELLETS: Record<string, number> = { xm1014: 6, nova: 9, mag7: 8, sawedoff: 8 };

function median(a: number[]): number {
  const s = a.slice().sort((x, y) => x - y);
  return s[s.length >> 1];
}

function nearest(tr: ViewTrack, t: number): number {
  let lo = 0;
  let hi = tr.t.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tr.t[mid] <= t + 1e-6) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Distance (deg) from direction (y, p) to the segment of directions a -> b (yaw, pitch pairs). */
function toSegment(y: number, p: number, a: [number, number], b: [number, number]): number {
  let best = Infinity;
  for (let k = 0; k <= 8; k++) {
    const f = k / 8;
    const yy = a[0] + wrap(b[0] - a[0]) * f;
    const pp = a[1] + (b[1] - a[1]) * f;
    best = Math.min(best, angleBetween(y, p, yy, pp));
  }
  return best;
}

export function cs2Signals(extraOf: (m: MatchInput) => Cs2Extra | undefined): SignalModule[] {
  const silent: SignalModule = {
    id: 'silent',
    family: 'aim',
    games: ['cs2'],
    judge: { kind: 'value', tail: 'high', hardLimit: 6, power: 0.8, cap: 3, minBaseline: 500 },
    observe(m, kit) {
      const out: Observation[] = [];
      const struck = new Map<number, number[]>();
      for (const h of m.hits) struck.set(h.victim, [...(struck.get(h.victim) ?? []), h.t]);
      for (const s of m.shots) {
        if (s.yaw === undefined || s.pitch === undefined) continue;
        if (struck.get(s.player)?.some((t) => s.t >= t - 1.5 / 64 && s.t - t <= FLINCH)) continue;
        const tr = kit.trackOf(s.player);
        if (!tr || !tr.punchYaw) continue;
        const i = nearest(tr, s.t);
        if (i < 1 || Math.abs(tr.t[i] - s.t) > 1.5 / 64) continue;
        const at = (k: number): [number, number] => [tr.yaw[k] + tr.punchYaw![k], tr.pitch[k] + tr.punchPitch![k]];
        const off = Math.min(toSegment(s.yaw, s.pitch, at(i - 1), at(i)), i + 1 < tr.t.length ? toSegment(s.yaw, s.pitch, at(i), at(i + 1)) : Infinity);
        out.push({ signal: 'silent', player: s.player, t0: s.t - 0.5, t1: s.t + 0.5, value: off });
      }
      return out;
    },
  };

  const nomouse: SignalModule = {
    id: 'nomouse',
    family: 'aim',
    games: ['cs2'],
    // Every quarter second in which the view turned 6 degrees or more sideways: how much of that turn the
    // mouse movement the player's own input carried does not explain (0 = all of it, 1 = none). The mouse's
    // degrees per count are the player's own, from their whole match.
    judge: { kind: 'value', tail: 'high', power: 0.7, cap: 3, minBaseline: 500 },
    observe(m) {
      const out: Observation[] = [];
      if (!extraOf(m)?.hasMouse) return out;
      const W = 16;
      for (const tr of m.tracks) {
        if (!tr.mouseX) continue;
        const roundStart = (t: number) => (m.rounds ?? []).some((r) => t - r.t0 < 1.5 && t >= r.t0);
        const wins: { a: number; b: number; dyaw: number; dx: number }[] = [];
        for (let a = 0; a + W < tr.t.length; a += W / 2) {
          const b = a + W;
          if (tr.t[b] - tr.t[a] > (W + 1.5) / 64 || roundStart(tr.t[a])) continue;
          let dyaw = 0;
          let dx = 0;
          let zoomed = false;
          for (let k = a + 1; k <= b; k++) {
            dyaw += wrap(tr.yaw[k] - tr.yaw[k - 1]);
            dx += tr.mouseX[k];
            if (tr.zoom && tr.zoom[k]) zoomed = true;
          }
          if (!zoomed) wins.push({ a, b, dyaw, dx });
        }
        // Degrees per count: the middle of the player's own ratios where the mouse moved well.
        const ratios = wins.filter((w) => Math.abs(w.dx) >= 20 && Math.abs(w.dyaw) >= 1).map((w) => -w.dyaw / w.dx).filter((r) => r > 0).sort((x, y) => x - y);
        if (ratios.length < 50) continue;
        const k = ratios[ratios.length >> 1];
        for (const w of wins) {
          if (Math.abs(w.dyaw) < 6) continue;
          const left = Math.abs(w.dyaw + k * w.dx) / Math.abs(w.dyaw);
          out.push({ signal: 'nomouse', player: tr.player, t0: tr.t[w.a] - 0.5, t1: tr.t[w.b] + 0.5, value: Math.min(2, left), facts: { turned: Math.round(Math.abs(w.dyaw)), mouse: Math.round(Math.abs(k * w.dx)) } });
        }
      }
      return out;
    },
  };

  const recoil: SignalModule = {
    id: 'recoil',
    family: 'recoil',
    games: ['cs2'],
    // Each bullet of a spray from the fourth on, against the enemy it was fired at: how far off it went (in the
    // enemy's own size). The kick throws a human's bullets around; a recoil helper keeps them where they aim.
    judge: { kind: 'value', tail: 'low', power: 0.5, cap: 2, minBaseline: 150 },
    observe(m, kit) {
      const out: Observation[] = [];
      const ex = extraOf(m);
      if (!ex) return out;
      const byPlayer = new Map<number, number[]>();
      m.shots.forEach((s, k) => {
        let a = byPlayer.get(s.player);
        if (!a) byPlayer.set(s.player, (a = []));
        a.push(k);
      });
      const enemies = (p: number) => m.players.map((q, k) => (q.team !== m.players[p].team ? k : -1)).filter((k) => k >= 0);
      for (const [p, ks] of byPlayer) {
        const tr = kit.trackOf(p);
        if (!tr) continue;
        let spray: number[] = [];
        const flush = () => {
          if (spray.length >= 6) {
            let best: { e: number; errs: number[] } | null = null;
            for (const e of enemies(p)) {
              const errs: number[] = [];
              for (let b = 3; b < spray.length; b++) {
                const s = m.shots[spray[b]];
                if (s.yaw === undefined || s.pitch === undefined || !kit.info.seen(p, e, s.t)) continue;
                const i = nearest(tr, s.t);
                const at = kit.aimPoint(e, s.t, 'body');
                if (!at || i < 0) continue;
                const [y, pt] = [Math.atan2(at[1] - tr.pos[i * 3 + 1], at[0] - tr.pos[i * 3]) * 180 / Math.PI,
                  Math.atan2(at[2] - tr.pos[i * 3 + 2], Math.hypot(at[0] - tr.pos[i * 3], at[1] - tr.pos[i * 3 + 1])) * 180 / Math.PI];
                errs.push(angleBetween(s.yaw, s.pitch, y, pt) / Math.max(0.3, kit.angularRadius(tr, i, e, 'body')));
              }
              if (errs.length >= 3 && (!best || median(errs) < median(best.errs))) best = { e, errs };
            }
            if (best) {
              out.push({ signal: 'recoil', player: p, target: best.e, t0: m.shots[spray[0]].t - 0.3, t1: m.shots[spray[spray.length - 1]].t + 0.3, value: median(best.errs), facts: { bullets: spray.length } });
            }
          }
          spray = [];
        };
        for (const k of ks) {
          const last = spray[spray.length - 1];
          if (last !== undefined && (m.shots[k].t - m.shots[last].t > 0.2 || ex.shotItem[k] !== ex.shotItem[last])) flush();
          spray.push(k);
        }
        flush();
      }
      return out;
    },
  };

  const rof: SignalModule = {
    id: 'rof',
    family: 'state',
    games: ['cs2'],
    judge: { kind: 'self', tail: 'high', power: 0.9, cap: 3, minBaseline: 0 },
    observe(m) {
      const out: Observation[] = [];
      const ex = extraOf(m);
      if (!ex) return out;
      const last = new Map<number, number>();
      let fast = new Map<number, number>();
      m.shots.forEach((s, k) => {
        const item = ex.shotItem[k];
        const gun = GUNS[item];
        const prev = last.get(s.player);
        last.set(s.player, k);
        if (!gun || prev === undefined || ex.shotItem[prev] !== item) return;
        const gap = s.t - m.shots[prev].t;
        // Two ticks of slack for the tick grid the shots are recorded on.
        if (gap < gun[3] * 0.7 && gap < gun[3] - 2 / 64) {
          const n = (fast.get(s.player) ?? 0) + 1;
          fast.set(s.player, n);
          if (n >= (BURSTS.has(item) ? 3 : 2)) out.push({ signal: 'rof', player: s.player, t0: s.t - 1, t1: s.t + 0.5, value: gap, p: 1e-4, facts: { gun: gun[0], least: gun[3] } });
        } else fast.set(s.player, 0);
      });
      fast = new Map();
      return out;
    },
  };

  const damage: SignalModule = {
    id: 'damage',
    family: 'state',
    games: ['cs2'],
    judge: { kind: 'self', tail: 'high', power: 0.9, cap: 3, minBaseline: 0 },
    observe(m) {
      const out: Observation[] = [];
      const ex = extraOf(m);
      if (!ex) return out;
      m.hits.forEach((h, k) => {
        const raw = ex.hitRaw[k];
        const gun = BY_NAME.get(raw?.weapon ?? '');
        if (!gun || !Number.isFinite(raw.dmg)) return;
        const pellets = PELLETS[raw.weapon] ?? 1;
        const most = gun[0] * (h.part === 'head' ? gun[1] : PART[h.part ?? 'other']) * pellets;
        if (raw.dmg > most + 1) out.push({ signal: 'damage', player: h.attacker, target: h.victim, t0: h.t - 1, t1: h.t + 0.5, value: raw.dmg, p: 1e-4, facts: { most: Math.round(most), gun: raw.weapon } });
      });
      return out;
    },
  };

  const angles: SignalModule = {
    id: 'angles',
    family: 'aim',
    games: ['cs2'],
    judge: { kind: 'self', tail: 'high', power: 0.9, cap: 3, minBaseline: 0 },
    observe(m) {
      const out: Observation[] = [];
      for (const tr of m.tracks) {
        let spin = 0;
        let lastFlag = -Infinity;
        for (let i = 1; i < tr.t.length; i++) {
          const bad = Math.abs(tr.pitch[i]) > 89.6;
          const dt = tr.t[i] - tr.t[i - 1];
          const fast = dt > 0 && dt < 1.5 / 64 && Math.abs(wrap(tr.yaw[i] - tr.yaw[i - 1])) / dt > 3000;
          spin = fast ? spin + 1 : 0;
          // A spin bot turns for seconds; a few fast ticks are a flick or the server setting the view.
          if ((bad || spin >= 32) && tr.t[i] - lastFlag > 2) {
            lastFlag = tr.t[i];
            out.push({ signal: 'angles', player: tr.player, t0: tr.t[i] - 1, t1: tr.t[i] + 1, value: bad ? Math.abs(tr.pitch[i]) : spin, p: 1e-5, facts: { what: bad ? 'pitch' : 'spin' } });
          }
        }
      }
      return out;
    },
  };

  return [silent, nomouse, recoil, rof, damage, angles];
}
