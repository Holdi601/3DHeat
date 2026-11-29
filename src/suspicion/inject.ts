/**
 * Made-up helpers put into a real player's recording, to measure whether the
 * detector finds them (tests and `measure.test.ts`; never shown in the app).
 * Each changes one player's view track (and their shots) the way that kind
 * of help would:
 *
 * - `snap`: when an enemy comes into view, the view jumps onto their head within two samples, 40 ms later.
 * - `smooth`: the same, but closing a quarter of what is left of the gap every sample (on top of the player's own
 *   hand movement), the way a smoothed aim helper pulls.
 * Both fade back to the player's own view over 0.3 s after half a second.
 * - `trigger`: where an enemy appears at the still crosshair (a held angle, as recorded), the next shot moved to
 *   one sample after (or a new one).
 * - `wall`: the view follows a hidden enemy nobody could know of, for a while, now and then.
 * - `backtrack`: half of the player's hits on a moving enemy go to where the enemy was 8-12 ticks before (the
 *   bullet and the view at the shot moved there), as lag-compensation abuse does.
 * - `strafe`: in the air, every tick gains 96 % of the most speed air control allows (an auto-strafer).
 * - `macro`: every spray of a gun repeats the vertical mouse movement of that gun's first spray, count for count
 *   (one count of jitter), as a recoil macro plays it back.
 */

import { anglesTo, liveSampleAt, makeKit, posAt, sampleAt } from './kit';
import type { MatchInput, ShotEvent, ViewTrack } from './types';

export type HelpKind = 'snap' | 'smooth' | 'trigger' | 'wall' | 'backtrack' | 'strafe' | 'macro';

