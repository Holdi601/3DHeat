/**
 * Information signals - playing as if one knew where hidden enemies are -
 * for every game whose input has line of sight:
 *
 * - `attention`: looking at an enemy behind a wall whom the player could not know about (not seen, not heard,
 *   not on the radar, no team-mate saw or heard them), held for a while, at a spot where other players rarely
 *   look that way. Covers following enemies through walls and skipping the usual corners to look straight at
 *   where the enemy is.
 * - `prefire`: shooting at a spot where an unknown enemy is before they show, where others rarely look.
 * - `wallhit`: hitting an enemy through a wall (or with no line to them) whom the player could not know about.
 * - `turn`: a big, quick turn that ends on a hidden, unknown enemy rather than on a sound or anything known.
 * - `follow`: the view turning with a hidden, unknown enemy as they move behind a wall.
 *
 * "Where others rarely look" is learnt from every loaded match of the same map: how players at each spot of the
 * map (a 2.5 m cell, by floor) spread their view around them (`SpotHistogram`).
 */

import { anglesTo, angleBetween, liveSampleAt, posAt, wrap } from '../kit';
import type { Kit, MatchInput, Observation, SignalModule, ViewTrack } from '../types';
import { angularSpeed } from './aim';

export const CELL = 2.5;
export const LAYER = 3;
export const BINS = 36;
/** How often the attention signal and the spot histogram sample a player (s). */
export const SPOT_STEP = 0.5;
/** Enemies further than this are not looked for (m), unless the game sets GameRules.attentionReach. */
const REACH = 50;
/** Looking "at" a hidden enemy: within this yaw and pitch (deg). */
const AT_YAW = 10;
const AT_PITCH = 15;

export function cellOf(x: number, y: number, z: number): number {
  const ix = Math.floor(x / CELL) + 2048;
  const iy = Math.floor(y / CELL) + 2048;
  const iz = Math.floor(z / LAYER) + 128;
  return ((iz & 0xff) * 4096 + (iy & 0xfff)) * 4096 + (ix & 0xfff);
}

export function binOf(yaw: number): number {
  const a = ((yaw % 360) + 360) % 360;
  return Math.min(BINS - 1, Math.floor(a / (360 / BINS)));
}

/** Per map spot: how often players there looked each way (counts per yaw bin). */
export interface SpotHistogram {
  map: string;
  cells: Map<number, Uint32Array>;
}

export function spotHistogram(m: MatchInput): SpotHistogram {
  const cells = new Map<number, Uint32Array>();
  for (const tr of m.tracks) {
    if (m.players[tr.player].bot) continue;
    let next = -Infinity;
    for (let i = 0; i < tr.t.length; i++) {
      if (tr.t[i] < next) continue;
      next = tr.t[i] + SPOT_STEP / 2;
      const c = cellOf(tr.pos[i * 3], tr.pos[i * 3 + 1], tr.pos[i * 3 + 2]);
      let h = cells.get(c);
      if (!h) cells.set(c, (h = new Uint32Array(BINS)));
      h[binOf(tr.yaw[i])]++;
    }
  }
  return { map: m.map, cells };
}

/** Share of the time players at a spot look toward a bearing (+-1 bin, the neighbours at half weight). */
export function lookShare(h: Uint32Array | undefined, bin: number): { share: number; total: number } {
  if (!h) return { share: NaN, total: 0 };
  let total = 0;
  for (let k = 0; k < BINS; k++) total += h[k];
  if (!total) return { share: NaN, total: 0 };
  const at = h[bin] + 0.5 * (h[(bin + 1) % BINS] + h[(bin + BINS - 1) % BINS]);
  return { share: at / total, total };
}

/** The attention samples of one match: every SPOT_STEP, each living player and each hidden, unknown enemy. */
export interface AttentionSamples {
  player: Uint8Array;
  target: Uint8Array;
  cell: Uint32Array;
  bin: Uint8Array;
  hit: Uint8Array;
  t: Float32Array;
}

function enemiesOf(m: MatchInput, p: number): number[] {
  const out: number[] = [];
  m.players.forEach((q, k) => {
    if (q.team !== m.players[p].team) out.push(k);
  });
  return out;
}

