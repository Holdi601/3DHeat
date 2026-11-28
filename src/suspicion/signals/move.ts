/**
 * Movement signals, for every game whose rules give the limits:
 *
 * - `speed`: moving on the ground faster than the game allows, for a quarter of a second or more.
 * - `teleport`: jumping from one place to another between two samples, alive and in the same round.
 */

import type { Observation, SignalModule } from '../types';

const speed: SignalModule = {
  id: 'speed',
  family: 'movement',
  games: '*',
  judge: { kind: 'self', tail: 'high', power: 0.9, cap: 4, minBaseline: 0 },
  observe(m) {
    const out: Observation[] = [];
    const limit = m.rules.maxGroundSpeed;
    if (!limit) return out;
    for (const tr of m.tracks) {
      let a = -1;
      let top = 0;
      const flush = (b: number) => {
        if (a >= 0 && tr.t[b] - tr.t[a] >= 0.25) {
          out.push({ signal: 'speed', player: tr.player, t0: tr.t[a] - 0.5, t1: tr.t[b] + 0.5, value: top, p: 1e-5, facts: { limit: Math.round(limit * 10) / 10 } });
        }
        a = -1;
        top = 0;
      };
      for (let i = 1; i < tr.t.length; i++) {
        const dt = tr.t[i] - tr.t[i - 1];
        if (dt <= 0 || dt > 2.5 / tr.rate || (tr.airborne && (tr.airborne[i] || tr.airborne[i - 1]))) {
          flush(i - 1);
          continue;
        }
        const v = Math.hypot(tr.pos[i * 3] - tr.pos[i * 3 - 3], tr.pos[i * 3 + 1] - tr.pos[i * 3 - 2]) / dt;
        if (v > limit * 1.2) {
          if (a < 0) a = i - 1;
          top = Math.max(top, v);
        } else flush(i - 1);
      }
      flush(tr.t.length - 1);
    }
    return out;
  },
};

const teleport: SignalModule = {
  id: 'teleport',
  family: 'movement',
  games: '*',
  judge: { kind: 'self', tail: 'high', power: 0.9, cap: 4, minBaseline: 0 },
  observe(m) {
    const out: Observation[] = [];
    const step = m.rules.maxStep;
    if (!step) return out;
    const roundOf = (t: number) => (m.rounds ?? []).findIndex((r) => t >= r.t0 && t <= r.t1);
    for (const tr of m.tracks) {
      for (let i = 1; i < tr.t.length; i++) {
        const dt = tr.t[i] - tr.t[i - 1];
        if (dt <= 0 || dt > 1.5 / tr.rate) continue;
        const d = Math.hypot(tr.pos[i * 3] - tr.pos[i * 3 - 3], tr.pos[i * 3 + 1] - tr.pos[i * 3 - 2], tr.pos[i * 3 + 2] - tr.pos[i * 3 - 1]);
        const r = roundOf(tr.t[i]);
        // The survivors are put back at the spawns for the next round, and stand still there (freeze time):
        // a jump the player does not move on from is that, not a teleport.
        let moved = 0;
        for (let k = i + 1; k < tr.t.length && tr.t[k] < tr.t[i] + 2; k++) moved = Math.max(moved, Math.hypot(tr.pos[k * 3] - tr.pos[i * 3], tr.pos[k * 3 + 1] - tr.pos[i * 3 + 1]));
        if (d > step && r === roundOf(tr.t[i - 1]) && moved > 1) {
          out.push({ signal: 'teleport', player: tr.player, t0: tr.t[i] - 1, t1: tr.t[i] + 1, value: d, p: 1e-5 });
        }
      }
    }
    return out;
  },
};

export const MOVE_SIGNALS: SignalModule[] = [speed, teleport];
