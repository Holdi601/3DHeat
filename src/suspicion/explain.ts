/**
 * One moment told in full, for the situation view: where the player and the
 * enemy were, where the player looked, whether they could see the enemy, and
 * what else could have told them (a sound and who made it, a team-mate who
 * saw them, the radar), sample by sample.
 */

import { anglesTo, liveSampleAt, makeKit, posAt } from './kit';
import type { KnowKind, MatchInput, Vec3 } from './types';

export interface ExplainRequest {
  player: number;
  target?: number;
  t0: number;
  t1: number;
}

export interface ExplainSample {
  t: number;
  eye: Vec3;
  yaw: number;
  pitch: number;
  /** The enemy's head, where alive. */
  target: Vec3 | null;
  /** In clear line of sight; in sight and in view (not blinded). */
  inSight: boolean | null;
  seen: boolean | null;
  /** How the player could know where the enemy was, or null: they could not. */
  know: KnowKind | null;
  knowSince: number | null;
  knowBy: number | null;
  /** Angle (deg) between the view and the enemy. */
  off: number | null;
}

export interface ExplainResult {
  samples: ExplainSample[];
  /** Sounds the enemy made that the player could have heard, from a few seconds before. */
  sounds: { t: number; pos: Vec3; kind: string; heard: boolean }[];
  /** The player's team-mates at the start, and whether they saw the enemy in the moment. */
  mates: { player: number; name: string; pos: Vec3 | null; saw: boolean }[];
  /** Game units per metre (positions here are metres). */
  unitScale: number;
  /** The table keeps the height in `y`. */
  yUp?: boolean;
}

/** A point of the moment (metres, z up) as the recording's table has it. */
export function tablePoint(e: Pick<ExplainResult, 'unitScale' | 'yUp'>, p: readonly number[]): Vec3 {
  const k = e.unitScale;
  return e.yUp ? [p[0] * k, p[2] * k, p[1] * k] : [p[0] * k, p[1] * k, p[2] * k];
}

const STEP = 0.125;

export function explainMoment(m: MatchInput, q: ExplainRequest): ExplainResult {
  const kit = makeKit(m);
  const tr = kit.trackOf(q.player);
  const samples: ExplainSample[] = [];
  const sounds: ExplainResult['sounds'] = [];
  const mates: ExplainResult['mates'] = [];
  if (tr) {
    for (let t = q.t0; t <= q.t1 + 1e-6; t += STEP) {
      // A recording with a few samples a second (ships) still shows each one.
      const i = liveSampleAt(tr, t, Math.max(0.1, 0.75 / tr.rate));
      if (i < 0) continue;
      const eye = posAt(tr, i);
      const s: ExplainSample = { t, eye, yaw: tr.yaw[i], pitch: tr.pitch[i], target: null, inSight: null, seen: null, know: null, knowSince: null, knowBy: null, off: null };
      if (q.target !== undefined) {
        s.target = kit.aimPoint(q.target, t, 'head');
        s.inSight = kit.info.inSight(q.player, q.target, t);
        s.seen = kit.info.seen(q.player, q.target, t);
        const k = kit.info.knows(q.player, q.target, t);
        s.know = k?.kind ?? null;
        s.knowSince = k?.since ?? null;
        s.knowBy = k?.by ?? null;
        if (s.target) {
          const [y, p] = anglesTo(eye, s.target);
          s.off = kit.angleTo(tr, i, s.target);
          void y;
          void p;
        }
      }
      samples.push(s);
    }
    if (q.target !== undefined) {
      for (const snd of m.sounds) {
        if (snd.player !== q.target || snd.t < q.t0 - m.rules.memorySec || snd.t > q.t1) continue;
        const i = liveSampleAt(tr, snd.t, 0.2);
        const heard = i >= 0 && Math.hypot(...([0, 1, 2].map((k) => tr.pos[i * 3 + k] - snd.pos[k]) as [number, number, number])) <= snd.radius;
        sounds.push({ t: snd.t, pos: snd.pos, kind: snd.kind, heard });
      }
      m.players.forEach((p, k) => {
        if (k === q.player || p.team !== m.players[q.player].team) return;
        const mt = kit.trackOf(k);
        const i = mt ? liveSampleAt(mt, q.t0, 0.2) : -1;
        let saw = false;
        for (let t = q.t0 - m.rules.memorySec; t <= q.t1 && !saw; t += STEP) if (kit.info.seen(k, q.target!, t)) saw = true;
        mates.push({ player: k, name: p.name, pos: mt && i >= 0 ? posAt(mt, i) : null, saw });
      });
    }
  }
  return { samples, sounds, mates, unitScale: m.unitScale ?? 1, yUp: m.yUp };
}