function copyTrack(tr: ViewTrack): ViewTrack {
  return { ...tr, yaw: tr.yaw.slice(), pitch: tr.pitch.slice(), speed: tr.speed?.slice(), mouseY: tr.mouseY?.slice() };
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
  const base = m.tracks.find((t) => t.player === player)!;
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
        // The helper adds its own turn on top of the player's: the view moves with the player's hand, and the
        // helper closes a share of what is left to the head every sample (snap: all of it at once; smooth: a
        // quarter). Afterwards the push fades out over 0.3 s as the player takes over again.
        const share = kind === 'snap' ? 1 : 0.25;
        let offY = 0;
        let offP = 0;
        let j = start;
        for (; j < tr.t.length && tr.t[j] < t + 0.5; j++) {
          if (j > start && !(tr.t[j] - tr.t[j - 1] < 2.5 / tr.rate)) break;
          const p = head(e, tr.t[j]);
          if (!p) break;
          const [y, pt] = anglesTo(posAt(tr, j), p);
          const cy = base.yaw[j] + offY;
          const cp = base.pitch[j] + offP;
          let dy = y - cy;
          while (dy > 180) dy -= 360;
          while (dy < -180) dy += 360;
          offY += dy * (kind === 'snap' && j === start ? 0.6 : share);
          offP += (pt - cp) * (kind === 'snap' && j === start ? 0.6 : share);
          tr.yaw[j] = base.yaw[j] + offY;
          tr.pitch[j] = base.pitch[j] + offP;
        }
        const end = j;
        for (; j < tr.t.length && tr.t[j] < tr.t[Math.max(0, end - 1)] + 0.3; j++) {
          const f = 1 - (tr.t[j] - tr.t[end - 1]) / 0.3;
          tr.yaw[j] = base.yaw[j] + offY * f;
          tr.pitch[j] = base.pitch[j] + offP * f;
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
  if (kind === 'backtrack') {
    for (const h of m.hits) {
      if (h.attacker !== player || h.through === 1 || rand() < 0.5) continue;
      const vt = kit.trackOf(h.victim);
      const si = shots.findIndex((s) => s.player === player && Math.abs(s.t - h.t) <= 0.6 / 64 && s.yaw !== undefined && !added.has(s));
      if (!vt || si < 0) continue;
      const k = sampleAt(vt, h.t + 0.004);
      const L = 8 + Math.floor(rand() * 5);
      const j = k - L;
      if (j < 0 || vt.t[k] - vt.t[j] > (L + 0.5) / vt.rate) continue;
      if (Math.hypot(vt.pos[k * 3] - vt.pos[j * 3], vt.pos[k * 3 + 1] - vt.pos[j * 3 + 1]) < 0.6) continue;
      const shot = shots[si];
      const i = liveSampleAt(tr, shot.t, 2 / tr.rate);
      if (i < 0) continue;
      const from = shot.origin ?? posAt(tr, i);
      const [y, pt] = anglesTo(from, [vt.pos[j * 3], vt.pos[j * 3 + 1], vt.pos[j * 3 + 2] - 0.45]);
      let dy = y - shot.yaw!;
      while (dy > 180) dy -= 360;
      while (dy < -180) dy += 360;
      const dp = pt - (shot.pitch ?? 0);
      const moved: ShotEvent = { ...shot, yaw: shot.yaw! + dy, pitch: (shot.pitch ?? 0) + dp };
      shots[si] = moved;
      added.add(moved);
      for (let q = Math.max(0, i - 1); q <= Math.min(tr.t.length - 1, i + 1); q++) {
        tr.yaw[q] += dy;
        tr.pitch[q] += dp;
      }
    }
  }
  if (kind === 'strafe' && tr.speed && tr.airborne) {
    const gain = (30 * 0.0254) ** 2;
    const sp = tr.speed;
    for (let i = 1; i < tr.t.length; i++) {
      const air = tr.airborne[i] && tr.airborne[i - 1] && tr.t[i] - tr.t[i - 1] < 1.5 / tr.rate;
      if (air && base.speed![i - 1] > 250 * 0.0254) sp[i] = Math.sqrt(sp[i - 1] ** 2 + 0.96 * gain);
    }
  }
  if (kind === 'macro' && tr.mouseY) {
    const items = (m.gameData as { shotItem?: Int16Array } | undefined)?.shotItem;
    const mine = m.shots.map((s, k) => (s.player === player ? k : -1)).filter((k) => k >= 0);
    const template = new Map<number, number[]>();
    let spray: number[] = [];
    const flush = () => {
      if (spray.length >= 8) {
        const item = items?.[spray[0]] ?? 0;
        const steps: [number, number][] = [];
        for (let b = 1; b < spray.length; b++) {
          const i0 = liveSampleAt(tr, m.shots[spray[b - 1]].t, 1 / tr.rate);
          const i1 = liveSampleAt(tr, m.shots[spray[b]].t, 1 / tr.rate);
          if (i0 < 0 || i1 <= i0) break;
          steps.push([i0, i1]);
        }
        const tpl = template.get(item);
        if (!tpl) {
          template.set(item, steps.map(([i0, i1]) => {
            let d = 0;
            for (let q = i0 + 1; q <= i1; q++) d += tr.mouseY![q];
            return d;
          }));
        } else {
          steps.forEach(([i0, i1], b) => {
            if (b >= tpl.length) return;
            for (let q = i0 + 1; q < i1; q++) tr.mouseY![q] = 0;
            tr.mouseY![i1] = tpl[b] + Math.round(rand() * 2 - 1);
          });
        }
      }
      spray = [];
    };
    for (const k of mine) {
      const last = spray[spray.length - 1];
      if (last !== undefined && (m.shots[k].t - m.shots[last].t > 0.2 || items?.[k] !== items?.[last])) flush();
      spray.push(k);
    }
    flush();
  }
  // Shots go where the (changed) view goes.
  const out = shots.map((s) => {
    if (s.player !== player || s.yaw === undefined || added.has(s)) return s;
    const i = liveSampleAt(tr, s.t, 2 / tr.rate);
    if (i < 0) return s;
    return { ...s, yaw: s.yaw + (tr.yaw[i] - base.yaw[i]), pitch: (s.pitch ?? 0) + (tr.pitch[i] - base.pitch[i]) };
  });
  return { ...m, tracks, players, shots: out };
}
