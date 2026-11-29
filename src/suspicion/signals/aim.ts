/**
 * Aim signals, for every game with a view (or gun / turret) track:
 *
 * - `reaction`: an enemy comes into view, unknown before; how long until the view starts turning onto them.
 * - `flick`: a fast turn that ends on an enemy's head; how far from the head's centre it stops, for its size.
 * - `trigger`: a shot fired just as an enemy came into a still crosshair (stepped into it or appeared in it).
 * - `smooth`: a turn onto an enemy whose error shrinks by the same share every sample (an aim helper's smoothing).
 * - `lock`: following a moving enemy with the crosshair glued to them.
 * - `next`: after a kill, how fast the crosshair is on the next enemy's head.
 *
 * Each gives raw measures; whether they are unusual is decided against everyone's measures (`score.ts`).
 */

import { anglesTo, angleBetween, liveSampleAt, posAt, wrap } from '../kit';
import type { Kit, MatchInput, Observation, SignalModule, ViewTrack } from '../types';

/** Angular speed (deg/s) at each sample, from the one before; 0 where the samples are not adjacent. */
export function angularSpeed(tr: ViewTrack): Float32Array {
  const cached = speedCache.get(tr);
  if (cached) return cached;
  const n = tr.t.length;
  const out = new Float32Array(n);
  const step = 2.5 / tr.rate;
  for (let i = 1; i < n; i++) {
    const dt = tr.t[i] - tr.t[i - 1];
    if (dt <= 0 || dt > step) continue;
    out[i] = angleBetween(tr.yaw[i - 1], tr.pitch[i - 1], tr.yaw[i], tr.pitch[i]) / dt;
  }
  speedCache.set(tr, out);
  return out;
}
const speedCache = new WeakMap<ViewTrack, Float32Array>();

/** Angle (deg) from the view at sample i to the target's head (or body), NaN where the target is not alive. */
function errTo(kit: Kit, tr: ViewTrack, i: number, target: number, part: 'head' | 'body' = 'head'): number {
  const p = kit.aimPoint(target, tr.t[i], part);
  return p ? kit.angleTo(tr, i, p) : NaN;
}

function enemiesOf(m: MatchInput, p: number): number[] {
  const out: number[] = [];
  m.players.forEach((q, k) => {
    if (q.team !== m.players[p].team) out.push(k);
  });
  return out;
}

/** Consecutive samples (no gap). */
function adjacent(tr: ViewTrack, a: number, b: number): boolean {
  return b > a && tr.t[b] - tr.t[a] <= (b - a + 1.5) / tr.rate;
}

/** A turn: samples [a, b] where the view moves faster than `min` deg/s. */
interface Turn {
  a: number;
  b: number;
  amplitude: number;
  peak: number;
}

export function turnsOf(tr: ViewTrack, min = 60): Turn[] {
  const w = angularSpeed(tr);
  const out: Turn[] = [];
  let i = 1;
  while (i < tr.t.length) {
    if (w[i] < min) {
      i++;
      continue;
    }
    const a = i - 1;
    let b = i;
    let peak = w[i];
    while (b + 1 < tr.t.length && w[b + 1] >= min * 0.5 && adjacent(tr, b, b + 1)) {
      b++;
      peak = Math.max(peak, w[b]);
    }
    out.push({ a, b, amplitude: angleBetween(tr.yaw[a], tr.pitch[a], tr.yaw[b], tr.pitch[b]), peak });
    i = b + 1;
  }
  return out;
}

