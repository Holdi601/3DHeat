/**
 * Made-up matches for the detector's tests: players on a flat floor with one
 * wall (x = 0, |y| < 20 m) that blocks sight, 64 samples a second, enemies
 * walking past the wall's end, looking around the way people do (a slow
 * wander with noise, a human-like turn when an enemy shows), shooting at the
 * enemies they see. Deterministic from a seed.
 */

import { anglesTo, angleBetween } from './kit';
import type { GameRules, MatchInput, ShotEvent, SoundEvent, SusPlayer, ViewTrack } from './types';

export const SYNTH_RULES: GameRules = {
  fovDeg: 110,
  vfovDeg: 78,
  lagSec: 0.25,
  memorySec: 4,
  calloutSec: 0.4,
  reactionFloorSec: 0.15,
  head: { up: -0.05, radius: 0.11 },
  body: { up: -0.45, radius: 0.23 },
  trackIsEye: true,
  maxGroundSpeed: 7.6,
  maxStep: 1.5,
};

/** Wall at x = 0 from y = -8 to 8: blocks the line a -> b when it crosses x = 0 inside that span. */
export function wallBlocks(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if ((a[0] < 0) === (b[0] < 0)) return false;
  const f = a[0] / (a[0] - b[0]);
  const y = a[1] + (b[1] - a[1]) * f;
  return Math.abs(y) < 8;
}

export interface SynthOptions {
  seed?: number;
  seconds?: number;
  /** Players per team. */
  team?: number;
}

/** A match: team 0 on the west side, team 1 walking on the east side, crossing into view past the wall's ends. */
export function synthMatch(o: SynthOptions = {}): MatchInput {
  let s = o.seed ?? 1;
  const rand = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-9)) * Math.cos(2 * Math.PI * rand());
  const seconds = o.seconds ?? 120;
  const perTeam = o.team ?? 3;
  const rate = 64;
  const n = seconds * rate;
  const players: SusPlayer[] = [];
  for (let k = 0; k < perTeam * 2; k++) players.push({ key: `p${o.seed ?? 1}-${k}`, name: `P${k}`, team: k < perTeam ? 0 : 1 });
  const tracks: ViewTrack[] = players.map((_, k) => ({
    player: k,
    rate,
    t: new Float64Array(n),
    pos: new Float32Array(n * 3),
    yaw: new Float32Array(n),
    pitch: new Float32Array(n),
  }));
  // Positions: west players stand around x = -15; east players patrol north-south at x = 12, past the wall's ends.
  for (let k = 0; k < players.length; k++) {
    const tr = tracks[k];
    const west = players[k].team === 0;
    const phase = rand() * Math.PI * 2;
    const speed = 0.02 + rand() * 0.01;
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      tr.t[i] = t;
      const x = west ? -15 - k * 2 : 12 + k;
      const y = west ? (k - 1) * 6 : 30 * Math.sin(phase + t * speed * Math.PI * 2);
      tr.pos[i * 3] = x;
      tr.pos[i * 3 + 1] = y;
      tr.pos[i * 3 + 2] = 1.6;
    }
  }
  const sight = {
    clear: (obs: number, i: number, target: number) => {
      const a = tracks[obs].pos.subarray(i * 3, i * 3 + 3);
      const b = tracks[target].pos.subarray(i * 3, i * 3 + 3);
      return !wallBlocks(a, b);
    },
  };
  // Views: wander around the wall's ends, turn human-like onto an enemy that shows (after ~220 ms, overshooting a
  // little), follow them roughly; shoot now and then while on them.
  const shots: ShotEvent[] = [];
  const sounds: SoundEvent[] = [];
  for (let k = 0; k < players.length; k++) {
    const tr = tracks[k];
    const enemies = players.map((p, e) => (p.team !== players[k].team ? e : -1)).filter((e) => e >= 0);
    let yaw = players[k].team === 0 ? 0 : 180;
    let pitch = 0;
    let target = -1;
    let since = 0;
    let lastShot = -10;
    let wander = 0;
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      const here = tr.pos.subarray(i * 3, i * 3 + 3);
      const visible = enemies.filter((e) => sight.clear(k, i, e));
      if (target >= 0 && !visible.includes(target)) target = -1;
      if (target < 0 && visible.length) {
        target = visible[Math.floor(rand() * visible.length)];
        since = t + 0.18 + rand() * 0.12;
      }
      if (target >= 0 && t >= since) {
        const p = tracks[target].pos.subarray(i * 3, i * 3 + 3);
        const [ty, tp] = anglesTo(here, [p[0], p[1], p[2] - 0.05]);
        let dy = ty - yaw;
        while (dy > 180) dy -= 360;
        while (dy < -180) dy += 360;
        // A hand: a share of the gap each sample, with a little noise and an overshoot early on.
        const share = 0.18 + rand() * 0.1;
        yaw += dy * share * (t - since < 0.15 ? 1.15 : 1) + gauss() * 0.15;
        pitch += (tp - pitch) * share + gauss() * 0.1;
        if (angleBetween(yaw, pitch, ty, tp) < 1.5 && t - lastShot > 0.5 && rand() < 0.08) {
          shots.push({ t, player: k, yaw: yaw + gauss() * 0.2, pitch: pitch + gauss() * 0.2 });
          sounds.push({ t, player: k, pos: [here[0], here[1], here[2]], kind: 'shot', radius: 100 });
          lastShot = t;
        }
      } else {
        wander += gauss() * 0.4;
        wander *= 0.995;
        yaw += wander * 0.05 + gauss() * 0.05;
        pitch *= 0.99;
      }
      tr.yaw[i] = yaw;
      tr.pitch[i] = pitch;
      if (players[k].team === 1 && i % 20 === 0) sounds.push({ t, player: k, pos: [here[0], here[1], here[2]], kind: 'step', radius: 10 });
    }
  }
  return {
    game: 'synthetic',
    match: `synth-${o.seed ?? 1}`,
    map: 'synthetic',
    source: `synth-${o.seed ?? 1}`,
    players,
    tracks,
    weapons: [''],
    shots: shots.sort((a, b) => a.t - b.t),
    hits: [],
    sounds: sounds.sort((a, b) => a.t - b.t),
    reveals: [],
    sight,
    rules: SYNTH_RULES,
    rounds: [{ n: 1, t0: 0, t1: seconds }],
    unitScale: 1,
  };
}
