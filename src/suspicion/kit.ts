/**
 * The generic helpers every signal gets: angles between a view and a point,
 * where a target's head or body was, and the information model - what a
 * player could know about each enemy at each moment (own sight, team-mates'
 * sight told by call-outs, the game's radar or spotting, sounds by the game's
 * own audio rules, what they saw a moment ago, being shot at).
 *
 * For each player and enemy it finds the last time the player had any of
 * those, and how; sight is worked out per pair only when first asked, so a
 * match with many players costs only for the pairs the signals look at. A
 * moment counts as known when that time is within the rules' memory and the
 * enemy has not moved far from where they were known to be.
 */

import type { GameRules, InfoModel, Kit, KnowKind, Knowledge, MatchInput, Vec3, ViewTrack } from './types';

const DEG = Math.PI / 180;
/** An enemy known at a place stays known while they are this close to it (m). */
const KNOWN_REACH = 8;

export function dirOf(yaw: number, pitch: number): Vec3 {
  const cp = Math.cos(pitch * DEG);
  return [Math.cos(yaw * DEG) * cp, Math.sin(yaw * DEG) * cp, Math.sin(pitch * DEG)];
}

/** Yaw and pitch (deg) from a to b. */
export function anglesTo(a: ArrayLike<number>, b: ArrayLike<number>): [number, number] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const dz = b[2] - a[2];
  return [Math.atan2(dy, dx) / DEG, Math.atan2(dz, Math.hypot(dx, dy)) / DEG];
}

/** Angle (deg) between two view directions given as yaw / pitch. */
export function angleBetween(y1: number, p1: number, y2: number, p2: number): number {
  const a = dirOf(y1, p1);
  const b = dirOf(y2, p2);
  const d = Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  return Math.acos(d) / DEG;
}

