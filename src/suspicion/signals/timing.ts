/**
 * Timing signals: what the hand does in the ticks around a decision. They are shares over many moments, because one
 * such moment says nothing: people do each of these by luck all the time.
 *
 * - `enter`: the crosshair and an enemy in plain sight come together (whoever moves), and a shot is fired around
 *   then. People fire a little before, on, or after that moment, spread over a third of a second (on pro matches
 *   about 28 % of such shots fall into its first three ticks); a trigger helper fires in them nearly every time.
 * - `nexthidden`: right after a kill the view goes to the head of another enemy who is behind a wall and whom nothing
 *   could have told the player about, and stays there.
 * - `pull`: with an enemy in plain sight near the crosshair, the view turned further toward them than the mouse
 *   movement the player's own input carried (needs a recording with the mouse: CS2).
 */

import { anglesTo, liveSampleAt, posAt, wrap } from '../kit';
import type { Kit, MatchInput, Observation, SignalModule, ViewTrack } from '../types';

const DEG = Math.PI / 180;
/** Below this many samples a second the moment of contact is not known well enough. */
const MIN_RATE = 50;
/** Samples looked at either side of the shot. */
const AROUND = 20;
/** Clear of the enemy for this many samples before, for a coming together to count. */
const CLEAR_BEFORE = 4;

function enemiesOf(m: MatchInput, p: number): number[] {
  const out: number[] = [];
  m.players.forEach((q, k) => {
    if (q.team !== m.players[p].team) out.push(k);
  });
  return out;
}

/** Is the crosshair (view plus kick) on an enemy in plain sight at sample i: a standing body `half` m to each side. */
export function onEnemy(m: MatchInput, kit: Kit, tr: ViewTrack, i: number, e: number, half = 0.2): boolean {
  if (!m.sight?.clear(tr.player, i, e) || m.sight.smoked?.(tr.player, i, e)) return false;
  const h = kit.aimPoint(e, tr.t[i], 'head');
  if (!h) return false;
  const p = posAt(tr, i);
  const d = Math.hypot(h[0] - p[0], h[1] - p[1]);
  if (d < 1) return false;
  const [y] = anglesTo(p, h);
  if (Math.abs(wrap(y - tr.yaw[i] - (tr.punchYaw?.[i] ?? 0))) * DEG * d > half) return false;
  const z = p[2] + Math.tan((tr.pitch[i] + (tr.punchPitch?.[i] ?? 0)) * DEG) * d;
  return z < h[2] + 0.13 && z > h[2] - 1.6;
}

/**
 * The sample nearest to i at which the crosshair came onto an enemy (it was off them for a few samples before), and
 * who; null where none within `AROUND` samples.
 */
export function entryNear(m: MatchInput, kit: Kit, tr: ViewTrack, i: number, enemies: number[], half = 0.2): { at: number; target: number } | null {
  let best: { at: number; target: number } | null = null;
  const lo = i - AROUND - CLEAR_BEFORE;
  const hi = i + AROUND;
  if (lo < 0 || hi >= tr.t.length || tr.t[hi] - tr.t[lo] > (hi - lo + 1.5) / tr.rate) return null;
  for (const e of enemies) {
    let off = 0;
    for (let j = lo; j <= hi; j++) {
      if (!onEnemy(m, kit, tr, j, e, half)) {
        off++;
        continue;
      }
      if (off >= CLEAR_BEFORE && Math.abs(j - i) <= AROUND && (!best || Math.abs(j - i) < Math.abs(best.at - i))) best = { at: j, target: e };
      off = 0;
    }
  }
  return best;
}

const enter: SignalModule = {
  id: 'enter',
  family: 'aim',
  games: '*',
  judge: { kind: 'rate', tail: 'high', power: 0.5, cap: 3, minBaseline: 300 },
  observe(m, kit) {
    const out: Observation[] = [];
    if (!m.sight) return out;
    const last = new Map<number, number>();
    for (const s of m.shots) {
      const prev = last.get(s.player) ?? -Infinity;
      last.set(s.player, s.t);
      if (s.t - prev <= 0.3) continue; // the first shot of a burst
      const tr = kit.trackOf(s.player);
      if (!tr || tr.rate < MIN_RATE) continue;
      const i = liveSampleAt(tr, s.t, 2 / tr.rate);
      if (i < 0) continue;
      const c = entryNear(m, kit, tr, i, enemiesOf(m, s.player));
      if (!c) continue;
      const ticks = i - c.at;
      out.push({ signal: 'enter', player: s.player, target: c.target, t0: s.t - 0.6, t1: s.t + 0.3, value: ticks >= 0 && ticks <= 2 ? 1 : 0, facts: { ms: Math.max(0, Math.round((s.t - tr.t[c.at]) * 1000)) } });
    }
    return out;
  },
};