/** A hidden enemy the player could not know of, and whether the view points at them. */
function hiddenAt(kit: Kit, m: MatchInput, tr: ViewTrack, i: number) {
  const o = tr.player;
  const t = tr.t[i];
  const out: { e: number; yaw: number; pitch: number; hit: boolean; err: number }[] = [];
  const here = posAt(tr, i);
  for (const e of enemiesOf(m, o)) {
    const p = kit.aimPoint(e, t, 'body');
    if (!p) continue;
    const d = Math.hypot(p[0] - here[0], p[1] - here[1], p[2] - here[2]);
    if (d > (m.rules.attentionReach ?? REACH) || d < 1) continue;
    const sight = kit.info.inSight(o, e, t);
    if (sight === null) return null;
    if (sight || kit.info.knows(o, e, t)) continue;
    const [y, pt] = anglesTo(here, p);
    const hit = Math.abs(wrap(y - tr.yaw[i])) < AT_YAW && Math.abs(pt - tr.pitch[i]) < AT_PITCH;
    out.push({ e, yaw: y, pitch: pt, hit, err: angleBetween(tr.yaw[i], tr.pitch[i], y, pt) });
  }
  return out;
}

export function attentionSamples(m: MatchInput, kit: Kit): AttentionSamples {
  const pl: number[] = [];
  const tg: number[] = [];
  const ce: number[] = [];
  const bi: number[] = [];
  const hi: number[] = [];
  const ts: number[] = [];
  for (const tr of m.tracks) {
    let next = -Infinity;
    for (let i = 0; i < tr.t.length; i++) {
      if (tr.t[i] < next) continue;
      next = tr.t[i] + SPOT_STEP - 0.5 / tr.rate;
      const found = hiddenAt(kit, m, tr, i);
      if (found === null) return { player: new Uint8Array(0), target: new Uint8Array(0), cell: new Uint32Array(0), bin: new Uint8Array(0), hit: new Uint8Array(0), t: new Float32Array(0) };
      if (!found.length) continue;
      const c = cellOf(tr.pos[i * 3], tr.pos[i * 3 + 1], tr.pos[i * 3 + 2]);
      for (const f of found) {
        pl.push(tr.player);
        tg.push(f.e);
        ce.push(c);
        bi.push(binOf(f.yaw));
        hi.push(f.hit ? 1 : 0);
        ts.push(tr.t[i]);
      }
    }
  }
  return { player: Uint8Array.from(pl), target: Uint8Array.from(tg), cell: Uint32Array.from(ce), bin: Uint8Array.from(bi), hit: Uint8Array.from(hi), t: Float32Array.from(ts) };
}

/**
 * Runs of looking at the same hidden, unknown enemy (`attention` observations): value filled in by the scorer
 * from the spot histogram (the run's share of others' looks that way, combined over its length).
 */
const attention: SignalModule = {
  id: 'attention',
  family: 'info',
  games: '*',
  judge: { kind: 'spot', tail: 'low', power: 0.5, cap: 3, minBaseline: 0 },
  observe(m, kit) {
    const s = attentionSamples(m, kit);
    const out: Observation[] = [];
    // Group by player and target, in time order.
    const order = Array.from(s.t.keys()).sort((a, b) => s.player[a] - s.player[b] || s.target[a] - s.target[b] || s.t[a] - s.t[b]);
    let run: number[] = [];
    const flush = () => {
      if (run.length >= 3) {
        const f = run[0];
        const l = run[run.length - 1];
        out.push({
          signal: 'attention', player: s.player[f], target: s.target[f], t0: s.t[f], t1: s.t[l] + SPOT_STEP, value: NaN,
          cell: s.cell[f], facts: { looks: run.length, cells: run.map((k) => s.cell[k]).join(','), bins: run.map((k) => s.bin[k]).join(',') },
        });
      }
      run = [];
    };
    for (const k of order) {
      if (!s.hit[k]) {
        flush();
        continue;
      }
      const prev = run[run.length - 1];
      if (prev !== undefined && (s.player[prev] !== s.player[k] || s.target[prev] !== s.target[k] || s.t[k] - s.t[prev] > SPOT_STEP * 1.6)) flush();
      run.push(k);
    }
    flush();
    return out;
  },
};

