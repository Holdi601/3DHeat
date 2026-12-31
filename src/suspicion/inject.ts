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
 *   one sample after (or a new one); and where the crosshair and an enemy in plain sight come together around one of
 *   the player's own bursts, 8 of 10 of those moved to 0-2 samples after (by a body size of its own, not the
 *   one the detector uses).
 * - `soft`: with an enemy in sight within 8 degrees of the crosshair, 5 % of what is left to their head is added every
 *   sample; the mouse in the recording stays the player's own.
 * - `next`: after 7 of 10 kills the view glides to the nearest other enemy's head, seen or not, in 0.15 s and stays
 *   there a third of a second.
 * - `wall`: the view follows a hidden enemy nobody could know of, for a while, now and then.
 * - `backtrack`: half of the player's hits on a moving enemy go to where the enemy was 8-12 ticks before (the
 *   bullet and the view at the shot moved there), as lag-compensation abuse does.
 * - `strafe`: in the air, every tick gains 96 % of the most speed air control allows (an auto-strafer).
 * - `macro`: every spray of a gun repeats the vertical mouse movement of that gun's first spray, count for count
 *   (one count of jitter), as a recoil macro plays it back.
 */

import { anglesTo, liveSampleAt, makeKit, posAt, sampleAt, wrap } from './kit';
import { GUNS } from './games/cs2/signals';
import { entryNear } from './signals/timing';
import type { MatchInput, ShotEvent, ViewTrack } from './types';

export type HelpKind = 'snap' | 'smooth' | 'trigger' | 'wall' | 'backtrack' | 'strafe' | 'macro' | 'soft' | 'next';

export const HELP_KINDS: HelpKind[] = ['snap', 'smooth', 'trigger', 'wall', 'soft', 'next', 'strafe', 'macro', 'backtrack'];

function copyTrack(tr: ViewTrack): ViewTrack {
  return { ...tr, yaw: tr.yaw.slice(), pitch: tr.pitch.slice(), speed: tr.speed?.slice(), mouseY: tr.mouseY?.slice() };
}

