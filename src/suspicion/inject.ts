/**
 * Made-up helpers put into a real player's recording, to measure whether the
 * detector finds them (tests and `measure.test.ts`; never shown in the app).
 * Each changes one player's view track (and their shots) the way that kind
 * of help would:
 *
 * - `snap`: when an enemy comes into view, the view jumps onto their head within two samples, 40 ms later.
 * - `smooth`: the same, but closing a fixed share of the gap every sample.
 * - `trigger`: where an enemy appears at the still crosshair (a held angle, as recorded), the next shot moved to
 *   one sample after (or a new one).
 * - `wall`: the view follows a hidden enemy nobody could know of, for a while, now and then.
 */

import { anglesTo, liveSampleAt, makeKit, posAt } from './kit';
import type { MatchInput, ShotEvent, ViewTrack } from './types';

export type HelpKind = 'snap' | 'smooth' | 'trigger' | 'wall';

function copyTrack(tr: ViewTrack): ViewTrack {
  return { ...tr, yaw: tr.yaw.slice(), pitch: tr.pitch.slice() };
}

/** A copy of the match with `player` helped; their key gets `#help` so the scorer keeps them apart. */
export function inject(m: MatchInput, player: number, kind: HelpKind, seed = 1): MatchInput {
  const kit = makeKit(m);
  let rnd = seed;
  const rand = () => ((rnd = (rnd * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const tracks = m.tracks.map((t) => (t.player === player ? copyTrack(t) : t));
  const tr = tracks.find((t) => t.player === player);
  const shots: ShotEvent[] = m.shots.slice();
  const added = new Set<ShotEvent>();
  const players = m.players.map((p, k) => (k === player ? { ...p, key: `${p.key}#help`, name: `${p.name} (test: ${kind})` } : p));
  if (!tr) return { ...m, tracks, players };
  const enemies = m.players.map((p, k) => (p.team !== m.players[player].team ? k : -1)).filter((k) => k >= 0);
  const head = (e: number, t: number) => kit.aimPoint(e, t, 'head');
  const aimAt = (i: number, e: number, share: number) => {
    const p = head(e, tr.t[i]);
    if (!p) return;
    const [y, pt] = anglesTo(posAt(tr, i), p);
    let dy = y - tr.yaw[i];
    while (dy > 180) dy -= 360;
    while (dy < -180) dy += 360;
    tr.yaw[i] += dy * share;
    tr.pitch[i] += (pt - tr.pitch[i]) * share;
  };
  if (kind === 'snap' || kind === 'smooth' || kind === 'trigger') {
    for (const e of enemies) {
      let lastSeen = -Infinity;
      for (let i = 0; i < tr.t.length; i += 2) {
        const t = tr.t[i];
        const seen = kit.info.seen(player, e, t);
        if (!seen) continue;
        const fresh = t - lastSeen > 0.8;
        lastSeen = t;
        if (!fresh) continue;
        const start = liveSampleAt(tr, t + 0.04, 0.05);
        if (start < 0) continue;
        if (kind === 'trigger') {
          // Where the enemy shows up right at the still crosshair (a held angle, as recorded), the shot goes off
          // one sample later: the player's next shot moved there, or a new one.
          const i0 = kit.sampleAt(tr, t);
          const body = kit.aimPoint(e, t, 'body');
          if (!body || i0 < 2) continue;
          if (kit.angleTo(tr, i0, body) > 1.5 * kit.angularRadius(tr, i0, e, 'body')) continue;
          const j = i0 + 1;
          if (j >= tr.t.length) continue;
          const next = shots.findIndex((s) => s.player === player && s.t >= t - 0.05 && s.t <= t + 0.6);
          const shot: ShotEvent = next >= 0
            ? { ...shots[next], t: tr.t[j] }
            : { t: tr.t[j], player, yaw: tr.yaw[j] + (tr.punchYaw?.[j] ?? 0), pitch: tr.pitch[j] + (tr.punchPitch?.[j] ?? 0) };
          if (next >= 0) shots.splice(next, 1);
          added.add(shot);
          shots.push(shot);
          continue;
        }
        let share = kind === 'snap' ? 0.6 : 0.25;
        for (let j = start; j < tr.t.length && tr.t[j] < t + 0.5; j++) {
          aimAt(j, e, Math.min(1, share));
          if (kind === 'snap') share = 1;
        }
      }
    }
    shots.sort((a, b) => a.t - b.t);
  }
  if (kind === 'wall') {
    let until = -Infinity;
    let target = -1;
    for (let i = 0; i < tr.t.length; i++) {
      const t = tr.t[i];
      if (t > until) {
        target = -1;
        if (rand() < 0.02) {
          for (const e of enemies) {
            const p = head(e, t);
            if (!p || kit.info.inSight(player, e, t) || kit.info.knows(player, e, t)) continue;
            const here = posAt(tr, i);
            if (Math.hypot(p[0] - here[0], p[1] - here[1]) < 30) {
              target = e;
              until = t + 2 + rand() * 2;
              break;
            }
          }
        }
      }
      if (target >= 0 && !kit.info.inSight(player, target, t)) aimAt(i, target, 0.5);
    }
  }
  // Shots go where the (changed) view goes.
  const out = shots.map((s) => {
    if (s.player !== player || s.yaw === undefined || added.has(s)) return s;
    const i = liveSampleAt(tr, s.t, 2 / tr.rate);
    if (i < 0) return s;
    const base = m.tracks.find((t) => t.player === player)!;
    return { ...s, yaw: s.yaw + (tr.yaw[i] - base.yaw[i]), pitch: (s.pitch ?? 0) + (tr.pitch[i] - base.pitch[i]) };
  });
  return { ...m, tracks, players, shots: out };
}