const prefire: SignalModule = {
  id: 'prefire',
  family: 'info',
  games: '*',
  judge: { kind: 'spot', tail: 'low', power: 0.5, cap: 2.5, minBaseline: 0 },
  observe(m, kit) {
    const out: Observation[] = [];
    let prev = new Map<number, number>();
    for (const shot of m.shots) {
      const last = prev.get(shot.player) ?? -Infinity;
      prev.set(shot.player, shot.t);
      if (shot.t - last < 0.5) continue; // the first shot of a burst
      const tr = kit.trackOf(shot.player);
      if (!tr) continue;
      const i = liveSampleAt(tr, shot.t, 2 / tr.rate);
      if (i < 0) continue;
      const o = shot.player;
      const enemies = enemiesOf(m, o);
      if (enemies.some((e) => kit.info.seen(o, e, shot.t))) continue;
      const yaw = shot.yaw ?? tr.yaw[i];
      const pitch = shot.pitch ?? tr.pitch[i];
      for (const e of enemies) {
        const p = kit.aimPoint(e, shot.t, 'body');
        if (!p) continue;
        const sight = kit.info.inSight(o, e, shot.t);
        if (sight === null) return out;
        if (sight || kit.info.knows(o, e, shot.t)) continue;
        const [by, bp] = anglesTo(posAt(tr, i), p);
        const err = angleBetween(yaw, pitch, by, bp);
        if (err > Math.max(4, 2 * kit.angularRadius(tr, i, e, 'body'))) continue;
        // ... and they were there: in view soon after, or hit.
        const showed = kit.info.firstSeen(o, e, shot.t, shot.t + 0.8);
        const hit = m.hits.some((h) => h.attacker === o && h.victim === e && h.t >= shot.t && h.t <= shot.t + 1);
        if (showed === null && !hit) continue;
        out.push({
          signal: 'prefire', player: o, target: e, t0: shot.t - 0.5, t1: (showed ?? shot.t) + 0.5, value: NaN,
          cell: (() => {
            const q = posAt(tr, i);
            return cellOf(q[0], q[1], q[2]);
          })(),
          facts: { bin: binOf(by), off: Math.round(err * 10) / 10, hit: hit ? 1 : 0 },
        });
        break;
      }
    }
    prev = new Map();
    return out;
  },
};

const wallhit: SignalModule = {
  id: 'wallhit',
  family: 'info',
  games: '*',
  // A rate: of a player's hits, how many went through a wall onto someone they could not know about.
  judge: { kind: 'rate', tail: 'high', power: 0.6, cap: 3, minBaseline: 50 },
  observe(m, kit) {
    const out: Observation[] = [];
    let last = new Map<string, number>();
    for (const h of m.hits) {
      if (h.part === 'other') continue; // grenades, fire, falls
      const k = `${h.attacker}|${h.victim}`;
      if (h.t - (last.get(k) ?? -Infinity) < 1) continue; // one per spray
      last.set(k, h.t);
      const sight = kit.info.inSight(h.attacker, h.victim, h.t);
      if (sight === null) continue;
      const through = h.through === 1 || (h.through === null && !sight);
      const known = !!kit.info.knows(h.attacker, h.victim, h.t - 0.05) || sight;
      out.push({ signal: 'wallhit', player: h.attacker, target: h.victim, t0: h.t - 1.5, t1: h.t + 0.5, value: through && !known ? 1 : 0, facts: { through: through ? 1 : 0, kill: h.kill ? 1 : 0 } });
    }
    last = new Map();
    return out;
  },
};