const nexthidden: SignalModule = {
  id: 'nexthidden',
  family: 'info',
  games: '*',
  judge: { kind: 'rate', tail: 'high', power: 0.5, cap: 3, minBaseline: 100 },
  observe(m, kit) {
    const out: Observation[] = [];
    if (!m.sight) return out;
    for (const h of m.hits) {
      if (!h.kill) continue;
      const tr = kit.trackOf(h.attacker);
      if (!tr || tr.rate < MIN_RATE) continue;
      const i0 = liveSampleAt(tr, h.t, 2 / tr.rate);
      if (i0 < 0) continue;
      let chance = false;
      let hit: Observation | null = null;
      for (const e of enemiesOf(m, h.attacker)) {
        if (e === h.victim || kit.info.inSight(h.attacker, e, h.t) || kit.info.knows(h.attacker, e, h.t)) continue;
        const p = kit.aimPoint(e, h.t, 'head');
        if (!p) continue;
        const turn = kit.angleTo(tr, i0, p);
        if (turn < 12 || Math.hypot(p[0] - tr.pos[i0 * 3], p[1] - tr.pos[i0 * 3 + 1]) > (m.rules.attentionReach ?? 40)) continue;
        chance = true;
        let run = 0;
        for (let j = i0; j < tr.t.length && tr.t[j] < h.t + 0.8 && !hit; j++) {
          const q = kit.aimPoint(e, tr.t[j], 'head');
          run = q && !m.sight.clear(h.attacker, j, e) && kit.angleTo(tr, j, q) < 4 ? run + 1 : 0;
          if (run >= 0.15 * tr.rate) hit = { signal: 'nexthidden', player: h.attacker, target: e, t0: h.t - 0.5, t1: tr.t[j] + 0.5, value: 1, facts: { turn: Math.round(turn), ms: Math.round((tr.t[j - run + 1] - h.t) * 1000) } };
        }
      }
      if (hit) out.push(hit);
      else if (chance) out.push({ signal: 'nexthidden', player: h.attacker, t0: h.t - 0.5, t1: h.t + 0.8, value: 0 });
    }
    return out;
  },
};

/** Degrees the view turns per mouse count, the middle of the player's own quarter seconds (0: not known). */
export function degreesPerCount(tr: ViewTrack, W = 16): number {
  if (!tr.mouseX) return 0;
  const r: number[] = [];
  for (let a = 0; a + W < tr.t.length; a += W) {
    if (tr.t[a + W] - tr.t[a] > (W + 1.5) / tr.rate) continue;
    let turned = 0;
    let mouse = 0;
    let zoom = 0;
    for (let k = a + 1; k <= a + W; k++) {
      turned += wrap(tr.yaw[k] - tr.yaw[k - 1]);
      mouse += tr.mouseX[k];
      zoom |= tr.zoom?.[k] ?? 0;
    }
    if (!zoom && Math.abs(mouse) >= 20 && Math.abs(turned) >= 1 && -turned / mouse > 0) r.push(-turned / mouse);
  }
  if (r.length < 50) return 0;
  r.sort((a, b) => a - b);
  return r[r.length >> 1];
}

const pull: SignalModule = {
  id: 'pull',
  family: 'aim',
  games: '*',
  judge: { kind: 'rate', tail: 'high', power: 0.5, cap: 3, minBaseline: 300 },
  observe(m, kit) {
    const out: Observation[] = [];
    if (!m.sight) return out;
    const W = 16;
    for (const tr of m.tracks) {
      if (tr.rate < MIN_RATE) continue;
      const k = degreesPerCount(tr, W);
      if (!k) continue;
      const enemies = enemiesOf(m, tr.player);
      for (let a = 0; a + W < tr.t.length; a += W) {
        if (tr.t[a + W] - tr.t[a] > (W + 1.5) / tr.rate) continue;
        const e = enemies.find((x) => {
          if (!m.sight!.clear(tr.player, a, x) || !m.sight!.clear(tr.player, a + W, x)) return false;
          const h = kit.aimPoint(x, tr.t[a], 'head');
          const d = h ? Math.abs(wrap(anglesTo(posAt(tr, a), h)[0] - tr.yaw[a])) : 99;
          return d >= 1 && d <= 8;
        });
        if (e === undefined) continue;
        let left = 0;
        let mouse = 0;
        let zoom = 0;
        for (let q = a + 1; q <= a + W; q++) {
          left += wrap(tr.yaw[q] - tr.yaw[q - 1]) + k * tr.mouseX![q];
          mouse += tr.mouseX![q];
          zoom |= tr.zoom?.[q] ?? 0;
        }
        if (zoom) continue;
        const toward = Math.sign(wrap(anglesTo(posAt(tr, a), kit.aimPoint(e, tr.t[a], 'head')!)[0] - tr.yaw[a]));
        const by = left * toward;
        // More than 10 degrees is the server setting the view, not a gentle pull.
        out.push({ signal: 'pull', player: tr.player, target: e, t0: tr.t[a] - 0.5, t1: tr.t[a + W] + 0.5, value: by > 0.6 && by < 10 ? 1 : 0, facts: { by: Math.round(by * 10) / 10, mouse: Math.round(Math.abs(k * mouse) * 10) / 10 } });
      }
    }
    return out;
  },
};

export const TIMING_SIGNALS: SignalModule[] = [enter, nexthidden, pull];