/** Signed yaw difference a - b in (-180, 180]. */
export function wrap(a: number): number {
  let d = a % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

export function dist(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}

/** Index of the last sample at or before t (-1 before the first). */
export function sampleAt(track: ViewTrack, t: number): number {
  const a = track.t;
  let lo = 0;
  let hi = a.length - 1;
  if (!a.length || t < a[0]) return -1;
  if (t >= a[hi]) return hi;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (a[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The track's position at sample i. */
export function posAt(track: ViewTrack, i: number): Vec3 {
  return [track.pos[i * 3], track.pos[i * 3 + 1], track.pos[i * 3 + 2]];
}

/** Sample i of the track if it is within `gap` seconds of t, else -1 (the player was dead or not recorded). */
export function liveSampleAt(track: ViewTrack, t: number, gap = 0.1): number {
  const i = sampleAt(track, t);
  if (i < 0) return -1;
  return t - track.t[i] <= gap ? i : -1;
}

const KINDS: KnowKind[] = ['sight', 'team-sight', 'radar', 'sound', 'team-sound', 'last-seen', 'hit', 'shot-at'];


/** Build the kit for one match. */
export function makeKit(m: MatchInput): Kit {
  const rules = m.rules;
  const tracks: (ViewTrack | null)[] = m.players.map(() => null);
  for (const tr of m.tracks) tracks[tr.player] = tr;
  const trackOf = (p: number) => tracks[p] ?? null;

  const aimPoint = (target: number, t: number, part: 'head' | 'body'): Vec3 | null => {
    const tr = tracks[target];
    if (!tr) return null;
    const i = liveSampleAt(tr, t);
    if (i < 0) return null;
    const p = posAt(tr, i);
    const up = part === 'head' ? rules.head.up : rules.body.up;
    // Crouching lowers the body points with the eye (the track is the eye) or by the crouch (the track is the feet).
    const crouch = tr.crouch ? tr.crouch[i] : 0;
    p[2] += rules.trackIsEye ? up : up * (1 - 0.28 * crouch);
    return p;
  };

  const angleTo = (track: ViewTrack, i: number, p: Vec3): number => {
    const [y, pt] = anglesTo(posAt(track, i), p);
    return angleBetween(track.yaw[i], track.pitch[i], y, pt);
  };

  const angularRadius = (track: ViewTrack, i: number, target: number, part: 'head' | 'body'): number => {
    const p = aimPoint(target, track.t[i], part);
    if (!p) return 0;
    const d = Math.max(0.3, dist(posAt(track, i), p));
    const r = part === 'head' ? rules.head.radius : rules.body.radius;
    return Math.atan(r / d) / DEG;
  };

  const info = buildInfo(m, tracks, aimPoint, rules);
  return { info, angleTo, aimPoint, angularRadius, sampleAt, trackOf };
}

/** Spans of time, sorted and not overlapping; `by` who they came from (team-mates), -1 the player. */
interface Spans {
  s: number[];
  e: number[];
  by: number[];
}

const emptySpans = (): Spans => ({ s: [], e: [], by: [] });

/** Index of the last span starting at or before t (-1 none). */
function lastStart(sp: Spans, t: number): number {
  let lo = 0;
  let hi = sp.s.length - 1;
  if (hi < 0 || sp.s[0] > t) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (sp.s[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The latest moment at or before t inside one of the spans, or null. */
function latestIn(sp: Spans, t: number): { t: number; by: number } | null {
  const k = lastStart(sp, t);
  if (k < 0) return null;
  // Sorted by start and not overlapping: the span starting last before t also ends last before t.
  return { t: Math.min(sp.e[k], t), by: sp.by[k] };
}

/** Sorted events: times, kinds, who told. */
interface Events {
  t: number[];
  k: number[];
  by: number[];
}

function lastEvent(ev: Events | undefined, t: number): number {
  if (!ev || !ev.t.length || ev.t[0] > t) return -1;
  let lo = 0;
  let hi = ev.t.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ev.t[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * The information model, built lazily: a player's line of sight to an enemy is worked out the first time it is
 * asked for (one pass over the player's samples), so a big match costs only for the pairs the signals look at;
 * sounds, the radar and hits are lists searched by time.
 */
function buildInfo(m: MatchInput, tracks: (ViewTrack | null)[], aimPoint: Kit['aimPoint'], rules: GameRules): InfoModel {
  const n = m.players.length;
  const key = (o: number, e: number) => o * 65536 + e;
  const teamOf = (p: number) => m.players[p].team;
  const halfH = rules.fovDeg / 2;
  const halfV = rules.vfovDeg / 2;
  const callout = rules.calloutSec;
  const mates: number[][] = m.players.map((_, o) => m.players.map((_, k) => k).filter((k) => k !== o && teamOf(k) === teamOf(o)));

  // Own sight per pair: spans in clear line and spans in view, worked out when first asked.
  const losSpans = new Map<number, Spans>();
  const viewSpans = new Map<number, Spans>();
  const sightOf = (o: number, e: number): { los: Spans; view: Spans } => {
    const k = key(o, e);
    const have = losSpans.get(k);
    if (have) return { los: have, view: viewSpans.get(k)! };
    const los = emptySpans();
    const view = emptySpans();
    const tr = tracks[o];
    if (tr && m.sight && teamOf(o) !== teamOf(e)) {
      const gap = 2.5 / tr.rate;
      const add = (sp: Spans, t: number) => {
        const last = sp.s.length - 1;
        if (last >= 0 && t - sp.e[last] <= gap) sp.e[last] = t;
        else {
          sp.s.push(t);
          sp.e.push(t);
          sp.by.push(-1);
        }
      };
      for (let i = 0; i < tr.t.length; i++) {
        if (!m.sight.clear(o, i, e)) continue;
        add(los, tr.t[i]);
        const p = aimPoint(e, tr.t[i], 'body');
        if (!p) continue;
        const [y, pt] = anglesTo(posAt(tr, i), p);
        const blind = tr.blind ? tr.blind[i] : 0;
        if (Math.abs(wrap(y - tr.yaw[i])) <= halfH && Math.abs(pt - tr.pitch[i]) <= halfV && blind < 0.7) add(view, tr.t[i]);
      }
    }
    losSpans.set(k, los);
    viewSpans.set(k, view);
    return { los, view };
  };

  // What the team saw of an enemy (any member, told after the call-out delay), worked out when asked.
  const teamSpans = new Map<number, Spans>();
  const teamSight = (o: number, e: number): Spans => {
    const k = key(teamOf(o), e);
    const have = teamSpans.get(k);
    if (have) return have;
    const all: [number, number, number][] = [];
    for (const mate of [o, ...mates[o]]) {
      const v = sightOf(mate, e).view;
      for (let j = 0; j < v.s.length; j++) all.push([v.s[j] + callout, v.e[j] + callout, mate]);
    }
    all.sort((x, y) => x[0] - y[0]);
    const sp = emptySpans();
    for (const [s0, e0, by] of all) {
      const last = sp.s.length - 1;
      if (last >= 0 && s0 <= sp.e[last]) {
        if (e0 > sp.e[last]) {
          sp.e[last] = e0;
          sp.by[last] = by;
        }
      } else {
        sp.s.push(s0);
        sp.e.push(e0);
        sp.by.push(by);
      }
    }
    teamSpans.set(k, sp);
    return sp;
  };

  // Events per pair (heard them, hit by them) and per team and enemy (a team-mate heard them); the radar per team.
  const pairEvents = new Map<number, Events>();
  const teamEvents = new Map<number, Events>();
  const radar = new Map<number, Spans>();
  const push = (map: Map<number, Events>, k: number, t: number, kind: KnowKind, by: number) => {
    let ev = map.get(k);
    if (!ev) map.set(k, (ev = { t: [], k: [], by: [] }));
    ev.t.push(t);
    ev.k.push(KINDS.indexOf(kind));
    ev.by.push(by);
  };
  const byTeam = new Map<number, number[]>();
  m.players.forEach((_, p) => {
    const tm = teamOf(p);
    if (!byTeam.has(tm)) byTeam.set(tm, []);
    byTeam.get(tm)!.push(p);
  });
  for (const snd of m.sounds) {
    for (const [team, members] of byTeam) {
      if (team === teamOf(snd.player)) continue;
      for (const o of members) {
        const tr = tracks[o];
        if (!tr) continue;
        const i = liveSampleAt(tr, snd.t, 0.2);
        if (i < 0) continue;
        if (dist(posAt(tr, i), snd.pos) <= snd.radius) {
          push(pairEvents, key(o, snd.player), snd.t, 'sound', -1);
          push(teamEvents, key(team, snd.player), snd.t + callout, 'team-sound', o);
        }
      }
    }
  }
  for (const h of m.hits) push(pairEvents, key(h.victim, h.attacker), h.t, 'hit', -1);
  for (const r of [...m.reveals].sort((a, b) => a.t0 - b.t0)) {
    const k = key(r.team, r.target);
    let sp = radar.get(k);
    if (!sp) radar.set(k, (sp = emptySpans()));
    const last = sp.s.length - 1;
    if (last >= 0 && r.t0 <= sp.e[last]) sp.e[last] = Math.max(sp.e[last], r.t1);
    else {
      sp.s.push(r.t0);
      sp.e.push(r.t1);
      sp.by.push(-1);
    }
  }
  for (const ev of [...pairEvents.values(), ...teamEvents.values()]) {
    const order = ev.t.map((_, j) => j).sort((x, y) => ev.t[x] - ev.t[y]);
    ev.t = order.map((j) => ev.t[j]);
    ev.k = order.map((j) => ev.k[j]);
    ev.by = order.map((j) => ev.by[j]);
  }

  const within = (sp: Spans, t0: number, t1: number): boolean => {
    const k = lastStart(sp, t1);
    return k >= 0 && sp.e[k] >= t0;
  };
  const enemy = (o: number, e: number) => o >= 0 && o < n && e >= 0 && e < n && teamOf(o) !== teamOf(e);
  const posOf = (p: number, t: number): Vec3 | null => aimPoint(p, t, 'body');

  const inSight = (o: number, e: number, t: number): boolean | null => {
    if (!m.sight) return null;
    if (!enemy(o, e)) return false;
    return within(sightOf(o, e).los, t - rules.lagSec, t);
  };
  const seen = (o: number, e: number, t: number): boolean | null => {
    if (!m.sight) return null;
    if (!enemy(o, e)) return false;
    return within(sightOf(o, e).view, t - rules.lagSec, t);
  };
  const knows = (o: number, e: number, t: number): Knowledge | null => {
    if (!enemy(o, e)) return null;
    if (seen(o, e, t)) return { kind: 'sight', since: t };
    let best: { t: number; kind: KnowKind; by?: number } | null = null;
    const take = (when: number, kind: KnowKind, by?: number) => {
      if (when <= t && (best === null || when > best.t)) best = { t: when, kind, by };
    };
    if (m.sight) {
      const own = latestIn(sightOf(o, e).view, t);
      if (own) take(own.t, 'last-seen');
      const team = latestIn(teamSight(o, e), t);
      if (team && team.by !== o) take(team.t, 'team-sight', team.by);
    }
    const r = radar.get(key(teamOf(o), e));
    const rr = r ? latestIn(r, t) : null;
    if (rr) take(rr.t, 'radar');
    const pe = pairEvents.get(key(o, e));
    const j = lastEvent(pe, t);
    if (j >= 0) take(pe!.t[j], KINDS[pe!.k[j]]);
    const te = teamEvents.get(key(teamOf(o), e));
    const jt = lastEvent(te, t);
    if (jt >= 0) take(te!.t[jt], KINDS[te!.k[jt]], te!.by[jt]);
    const b = best as { t: number; kind: KnowKind; by?: number } | null;
    if (!b || t - b.t > rules.memorySec) return null;
    // Known there, then: still near that place?
    const then = posOf(e, b.t);
    const now = posOf(e, t);
    if (then && now && dist(then, now) > KNOWN_REACH) return null;
    return { kind: b.kind, since: b.t, pos: then ?? undefined, by: b.by };
  };
  const firstSeen = (o: number, e: number, t0: number, until: number): number | null => {
    if (!m.sight || !enemy(o, e)) return null;
    const v = sightOf(o, e).view;
    // The span covering t0, or the first starting after it.
    let k = lastStart(v, t0);
    if (k >= 0 && v.e[k] >= t0) return t0;
    k++;
    return k < v.s.length && v.s[k] <= until ? v.s[k] : null;
  };
  return { knows, inSight, seen, firstSeen };
}