const turn: SignalModule = {
  id: 'turn',
  family: 'info',
  games: '*',
  judge: { kind: 'rate', tail: 'high', power: 0.5, cap: 2, minBaseline: 100 },
  observe(m, kit) {
    const out: Observation[] = [];
    for (const tr of m.tracks) {
      const o = tr.player;
      const w = angularSpeed(tr);
      let i = 1;
      while (i < tr.t.length) {
        if (w[i] < 200) {
          i++;
          continue;
        }
        // The turn: from where it started to where it stopped.
        let a = i - 1;
        let b = i;
        while (b + 1 < tr.t.length && w[b + 1] > 40 && tr.t[b + 1] - tr.t[b] < 2.5 / tr.rate) b++;
        const amp = Math.abs(wrap(tr.yaw[b] - tr.yaw[a]));
        i = b + 1;
        if (amp < 70 || tr.t[b] - tr.t[a] > 0.5) continue;
        const found = hiddenAt(kit, m, tr, b);
        if (found === null) return out;
        const onHidden = found.find((f) => f.err < 12);
        // Anyone known (seen, heard, told) the turn could be for?
        let toKnown = false;
        for (const e of enemiesOf(m, o)) {
          if (!kit.info.knows(o, e, tr.t[b])) continue;
          const p = kit.aimPoint(e, tr.t[b], 'body');
          if (p && kit.angleTo(tr, b, p) < 45) toKnown = true;
        }
        const heard = m.sounds.some((s) => s.t <= tr.t[a] && s.t > tr.t[a] - 2 && m.players[s.player].team !== m.players[o].team
          && Math.hypot(s.pos[0] - tr.pos[b * 3], s.pos[1] - tr.pos[b * 3 + 1]) < s.radius
          && Math.abs(wrap(anglesTo(posAt(tr, b), s.pos)[0] - tr.yaw[b])) < 45);
        out.push({ signal: 'turn', player: o, target: onHidden?.e, t0: tr.t[a] - 0.5, t1: tr.t[b] + 0.75, value: onHidden && !toKnown && !heard ? 1 : 0, facts: { amplitude: Math.round(amp) } });
        void a;
        a = b;
      }
    }
    return out;
  },
};

/**
 * Following a hidden enemy through a wall: while an enemy is hidden and unknown, close and moving across the
 * player's view, how much of the enemy's sideways movement the view follows (0 = holds still or looks
 * elsewhere, 1 = turns with them). Holding an angle is normal; turning with someone nobody can see is not.
 */
const follow: SignalModule = {
  id: 'follow',
  family: 'info',
  games: '*',
  judge: { kind: 'value', tail: 'high', power: 0.6, cap: 3, minBaseline: 200 },
  observe(m, kit) {
    const out: Observation[] = [];
    const STEP = 0.125;
    for (const tr of m.tracks) {
      const o = tr.player;
      for (const e of enemiesOf(m, o)) {
        let run: { t: number; view: number; bearing: number }[] = [];
        const flush = () => {
          if (run.length >= 12) {
            let sxy = 0;
            let sxx = 0;
            let travel = 0;
            let near = 0;
            for (let k = 1; k < run.length; k++) {
              const db = wrap(run[k].bearing - run[k - 1].bearing);
              const dv = wrap(run[k].view - run[k - 1].view);
              sxy += db * dv;
              sxx += db * db;
              travel += Math.abs(db);
              if (Math.abs(wrap(run[k].view - run[k].bearing)) < 25) near++;
            }
            if (travel >= 15 && sxx > 0) {
              const slope = Math.max(-1, Math.min(2, sxy / sxx));
              out.push({ signal: 'follow', player: o, target: e, t0: run[0].t, t1: run[run.length - 1].t, value: slope * (near / (run.length - 1)), facts: { travel: Math.round(travel), secs: Math.round((run[run.length - 1].t - run[0].t) * 10) / 10 } });
            }
          }
          run = [];
        };
        let next = -Infinity;
        for (let i = 0; i < tr.t.length; i++) {
          if (tr.t[i] < next) continue;
          next = tr.t[i] + STEP - 0.5 / tr.rate;
          const t = tr.t[i];
          const p = kit.aimPoint(e, t, 'body');
          if (!p || (run.length && t - run[run.length - 1].t > STEP * 2)) {
            flush();
            if (!p) continue;
          }
          const here = posAt(tr, i);
          if (Math.hypot(p[0] - here[0], p[1] - here[1]) > (m.rules.attentionReach ?? REACH) * 0.8) {
            flush();
            continue;
          }
          const sight = kit.info.inSight(o, e, t);
          if (sight === null) return out;
          if (sight || kit.info.knows(o, e, t)) {
            flush();
            continue;
          }
          run.push({ t, view: tr.yaw[i], bearing: anglesTo(here, p)[0] });
        }
        flush();
      }
    }
    return out;
  },
};

export const INFO_SIGNALS: SignalModule[] = [attention, follow, prefire, wallhit, turn];