/** Seconds between two shots of the gun of recorded shot k (0: not known). */
function cycleOf(m: MatchInput, k: number): number {
  const item = (m.gameData as { shotItem?: Int16Array } | undefined)?.shotItem?.[k];
  return item === undefined ? 0 : GUNS[item]?.[3] ?? 0;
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
  // Which recorded shot each one is (a new one: the player's shot before it), for the extras kept beside the shots.
  const from = new Map<ShotEvent, number>(m.shots.map((x, k) => [x, k]));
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
            ? { ...shots[next], t: tr.t[j], yaw: tr.yaw[j] + (tr.punchYaw?.[j] ?? 0), pitch: tr.pitch[j] + (tr.punchPitch?.[j] ?? 0) }
            : { t: tr.t[j], player, yaw: tr.yaw[j] + (tr.punchYaw?.[j] ?? 0), pitch: tr.pitch[j] + (tr.punchPitch?.[j] ?? 0) };
          let source = next >= 0 ? from.get(shots[next])! : -1;
          if (source < 0) m.shots.forEach((x, q) => (x.player === player && x.t <= t ? (source = q) : 0));
          if (source < 0) continue;
          from.set(shot, source);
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
    if (kind === 'trigger') {
      // Whole bursts move in time, with the view (and kick) of their new moment, and never closer to the burst before
      // than a gun could fire: the timing alone gives this helper away, nothing the move itself did.
      const bursts: ShotEvent[][] = [];
      for (const s of m.shots) {
        if (s.player !== player) continue;
        const last = bursts[bursts.length - 1];
        if (last && s.t - last[last.length - 1].t <= 0.3) last.push(s);
        else bursts.push([s]);
      }
      bursts.forEach((burst, b) => {
        const first = burst[0];
        if (rand() > 0.8 || burst.some((s) => !shots.includes(s))) return;
        const i = liveSampleAt(tr, first.t, 2 / tr.rate);
        const c = i < 0 ? null : entryNear(m, kit, tr, i, enemies, 0.13 + rand() * 0.14);
        if (!c) return;
        const by = tr.t[Math.min(tr.t.length - 1, c.at + Math.floor(rand() * 3))] - tr.t[i];
        const before = b > 0 ? bursts[b - 1][bursts[b - 1].length - 1].t : -Infinity;
        const after = b + 1 < bursts.length ? bursts[b + 1][0].t : Infinity;
        // Between two bursts at least what the slower of common guns needs; the slow ones (over 0.4 s) stay put.
        const gap = Math.min(first.t - before, after - burst[burst.length - 1].t);
        const gun = cycleOf(m, from.get(first)!);
        if (gun > 0.4 && by < 0 && first.t + by - before < gun * 1.1) return;
        if (gun > 0.4 && by > 0 && after - burst[burst.length - 1].t - by < gun * 1.1) return;
        if (gap - Math.abs(by) < Math.min(gap, 0.25)) return;
        for (const s of burst) {
          const i0 = liveSampleAt(tr, s.t, 2 / tr.rate);
          const i1 = liveSampleAt(tr, s.t + by, 2 / tr.rate);
          if (i0 < 0 || i1 < 0) continue;
          const turn = (x: Float32Array | undefined) => (x ? x[i1] - x[i0] : 0);
          const moved: ShotEvent = { ...s, t: s.t + by, ...(s.yaw === undefined ? {} : { yaw: s.yaw + wrap(turn(tr.yaw)) + turn(tr.punchYaw), pitch: (s.pitch ?? 0) + turn(tr.pitch) + turn(tr.punchPitch) }) };
          shots[shots.indexOf(s)] = moved;
          added.add(moved);
          from.set(moved, from.get(s)!);
        }
      });
    }
    shots.sort((a, b) => a.t - b.t);
  }
  if (kind === 'soft') {
    let offY = 0;
    let offP = 0;
    for (let i = 0; i < tr.t.length; i++) {
      if (i > 0 && tr.t[i] - tr.t[i - 1] > 2.5 / tr.rate) offY = offP = 0;
      let best: [number, number] | null = null;
      for (const e of enemies) {
        if (!m.sight?.clear(player, i, e)) continue;
        const p = head(e, tr.t[i]);
        if (!p) continue;
        const [y, pt] = anglesTo(posAt(tr, i), p);
        const gap: [number, number] = [wrap(y - base.yaw[i] - offY), pt - base.pitch[i] - offP];
        if (Math.hypot(...gap) < 8 && (!best || Math.hypot(...gap) < Math.hypot(...best))) best = gap;
      }
      // The help stays in the view (the player aims on from there) and is let go slowly out of a fight.
      if (best) {
        offY += best[0] * 0.05;
        offP += best[1] * 0.05;
      } else {
        offY *= 0.995;
        offP *= 0.98;
      }
      tr.yaw[i] += offY;
      tr.pitch[i] += offP;
    }
  }
  if (kind === 'next') {
    for (const h of m.hits) {
      if (!h.kill || h.attacker !== player || rand() > 0.7) continue;
      const i0 = liveSampleAt(tr, h.t + 0.06, 0.05);
      if (i0 < 0) continue;
      let target = -1;
      let near = 40;
      for (const e of enemies) {
        const p = e === h.victim ? null : head(e, h.t);
        const d = p ? Math.hypot(p[0] - tr.pos[i0 * 3], p[1] - tr.pos[i0 * 3 + 1]) : Infinity;
        if (d < near) [near, target] = [d, e];
      }
      if (target < 0) continue;
      const until = h.t + 0.55;
      let j = i0;
      for (; j < tr.t.length && tr.t[j] < until; j++) aimAt(j, target, Math.min(1, (tr.t[j] - tr.t[i0]) / 0.15));
      const end = j - 1;
      const [dy, dp] = [wrap(tr.yaw[end] - base.yaw[end]), tr.pitch[end] - base.pitch[end]];
      for (; j < tr.t.length && tr.t[j] < until + 0.3; j++) {
        const f = 1 - (tr.t[j] - until) / 0.3;
        tr.yaw[j] = base.yaw[j] + dy * f;
        tr.pitch[j] = base.pitch[j] + dp * f;
      }
    }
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
      const muzzle = shot.origin ?? posAt(tr, i);
      const [y, pt] = anglesTo(muzzle, [vt.pos[j * 3], vt.pos[j * 3 + 1], vt.pos[j * 3 + 2] - 0.45]);
      let dy = y - shot.yaw!;
      while (dy > 180) dy -= 360;
      while (dy < -180) dy += 360;
      const dp = pt - (shot.pitch ?? 0);
      const moved: ShotEvent = { ...shot, yaw: shot.yaw! + dy, pitch: (shot.pitch ?? 0) + dp };
      from.set(moved, from.get(shot)!);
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
  const extra = m.gameData as { shotItem?: Int16Array; shotRecoil?: Float32Array } | undefined;
  const order = shots.map((x) => from.get(x));
  const gameData = extra?.shotItem && order.every((k) => k !== undefined)
    ? { ...extra, shotItem: Int16Array.from(order as number[], (k) => extra.shotItem![k]), shotRecoil: extra.shotRecoil ? Float32Array.from(order as number[], (k) => extra.shotRecoil![k]) : undefined }
    : m.gameData;
  // Shots go where the (changed) view goes.
  const out = shots.map((s) => {
    if (s.player !== player || s.yaw === undefined || added.has(s)) return s;
    const i = liveSampleAt(tr, s.t, 2 / tr.rate);
    if (i < 0) return s;
    return { ...s, yaw: s.yaw + (tr.yaw[i] - base.yaw[i]), pitch: (s.pitch ?? 0) + (tr.pitch[i] - base.pitch[i]) };
  });
  return { ...m, tracks, players, shots: out, gameData };
}
