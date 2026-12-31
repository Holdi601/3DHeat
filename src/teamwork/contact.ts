/** Who could see whom: when a straight line was first free and in view, and how long the first shot took from there. */

import { EYE, gaveUp, indexAt, isDown, lift, posAt, viewAt, wrap, yawTo } from './kit';
import type { Sight } from './sight';
import type { TeamEvent, TeamInput, Track, V3 } from './types';

/** Half the width of the picture a player sees, deg: 45 is a 90 degree view. */
export const VIEW_HALF = 45;
/** Lost from sight for longer than this, a sight begins anew, s. */
const LOST = 0.4;
/** How far back a sight is followed, s. */
export const BACK = 8;
const STEP = 0.05;
/** Shots further apart than this are another engagement, s. */
export const ENGAGE = 3;

/** Whether `a` could see `b`: a free line from the eyes to the chest, the head or the hips, and it in the picture. */
export function couldSee(sight: Sight, a: Track, b: Track, t: number, round: number, feet: number, half = VIEW_HALF): boolean {
  const p = posAt(a, t);
  const q = posAt(b, t);
  if (!p || !q) return false;
  const eye = lift(p, EYE - feet);
  const v = viewAt(a, t);
  if (v && Math.abs(wrap(yawTo(eye, q) - v[0])) > (half * Math.PI) / 180) return false;
  for (const h of [1.25, 1.6, 0.8]) if (sight.clear(eye, lift(q, h - feet), t, round)) return true;
  return false;
}

export interface Contact {
  round: number;
  shooter: number;
  target: number;
  /** The first shot of the engagement. */
  shot: number;
  /** When the target could first be seen; NaN when there was no free line at the shot, -Infinity when longer than `BACK`. */
  seen: number;
  /** The first shot's hit on the target within a second. */
  hit: boolean;
  /** When the target could first see the shooter, as `seen`. */
  back: number;
}

/** When the sight that holds at `t` began. */
export function sightSince(sight: Sight, a: Track, b: Track, t: number, round: number, feet: number): number {
  let ok = NaN;
  for (let k = 0; k <= 3; k++) {
    if (couldSee(sight, a, b, t - k * STEP, round, feet)) {
      ok = t - k * STEP;
      break;
    }
  }
  if (Number.isNaN(ok)) return NaN;
  for (let s = ok - STEP; s >= t - BACK; s -= STEP) {
    if (indexAt(a, s) < 0 || indexAt(b, s) < 0) return ok;
    if (couldSee(sight, a, b, s, round, feet)) ok = s;
    else if (ok - s > LOST) return ok;
  }
  return -Infinity;
}

/** The first shots of every engagement, and at whom: the one hit, else the opponent nearest the line of the shot. */
export function contactsOf(inp: TeamInput, r: number, sight: Sight, feet: number): Contact[] {
  const round = inp.rounds[r];
  const tracks = new Map(inp.tracks[r].map((t) => [t.person, t]));
  const evs = inp.events.filter((e) => e.round === round.id);
  const hits = evs.filter((e) => (e.kind === 'hit' || e.kind === 'kill' || e.kind === 'down') && e.by >= 0 && e.to >= 0);
  const last = new Map<number, number>();
  const out: Contact[] = [];
  for (const e of evs) {
    if (e.kind !== 'shot') continue;
    const was = last.get(e.by) ?? -Infinity;
    last.set(e.by, e.t);
    if (e.t - was < ENGAGE) continue;
    const me = tracks.get(e.by);
    if (!me) continue;
    const foe = (p: number) => inp.people[p].role === 'team' && inp.people[p].side !== inp.people[e.by].side;
    const h = hits.find((x) => x.by === e.by && x.t >= e.t - 0.06 && x.t <= e.t + 1 && foe(x.to));
    const target = h ? h.to : aimedAt(tracks, me, e, sight, feet, foe);
    const other = target >= 0 ? tracks.get(target) : undefined;
    if (!other || gaveUp(other, e.t)) continue;
    out.push({ round: round.id, shooter: e.by, target, shot: e.t, hit: !!h, seen: sightSince(sight, me, other, e.t, round.id, feet), back: sightSince(sight, other, me, e.t, round.id, feet) });
  }
  return out;
}

function aimedAt(tracks: Map<number, Track>, me: Track, e: TeamEvent, sight: Sight, feet: number, foe: (p: number) => boolean): number {
  const p = posAt(me, e.t);
  const v = viewAt(me, e.t);
  if (!p || !v) return -1;
  let best = -1;
  let off = (8 * Math.PI) / 180;
  for (const tr of tracks.values()) {
    if (!foe(tr.person) || isDown(tr, e.t)) continue;
    const q = posAt(tr, e.t);
    if (!q) continue;
    const a = Math.abs(wrap(yawTo(p, q) - v[0]));
    if (a < off && couldSee(sight, me, tr, e.t, e.round, feet)) [best, off] = [tr.person, a];
  }
  return best;
}

/** How near a line from the eyes along the view passes a standing body, and how far along; null when behind or over. */
export function pastBody(eye: V3, d: V3, body: V3, feet: number, tall = 1.75): { miss: number; along: number } | null {
  const h = Math.hypot(d[0], d[2]);
  if (h < 1e-3) return null;
  const x = body[0] - eye[0];
  const z = body[2] - eye[2];
  const k = (x * d[0] + z * d[2]) / (h * h);
  if (k <= 0) return null;
  const y = eye[1] + d[1] * k - (body[1] - feet);
  if (y < 0 || y > tall) return null;
  return { miss: Math.abs(x * d[2] - z * d[0]) / h, along: k };
}
