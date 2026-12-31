/**
 * What the ability layer draws in the world at a moment, as lines with a class and a colour (`AbilityOverlay.tsx`
 * puts them on the page, the native viewport takes them as they are): the ground an ability covers, how far it can be
 * cast, what flies or stands in the world of it, whom it hit. Pure: of the playhead alone, so a jump, a pause, slow
 * motion and going back all show the same picture at the same moment.
 */

import { areaOutline, circle, type Vec3 } from '../../match/abilityArea';
import type { Shown } from '../../match/abilityShown';
import { READ_S } from '../../match/abilityShown';
import { objectAt, type AbilityObject } from '../../match/doings';

export interface WorldPath {
  points: Vec3[];
  cls: string;
  colour: string;
}

/** What a hero's ranges are shown for: nobody, the one followed, everybody who casts. */
export type RangeShown = 'off' | 'followed' | 'all';

/** A cast range is shown while the ability is cast and this long after, seconds. */
export const RANGE_S = 0.8;
/** One that reaches further than this is the whole map to a viewer: no ring, metres. */
const RANGE_MOST_M = 150;
/** Seconds of its way a flying thing trails, and how long a sign of the game's stands out as it appears. */
const TAIL_S = 0.12;
const SIGN_S = 0.35;
/** How long who was hit is marked, seconds. */
export const HIT_S = 0.45;

export interface Where {
  /** Where the hero stood when it went off, and where they are now (null: not there now). */
  then: Vec3;
  now: Vec3 | null;
  /** The point aimed at, else the unit hit where it is now; null: neither. */
  to: Vec3 | null;
  dir: Vec3 | null;
}

/** The outline of the ground a use covers now; null: its shape, its place or its direction is not known. */
export function groundOf(s: Shown, w: Where, scale: number, corners: number): WorldPath['points'] | null {
  if (!s.area) return null;
  // What lasts round a hero goes with them; what is over in a moment stays where it went off.
  const hero = s.phase === 'start' || (s.area.at === 'self' && s.lengthKnown && s.phase !== 'channel') ? (w.now ?? w.then) : w.then;
  const outline = areaOutline(s.area, { hero, to: w.to, dir: w.dir, level: s.use.level, since: Math.max(0, s.since), scale, corners });
  if (!outline || s.phase !== 'start') return outline;
  // Drawn round as the cast goes on: whole when it goes off.
  return outline.slice(0, Math.max(2, Math.ceil(outline.length * s.progress)));
}

export function groundClass(s: Shown): string {
  return `ability-area ability-${s.phase}${s.phase === 'cast' && s.since > READ_S ? ' ability-stays' : ''}`;
}

/**
 * Whether an area is so near or so large that its colour would lie over the whole picture and everybody in it (the
 * camera stands in it, or almost): its edge is drawn then, with hardly any fill.
 */
export function fillsPicture(ground: readonly Vec3[], eye: Vec3): boolean {
  const a = ground[0];
  const b = ground[ground.length >> 1];
  const mid = a.map((v, i) => (v + b[i]) / 2) as unknown as Vec3;
  const far = (p: Vec3) => Math.hypot(p[0] - mid[0], p[1] - mid[1], p[2] - mid[2]);
  return far(a) > 0.75 * far(eye);
}

/** The ring of how far an ability can be cast, round its hero; null: not now, no range, or the whole map. */
export function rangeOf(s: Shown, w: Where, scale: number, metre: number, corners: number): Vec3[] | null {
  if (s.range === null || s.since > RANGE_S || s.range * scale > RANGE_MOST_M * metre) return null;
  return circle(s.phase === 'start' ? (w.now ?? w.then) : w.then, s.range * scale, corners);
}

/** A thing in the world now: a flying one as a stroke from where it was a moment ago, a sign as a beam that sinks as it settles. */
export function objectPath(o: AbilityObject, t: number, metre: number, colour: string): WorldPath {
  const at = objectAt(o, t);
  if (!o.effect) {
    const back = objectAt(o, Math.max(o.from, t - TAIL_S));
    const still = Math.hypot(at[0] - back[0], at[1] - back[1], at[2] - back[2]) < 0.05 * metre;
    // One that lies still (a trap, a turret) stands up a little, so it is seen at all.
    return { points: still ? [at, [at[0], at[1] + 0.6 * metre, at[2]]] : [back, at], cls: o.ability === 'attack' ? 'ability-shot' : still ? 'ability-sits' : 'ability-bolt', colour };
  }
  const fresh = 1 - Math.min(1, Math.max(0, (t - o.from) / SIGN_S));
  return { points: [at, [at[0], at[1] + (0.5 + 1.8 * fresh) * metre, at[2]]], cls: fresh > 0 ? 'ability-spark' : 'ability-sits', colour };
}

/** A ring round somebody an ability just hit, closing in on them. */
export function hitPath(at: Vec3, since: number, metre: number, colour: string): WorldPath {
  const f = Math.min(1, Math.max(0, since / HIT_S));
  return { points: circle(at, (1.4 - 0.7 * f) * metre, 12), cls: 'ability-hit', colour };
}