const reaction: SignalModule = {
  id: 'reaction',
  family: 'aim',
  games: '*',
  // Humans need ~150 ms to see and start moving; the recording adds the player's own delay on top.
  judge: { kind: 'value', tail: 'low', hardLimit: 0.08, power: 0.4, cap: 2.5, minBaseline: 200 },
  observe(m, kit) {
    const out: Observation[] = [];
    for (const tr of m.tracks) {
      const o = tr.player;
      const w = angularSpeed(tr);
      for (const e of enemiesOf(m, o)) {
        let hiddenSince = -Infinity;
        let lastSeen = -Infinity;
        for (let i = 0; i < tr.t.length; i += 2) {
          const t = tr.t[i];
          const s = kit.info.seen(o, e, t);
          if (s === null) return out;
          if (!s) {
            if (t - lastSeen > 0.6 && hiddenSince === -Infinity) hiddenSince = t;
            continue;
          }
          const fresh = hiddenSince !== -Infinity && t - hiddenSince > 0.6;
          lastSeen = t;
          hiddenSince = -Infinity;
          if (!fresh) continue;
          // Unknown just before: a reaction to something new, not to a sound or a call-out.
          if (kit.info.knows(o, e, t - 0.1)) continue;
          const i0 = kit.sampleAt(tr, t);
          const e0 = errTo(kit, tr, i0, e);
          if (!(e0 >= 8 && e0 <= 45)) continue;
          // The first sample from shortly before the onset where the view, still until then, starts turning
          // toward them fast and keeps closing on them.
          let start = -1;
          for (let j = Math.max(3, i0 - 6); j < tr.t.length && tr.t[j] < t + 0.6; j++) {
            if (w[j] < 60 || !adjacent(tr, j - 3, j)) continue;
            if (w[j - 1] > 30 || w[j - 2] > 30) continue;
            const ea = errTo(kit, tr, j - 1, e);
            const eb = errTo(kit, tr, Math.min(tr.t.length - 1, j + 8), e);
            if (eb < ea * 0.5) {
              start = j - 1;
              break;
            }
          }
          if (start < 0) continue;
          if (tr.t[start] < t - 0.02) continue; // turning before the enemy was in view: anticipation, not reaction
          // ... and it reached them.
          const rad = Math.max(1, kit.angularRadius(tr, i0, e, 'head'));
          let reached = false;
          for (let j = start; j < tr.t.length && tr.t[j] < tr.t[start] + 0.25; j++) {
            if (errTo(kit, tr, j, e) < 2 * rad) {
              reached = true;
              break;
            }
          }
          if (!reached) continue;
          out.push({ signal: 'reaction', player: o, target: e, t0: t, t1: tr.t[start] + 0.3, value: tr.t[start] - t, facts: { turn: Math.round(e0) } });
        }
      }
    }
    return out;
  },
};

const flick: SignalModule = {
  id: 'flick',
  family: 'aim',
  games: '*',
  judge: { kind: 'value', tail: 'low', power: 0.5, cap: 2, minBaseline: 300 },
  observe(m, kit) {
    const out: Observation[] = [];
    for (const tr of m.tracks) {
      const o = tr.player;
      const enemies = enemiesOf(m, o);
      for (const turn of turnsOf(tr, 120)) {
        if (turn.amplitude < 6 || turn.b - turn.a > tr.rate * 0.35) continue;
        // The enemy it ends on.
        let best = -1;
        let bestErr = Infinity;
        for (const e of enemies) {
          const err = errTo(kit, tr, turn.b, e);
          if (err < bestErr) [best, bestErr] = [e, err];
        }
        if (best < 0) continue;
        const rad = kit.angularRadius(tr, turn.b, best, 'head');
        if (!(bestErr < Math.max(3 * rad, 1.5))) continue;
        // Overshoot: the error grew again within 100 ms after its smallest.
        let minErr = bestErr;
        let over = 0;
        for (let j = turn.b; j < tr.t.length && tr.t[j] < tr.t[turn.b] + 0.1; j++) {
          const err = errTo(kit, tr, j, best);
          if (err < minErr) minErr = err;
          else over = Math.max(over, err - minErr);
        }
        out.push({
          signal: 'flick', player: o, target: best, t0: tr.t[turn.a], t1: tr.t[turn.b] + 0.1,
          value: bestErr / Math.max(rad, 0.2),
          facts: { amplitude: Math.round(turn.amplitude), peak: Math.round(turn.peak), overshoot: Math.round(over * 10) / 10, seen: kit.info.seen(o, best, tr.t[turn.b]) ? 1 : 0 },
        });
      }
    }
    return out;
  },
};

const trigger: SignalModule = {
  id: 'trigger',
  family: 'aim',
  games: '*',
  // An enemy shows up right where the crosshair already is, and the shot goes off. A human first has to see
  // them: ~150 ms at best, more with the recording's own delay. A trigger helper fires within a frame or two. Hard
  // limit: one 64 Hz tick (of 808 fair moments on pro matches one came this fast, eight within 60 ms).
  judge: { kind: 'value', tail: 'low', hardLimit: 0.02, power: 0.5, cap: 2.5, minBaseline: 100 },
  observe(m, kit) {
    const out: Observation[] = [];
    const byPlayer = new Map<number, number[]>();
    m.shots.forEach((s, k) => {
      let a = byPlayer.get(s.player);
      if (!a) byPlayer.set(s.player, (a = []));
      a.push(k);
    });
    for (const tr of m.tracks) {
      const o = tr.player;
      const w = angularSpeed(tr);
      const list = byPlayer.get(o) ?? [];
      let prevT = -Infinity;
      for (const k of list) {
        const shot = m.shots[k];
        const first = shot.t - prevT > 0.35;
        prevT = shot.t;
        if (!first) continue;
        const i = liveSampleAt(tr, shot.t, 2 / tr.rate);
        if (i < 0) continue;
        // On whom: the enemy whose head or body the crosshair is on.
        let target = -1;
        for (const e of enemiesOf(m, o)) {
          const head = errTo(kit, tr, i, e, 'head');
          const body = errTo(kit, tr, i, e, 'body');
          if (head < kit.angularRadius(tr, i, e, 'head') * 1.5 || body < kit.angularRadius(tr, i, e, 'body') * 1.5) {
            target = e;
            break;
          }
        }
        if (target < 0) continue;
        // When they came into view: hidden for half a second before, and not known to be coming.
        const since = kit.info.firstSeen(o, target, shot.t - 0.6, shot.t);
        if (since === null || kit.info.seen(o, target, since - 0.5) || kit.info.knows(o, target, since - 0.1)) continue;
        // The crosshair held still from then to the shot: the enemy came to it, it did not go to them.
        const j0 = kit.sampleAt(tr, since);
        let still = j0 >= 0;
        for (let q = Math.max(1, j0); q <= i && still; q++) if (w[q] > 30) still = false;
        if (!still) continue;
        out.push({ signal: 'trigger', player: o, target, t0: since - 0.4, t1: shot.t + 0.3, value: Math.max(0, shot.t - since) });
      }
    }
    return out;
  },
};

const smooth: SignalModule = {
  id: 'smooth',
  family: 'aim',
  games: '*',
  judge: { kind: 'value', tail: 'low', power: 0.4, cap: 1.5, minBaseline: 300 },
  observe(m, kit) {
    const out: Observation[] = [];
    for (const tr of m.tracks) {
      const o = tr.player;
      for (const turn of turnsOf(tr, 30)) {
        if (turn.amplitude < 4 || turn.b - turn.a < 5) continue;
        let best = -1;
        let bestErr = Infinity;
        for (const e of enemiesOf(m, o)) {
          const err = errTo(kit, tr, turn.b, e);
          if (err < bestErr) [best, bestErr] = [e, err];
        }
        if (best < 0 || !(bestErr < Math.max(2 * kit.angularRadius(tr, turn.b, best, 'head'), 1))) continue;
        // The error's ratio sample to sample while it is shrinking and still bigger than the head.
        const ratios: number[] = [];
        let prev = errTo(kit, tr, turn.a, best);
        const rad = kit.angularRadius(tr, turn.b, best, 'head');
        for (let j = turn.a + 1; j <= turn.b; j++) {
          const err = errTo(kit, tr, j, best);
          if (prev > rad && err < prev) ratios.push(err / prev);
          prev = err;
        }
        if (ratios.length < 5) continue;
        const mean = ratios.reduce((s, x) => s + x, 0) / ratios.length;
        const sd = Math.sqrt(ratios.reduce((s, x) => s + (x - mean) ** 2, 0) / ratios.length);
        out.push({ signal: 'smooth', player: o, target: best, t0: tr.t[turn.a], t1: tr.t[turn.b], value: sd / Math.max(1e-3, mean), facts: { steps: ratios.length, share: Math.round((1 - mean) * 100) } });
      }
    }
    return out;
  },
};

const lock: SignalModule = {
  id: 'lock',
  family: 'aim',
  games: '*',
  judge: { kind: 'value', tail: 'low', power: 0.4, cap: 1.5, minBaseline: 200 },
  observe(m, kit) {
    const out: Observation[] = [];
    for (const tr of m.tracks) {
      const o = tr.player;
      for (const e of enemiesOf(m, o)) {
        let a = -1;
        const errs: number[] = [];
        let moved = 0;
        const flush = (b: number) => {
          if (a >= 0 && errs.length >= tr.rate * 0.4 && moved / errs.length > 15 / tr.rate) {
            const sorted = errs.slice().sort((x, y) => x - y);
            const rad = Math.max(0.2, kit.angularRadius(tr, a, e, 'head'));
            out.push({ signal: 'lock', player: o, target: e, t0: tr.t[a], t1: tr.t[b], value: sorted[sorted.length >> 1] / rad, facts: { speed: Math.round((moved / errs.length) * tr.rate) } });
          }
          a = -1;
          errs.length = 0;
          moved = 0;
        };
        let lastBearing: [number, number] | null = null;
        for (let i = 0; i < tr.t.length; i++) {
          const p = kit.aimPoint(e, tr.t[i], 'head');
          if (!p || !kit.info.seen(o, e, tr.t[i]) || (i > 0 && !adjacent(tr, i - 1, i))) {
            flush(i);
            lastBearing = null;
            continue;
          }
          const err = kit.angleTo(tr, i, p);
          const rad = kit.angularRadius(tr, i, e, 'head');
          const bearing = anglesTo(posAt(tr, i), p);
          if (err > 2.5 * Math.max(rad, 0.4)) {
            flush(i);
            lastBearing = bearing;
            continue;
          }
          if (a < 0) a = i;
          errs.push(err);
          if (lastBearing) moved += Math.hypot(wrap(bearing[0] - lastBearing[0]), bearing[1] - lastBearing[1]);
          lastBearing = bearing;
        }
        flush(tr.t.length - 1);
      }
    }
    return out;
  },
};

const next: SignalModule = {
  id: 'next',
  family: 'aim',
  games: '*',
  judge: { kind: 'value', tail: 'low', power: 0.4, cap: 1.5, minBaseline: 60 },
  observe(m, kit) {
    const out: Observation[] = [];
    for (const h of m.hits) {
      if (!h.kill) continue;
      const tr = kit.trackOf(h.attacker);
      if (!tr) continue;
      const i0 = liveSampleAt(tr, h.t, 2 / tr.rate);
      if (i0 < 0) continue;
      let best: Observation | null = null;
      for (const e of enemiesOf(m, h.attacker)) {
        if (e === h.victim || !kit.info.seen(h.attacker, e, h.t)) continue;
        const e0 = errTo(kit, tr, i0, e);
        if (!(e0 >= 8 && e0 <= 60)) continue;
        for (let j = i0; j < tr.t.length && tr.t[j] < h.t + 0.8; j++) {
          if (errTo(kit, tr, j, e) < 1.5 * Math.max(0.5, kit.angularRadius(tr, j, e, 'head'))) {
            const v = tr.t[j] - h.t;
            if (!best || v < best.value) best = { signal: 'next', player: h.attacker, target: e, t0: h.t - 0.2, t1: tr.t[j] + 0.2, value: v, facts: { turn: Math.round(e0) } };
            break;
          }
        }
      }
      if (best) out.push(best);
    }
    return out;
  },
};

export const AIM_SIGNALS: SignalModule[] = [reaction, flick, trigger, smooth, lock, next];
